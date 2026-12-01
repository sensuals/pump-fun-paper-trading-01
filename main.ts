// Pump.fun paper-trading bot: opening-tape scalper.
//
// The strategy buys a new coin in its first slots only when the opening tape
// is strong: at least 10 SOL of non-creator buys in the first slot, with the
// developer holding back (dev buy under 4 SOL, no dev sell). It sizes those
// trades at 0.3 SOL and exits fast (take-profit +10%, stop-loss -10%,
// at most 10 slots held), because on the dev window the pump's continuation
// lives in the first seconds after entry and holding longer only rides the
// dump. Buys use a tight 200 bps slippage cap, so an order only fills when
// the price has not run away in the 2-slot latency; a rejected buy costs
// nothing. A small adaptive broad tier (0.01 SOL) switches on only if the
// window looks thin for the 20-mint guardrail, and stays off otherwise.
//
// Fully deterministic: no clock, no randomness, no I/O, no network. All
// decisions come from the batch the grader hands over, in insertion order.
//
// Run by the grader as `node /bot/main.ts` (Node 22 strips the types).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
