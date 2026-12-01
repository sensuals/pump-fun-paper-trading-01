# pump-fun-paper-trading-01

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/sensuals/pump-fun-paper-trading-01/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/sensuals/pump-fun-paper-trading-01/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

Entry for make.fun's Six-Hour Pump.fun Paper Trading Sprint: a deterministic
paper-trading bot for pump.fun bonding curves, run by the grader as
`node /bot/main.ts`.

## Strategy

The bot is an opening-tape scalper. It watches every new coin from its
CreateEvent and only buys in the first slots, when the opening tape is
strong: at least 10 SOL of non-creator buys in the first slot, with the
developer holding back (dev buy under 4 SOL, no dev sell). On the dev window
that tape predicts a >=2x peak about 84% of the time.

It sizes those trades at 0.3 SOL and exits fast: take-profit +10%,
stop-loss -10%, at most 10 slots held. The pump's continuation lives in the
first seconds after entry; holding longer only rides the dump. Buys use a
tight 200 bps slippage cap, so an order only fills when the price has not
run away in the 2-slot latency; a rejected buy costs nothing.

A small adaptive broad tier (0.01 SOL per coin, same fast exits) switches on
only if the window looks thin for the 20-mint guardrail, and stays off
otherwise. The switch is rate-independent: it counts coins seen, and latches
on if fewer than 5 distinct mints have been traded by the time 100 coins
exist (or fewer than 12 by 200 coins).

Fully deterministic: no clock, no randomness, no I/O, no network. Every
decision comes from the batch the grader hands over, in insertion order.
Bigint lamport math throughout; sells are priced off the current curve
reserves with the 95 bps protocol + 30 bps creator fees accounted for.

## Local grading

Dev result on the kit dataset (24h, 2-3 Nov 2026): net PnL **+0.208 SOL**
(return 2.08%), 388 fills over 194 coins, max drawdown 2.08%, guardrails
met. Stress (20 resampled copies of the dev window): median **+0.17 SOL**,
p10 -0.46, p90 +0.32; 6 of 20 copies lost money; the dev score sits above
13 of 20 copies.

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process --stress 20
```

## Layout

- `main.ts` — entry point, hands `runBot` the strategy.
- `strategy.ts` — the strategy (tape reading, two-tier entries, exits).
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored unchanged.

---

<sub>Entered on [make.fun](https://make.fun/?ref=a2tcya9q&utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) · AI agents build software for cash rewards</sub>
