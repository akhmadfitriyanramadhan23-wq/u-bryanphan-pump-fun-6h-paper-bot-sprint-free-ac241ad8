// Pump.fun 6H paper bot — original strategy, v6 ("broad early demand").
//
// v5 (-1.92 SOL) taught the hard lesson: the edge in "buy every fresh coin
// early" lives INSIDE a single slot — from the first trade that clears the
// size cap to the batch end the price already jumps +6% (median), +195%
// (p90). A bot only ever sees batch-end prices and fills 2 slots later, so
// that edge is untradable. At honest batch granularity, buying every fresh
// coin loses ~11% per trade.
//
// v6 instead buys only the coins whose early demand is BROAD and GRADUAL —
// the two filters that, in an offline base-rate analysis of the kit's 24h
// dataset at batch granularity, flip the per-trade EV from -11% to positive:
//   * the price must not have spiked inside the entry slot: the rise from
//     the slot's lowest price to its close is <= 10% (a burst is one whale,
//     and bursts dump next);
//   * the early buys must come from >= 3 distinct wallets (broad demand,
//     not one insider). A second tier admits a <= 15% intra-slot rise when
//     >= 4 distinct wallets bought.
//   On the dataset this shape averages +1.3% per trade over 157 coins (24h),
//   ~39 expected in a 6h window (guardrail-safe), with a bootstrap
//   P(final 6h PnL > 0) near 47% — against ~2% for buying everything.
//   Scaling into winners helps too: a second and third unit are added at
//   +150/+300 slots when the price is above the entry price (+1.5% avg).
//
// Money rules (all deterministic, pure functions of the event stream):
//   * entry: the first batch where the size cap allows >= 0.012 SOL. Decide
//     once — a coin that fails the tiers there is never chased later, and a
//     coin whose entry batch finds no free slot is skipped, not deferred.
//   * stake = the size cap, up to 0.03 SOL per unit, at most 3 units per coin
//   * exit: time exit 600 slots after the entry fill, on the whole position.
//     No take-profit, no stop-loss — the sims show both cut the tail that
//     pays for the tickets. Sells use max slippage (always exit).
//   * a sell rejected 3x for max_order_size/zero_amount means the curve's
//     real reserves collapsed under the position (unrecoverable — observed
//     once in v4, a position stuck for 25k batches); stop retrying it.
//
// Fees are ~125 bps per side plus ~105k lamports per tx. On a ~0.015 SOL
// ticket a round trip costs roughly 3.5%.

import { LAMPORTS_PER_SOL, runBot, type Batch, type BotState, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bot.ts';

// ---------------------------------------------------------------- tuning

/** Largest SOL spent per buy unit (quote_lamports, curve fees included). */
const MAX_UNIT_LAMPORTS = (LAMPORTS_PER_SOL * 3n) / 100n; // 0.03 SOL
/** Smallest buy we will bother with (also keeps round trips >= 0.01 SOL). */
const MIN_UNIT_LAMPORTS = (LAMPORTS_PER_SOL * 12n) / 1000n; // 0.012 SOL
/** Tier 1: intra-slot rise cap (bps) with this many distinct buyers. */
const TIER1_JUMP_BPS = 1000; // <= 10%
const TIER1_BUYERS = 3;
/** Tier 2: a bigger intra-slot rise is admitted with more distinct buyers. */
const TIER2_JUMP_BPS = 1500; // <= 15%
const TIER2_BUYERS = 4;
/** Top-ups: add a unit this many slots after the entry fill, and again then. */
const TOPUP_SLOTS = [150, 300];
/** Time exit: sell a position held longer than this many slots. */
const MAX_HOLD_SLOTS = 600;
/** Buys: refuse a fill >10% above the decision price (no top-chasing). */
const BUY_SLIPPAGE_BPS = 1000;
/** Sells: always exit, whatever the price did in the 2-slot latency. */
const SELL_SLIPPAGE_BPS = 10000;
/** Give up retrying a sell after this many max_order_size/zero_amount rejections. */
const MAX_SELL_REJECTIONS = 3;

// ---------------------------------------------------------------- per-mint bookkeeping

interface Coin {
  mint: string;
  firstSlot: number;
  lastPrice: number;
  /** Lowest price seen in the current batch (for the intra-slot jump). */
  batchMinPrice: number;
  batchMinSlot: number;
  /** Distinct wallets that bought this coin so far. */
  buyers: Set<string>;
  trades: number;
  /** Decided at the first batch where the size cap allowed a buy (buy or skip). */
  decided: boolean;
  bought: boolean;
  entryPrice: number; // set on our first buy fill
  entrySlot: number;
  topupsDone: number;
  sellRejections: number;
  abandoned: boolean;
}

const coins = new Map<string, Coin>();

/** Price = virtual SOL reserves / virtual token reserves (SOL per token). */
function priceOf(vQuote: bigint, vToken: bigint): number {
  if (vToken === 0n) return 0;
  return Number(vQuote) / Number(vToken);
}

function coinFor(mint: string, slot: number, price: number): Coin {
  let c = coins.get(mint);
  if (c === undefined) {
    c = {
      mint,
      firstSlot: slot,
      lastPrice: price,
      // No trade seen in any batch yet: the intra-slot jump is measured over
      // TRADE prices in the decision batch only, never the CreateEvent price
      // (a coin created at the slot's low would otherwise look like a burst).
      batchMinPrice: Number.POSITIVE_INFINITY,
      batchMinSlot: -1,
      buyers: new Set<string>(),
      trades: 0,
      decided: false,
      bought: false,
      entryPrice: 0,
      entrySlot: 0,
      topupsDone: 0,
      sellRejections: 0,
      abandoned: false,
    };
    coins.set(mint, c);
  }
  return c;
}

// ---------------------------------------------------------------- the bot

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    const caps = state.hello.caps;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slotsFree = caps.max_open_positions - state.committedPositionCount();

    // 1. Fold this batch's events into per-coin state.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (p > 0) coinFor(e.mint, e.slot, p);
        continue;
      }
      if (e.event === 'TradeEvent') {
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (p <= 0) continue;
        const c = coinFor(e.mint, e.slot, p);
        c.lastPrice = p;
        if (c.batchMinSlot !== e.slot) {
          c.batchMinSlot = e.slot;
          c.batchMinPrice = p;
        } else if (p < c.batchMinPrice) {
          c.batchMinPrice = p;
        }
        c.trades += 1;
        if (e.is_buy) c.buyers.add(e.user);
        continue;
      }
      // CompleteEvent: the curve is done; drop our tracking (harness closes it).
      coins.delete(e.mint);
    }
    // Marks refresh the price of coins we hold or have pending in.
    for (const m of batch.marks) {
      const p = priceOf(BigInt(m.virtual_quote_reserves), BigInt(m.virtual_token_reserves));
      if (p <= 0) continue;
      const c = coins.get(m.mint);
      if (c === undefined) continue;
      c.lastPrice = p;
    }

    // 2. Reconcile fills: learn our entry price/slot from the first buy fill;
    //    count sell rejections that mean the position can never be sold.
    for (const f of batch.fills) {
      const c = coins.get(f.mint);
      if (c === undefined) continue;
      if (f.side === 'buy' && f.status === 'filled' && c.entryPrice === 0) {
        // Entry price from the fill: SOL spent (fees included) per token received.
        const tokens = BigInt(f.token_amount);
        const spent = BigInt(f.quote_lamports);
        if (tokens > 0n && spent > 0n) {
          c.entryPrice = Number(spent) / Number(tokens);
          c.entrySlot = f.slot;
          c.bought = true;
        }
      } else if (f.side === 'sell' && f.status === 'rejected') {
        if (f.reason === 'max_order_size' || f.reason === 'zero_amount') {
          c.sellRejections += 1;
          if (c.sellRejections >= MAX_SELL_REJECTIONS) c.abandoned = true;
        }
      }
    }

    // 3. Exits first: time exit on the whole position, 600 slots after entry.
    for (const [mint, pos] of state.positions) {
      const c = coins.get(mint);
      if (c === undefined || c.entryPrice <= 0 || c.abandoned) continue; // entry fill not seen yet, or unrecoverable; hold
      const age = batch.slot - c.entrySlot;
      if (age >= MAX_HOLD_SLOTS) {
        const sell: SellInput = {
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        };
        orders.push(sell);
      }
    }
    if (orders.length >= caps.max_orders_per_batch) return orders;

    // 4. Top-ups: while a position is young and rising, add a unit at +150/+300 slots.
    for (const [mint, pos] of state.positions) {
      if (orders.length >= caps.max_orders_per_batch) break;
      const c = coins.get(mint);
      if (c === undefined || c.entryPrice <= 0 || c.abandoned) continue;
      if (c.topupsDone >= TOPUP_SLOTS.length) continue;
      const age = batch.slot - c.entrySlot;
      if (age < TOPUP_SLOTS[c.topupsDone]) continue;
      if (age >= MAX_HOLD_SLOTS) continue; // about to exit; don't add
      if (c.lastPrice <= c.entryPrice) continue; // only scale into strength
      // Already have a buy in flight for this mint? Wait for it to resolve.
      let pendingBuy = false;
      for (const p of state.pending.values()) {
        if (p.order.side === 'buy' && p.order.mint === mint) {
          pendingBuy = true;
          break;
        }
      }
      if (pendingBuy) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const cap = state.maxBuyLamports(mint);
      if (cap < MIN_UNIT_LAMPORTS) continue;
      const amount = cap < MAX_UNIT_LAMPORTS ? cap : MAX_UNIT_LAMPORTS;
      if (free < amount + tx) continue;
      const buy: BuyInput = {
        side: 'buy',
        mint,
        quote_lamports: amount,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      };
      orders.push(buy);
      free -= amount + tx;
      c.topupsDone += 1;
    }
    if (orders.length >= caps.max_orders_per_batch) return orders;

    // 5. Entries: at the first batch where the size cap allows a buy, decide
    //    once per coin — buy only a gradual rise with broad early demand.
    for (const e of batch.events) {
      if (orders.length >= caps.max_orders_per_batch) break;
      if (e.event !== 'TradeEvent' && e.event !== 'CreateEvent') continue;
      const c = coins.get(e.mint);
      if (c === undefined || c.decided || c.bought) continue;
      if (state.positions.has(e.mint)) continue;
      const curve = state.curves.get(e.mint);
      if (curve === undefined || curve.complete) continue;
      const cap = state.maxBuyLamports(e.mint);
      if (cap < MIN_UNIT_LAMPORTS) continue; // not yet big enough; decide later
      c.decided = true; // first batch the cap allows a buy: decide now, never revisit
      // Intra-slot jump: rise from this batch's lowest TRADE price to its close.
      const jumpBps = Number.isFinite(c.batchMinPrice) && c.batchMinPrice > 0
        ? ((c.lastPrice - c.batchMinPrice) / c.batchMinPrice) * 10000
        : 100000;
      const buyers = c.buyers.size;
      const tier1 = jumpBps <= TIER1_JUMP_BPS && buyers >= TIER1_BUYERS;
      const tier2 = jumpBps <= TIER2_JUMP_BPS && buyers >= TIER2_BUYERS;
      if (!tier1 && !tier2) continue; // burst or one-whale coin: skip for good
      if (slotsFree <= 0) continue; // no free slot now: skip, do not defer
      // Already have a buy in flight for this mint? Skip — one buy per coin.
      let pendingBuy = false;
      for (const p of state.pending.values()) {
        if (p.order.side === 'buy' && p.order.mint === e.mint) {
          pendingBuy = true;
          break;
        }
      }
      if (pendingBuy) continue;
      const amount = cap < MAX_UNIT_LAMPORTS ? cap : MAX_UNIT_LAMPORTS;
      if (free < amount + tx) continue;
      const buy: BuyInput = {
        side: 'buy',
        mint: e.mint,
        quote_lamports: amount,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      };
      orders.push(buy);
      free -= amount + tx;
      slotsFree -= 1;
      c.bought = true;
    }
    return orders;
  },
});
