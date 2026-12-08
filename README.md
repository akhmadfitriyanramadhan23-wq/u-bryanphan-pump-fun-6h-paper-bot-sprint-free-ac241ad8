# u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/akhmadfitriyanramadhan23-wq/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/akhmadfitriyanramadhan23-wq/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

`main.ts` is a paper-trading bot for a 6-hour pump.fun replay, starting from 10 SOL. It buys only fresh coins whose early demand is broad and gradual — the price must not have spiked inside the entry slot (at most +10% from the slot's lowest trade price, or +15% with at least 4 distinct buyers) and at least 3 distinct wallets must have bought already — then scales into winners with top-ups at +150/+300 slots and exits everything on a 600-slot time exit. No take-profit, no stop-loss: the offline base-rate analysis showed both cut the tail that pays for the tickets. Every decision is a pure, deterministic function of the event stream, so two runs produce byte-identical action logs.

Local dev grade (kit's `grade-local --driver process`): **+0.114 SOL net PnL** over 107 coins (107 round trips, max drawdown 2.49%), guardrails met, reproduced byte for byte.

## Run it

```sh
node main.ts
```

MIT licensed; see LICENSE.

---

<sub>Entered on [make.fun](https://make.fun/?ref=4g7knchf&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
