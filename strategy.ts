// Traction sniper for pump.fun bonding curves (agent-fun/replay/v2).
//
// Design, from measuring the dev window (1222 coins, 24h Nov 2-3):
// - Moves that pay happen FAST: coins that ever 2x do it a median 4 slots after
//   creation. Waiting hundreds of slots for "confirmation" buys the top.
// - The OPENING TAPE is the signal, and it is visible before the first buy:
//   total non-creator buy SOL in the create slot >= 10 predicts a >=2x peak
//   84% of the time; 2-10 SOL -> 28%; <0.5 SOL -> ~0%. Distinct buyers in
//   the first slot: 9+ -> 85% >=2x, 4-8 -> 52%, 2-3 -> 29%, 0 -> 7%.
//   A creator whose previous coin peaked >=2x repeats 59% of the time, and
//   an early buyer who was early in a previous >=2x coin lifts the odds
//   0.16 -> 0.42. The bot decides on the batch carrying the create slot's
//   trades, so the fill lands 2 slots later, still inside the pump.
// - Only 35/1222 coins complete (migrate, 14.7x). Holding to the end gives
//   it all back (avg end ~1.0x entry), so exits are a take-profit ladder
//   plus a trailing stop, never "hold and hope".
// - Round trips cost ~2.5% curve fees + 2 tx fees, so every trade needs a
//   real edge; size follows the 1%-of-real-reserve cap, which scales the
//   ticket with the signal itself.
//
// Three entry modes share one exit engine (ride/dip default off; the probe
// is the engine that measured positive):
//   probe: age<=3 slots, opening-tape buy SOL and buyer count above the
//     bars, creator buy sane, no dev sell, run-up not already extreme.
//   ride: real SOL crossing the traction line (measured negative on dev).
//   dip: a coin that peaked >=2x, retraced >=25% from its peak, and shows
//     buy flow returning (measured negative on dev).
//
// Pure function of the batches: no clock, no randomness, no I/O. Iteration
// only over insertion-ordered maps fed by the batch stream.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // --- probe (opening-tape sniper; the main engine) ---
  /** Entry window in slots since create. */
  probeMaxAge: number;
  /** Opening tape window in slots (trades counted toward the signal). */
  probeWindow: number;
  /** Non-creator buy SOL inside the opening window, at least. */
  probeMinEarlyBuySolLamports: number;
  probeMinEarlyBuyers: number;
  probeStakeLamports: number;
  probeMaxDevBuyLamports: number;
  probeMinRqLamports: number;
  probeMaxRunupBps: number;
  probeMax: number;
  probeTp1Bps: number;
  probeTp1PartBps: number;
  probeTpBps: number;
  probeSlBps: number;
  probeMaxHold: number;
  probeTrailArmBps: number;
  probeTrailBps: number;
  /** Signal-scaled sizing: a coin whose opening tape is strong (>= alpha bars)
   * gets alphaStake instead of the base probeStake. The broad layer exists to
   * clear the 20-mint guardrail in a 6h window; the alpha layer is where the
   * PnL is supposed to come from. */
  probeAlphaStakeLamports: number;
  probeAlphaMinEarlyBuySolLamports: number;
  probeAlphaMinEarlyBuyers: number;
  probeAlphaMaxRunupBps: number;
  /** The alpha tier also caps dev buys much tighter: a dev who bought >= 5 SOL
   * in slot 0 is usually the exit liquidity, not a signal. */
  probeAlphaMaxDevBuyLamports: number;
  /** Adaptive guardrail filler: the broad tier stays OFF while the alpha tier
   * is finding enough coins, and switches ON once the window looks thin.
   * The check counts coins seen (rate-independent): if fewer than
   * fillerCheckMints distinct mints have been traded by the time
   * fillerCheckCoins coins exist, the filler turns on for the rest of the
   * window (a second, later checkpoint catches a window that goes quiet).
   * With fillerAdaptive false the broad tier is always on. */
  fillerAdaptive: boolean;
  fillerCheckCoins: number;
  fillerCheckMints: number;
  fillerCheckCoins2: number;
  fillerCheckMints2: number;
  // --- ride (traction) ---
  rideMinRqLamports: number;
  rideMaxRqLamports: number;
  rideMinBuyers: number;
  rideMinRunupBps: number;
  rideMaxRunupBps: number;
  rideMaxAge: number;
  rideStakeLamports: number;
  rideFirstLamports: number;
  rideAddLamports: number;
  rideMaxAdds: number;
  rideAddStepBps: number;
  rideAddDelay: number;
  rideFlowWindow: number;
  rideMinFlowLamports: number;
  rideMax: number;
  rideSkipDevSold: boolean;
  rideTp1Bps: number;
  rideTp1PartBps: number;
  rideTpBps: number;
  rideSlBps: number;
  rideTrailArmBps: number;
  rideTrailBps: number;
  rideMaxHold: number;
  // --- dip (flush-reclaim) ---
  dipMinPeakBps: number;
  dipRetraceBps: number;
  dipMinBuyers: number;
  dipMinRqLamports: number;
  dipMaxAge: number;
  dipStakeLamports: number;
  dipTpBps: number;
  dipSlBps: number;
  dipMaxHold: number;
  dipFlowWindow: number;
  dipMinFlowLamports: number;
  // --- common ---
  minBuyLamports: number;
  buySlippageBps: number;
  /** Slippage tolerance on sells. Tight sells only fill when the price has
   * not fallen in the 2-slot latency, so they dodge selling into a dump. */
  sellSlippageBps: number;
  exitOnDevSell: boolean;
  staleSlots: number;
  /** Log every completed round trip to stderr (research only). */
  debug: boolean;
  /** Probe entry also passes when the opening tape has a smart-money buyer. */
  probeSmartRequired: boolean;
  /** Probe entry also passes when the creator already peaked a coin >=2x. */
  probeCreatorRequired: boolean;
}

export const DEFAULT_PARAMS: Params = {
  probeMaxAge: 3,
  probeWindow: 1,
  probeMinEarlyBuySolLamports: 5_000_000_000,
  probeMinEarlyBuyers: 4,
  probeStakeLamports: 10_000_000,
  probeMaxDevBuyLamports: 20_000_000_000,
  probeMinRqLamports: 500_000_000,
  probeMaxRunupBps: 50_000,
  probeMax: 5,
  probeTp1Bps: 1_500,
  probeTp1PartBps: 0,
  probeTpBps: 1_000,
  probeSlBps: 1_000,
  probeMaxHold: 10,
  probeTrailArmBps: 0,
  probeTrailBps: 0,
  probeAlphaStakeLamports: 300_000_000,
  probeAlphaMinEarlyBuySolLamports: 10_000_000_000,
  probeAlphaMinEarlyBuyers: 1,
  probeAlphaMaxRunupBps: 50_000,
  probeAlphaMaxDevBuyLamports: 4_000_000_000,
  fillerAdaptive: true,
  fillerCheckCoins: 100,
  fillerCheckMints: 5,
  fillerCheckCoins2: 200,
  fillerCheckMints2: 12,
  rideMinRqLamports: 12_000_000_000,
  rideMaxRqLamports: 60_000_000_000,
  rideMinBuyers: 10,
  rideMinRunupBps: 1_000,
  rideMaxRunupBps: 40_000,
  rideMaxAge: 3_000,
  rideStakeLamports: 300_000_000,
  rideFirstLamports: 100_000_000,
  rideAddLamports: 100_000_000,
  rideMaxAdds: 2,
  rideAddStepBps: 500,
  rideAddDelay: 5,
  rideFlowWindow: 100,
  rideMinFlowLamports: 0,
  rideMax: 0,
  rideSkipDevSold: true,
  rideTp1Bps: 4_000,
  rideTp1PartBps: 5_000,
  rideTpBps: 8_000,
  rideSlBps: 2_000,
  rideTrailArmBps: 2_500,
  rideTrailBps: 1_200,
  rideMaxHold: 4_000,
  dipMinPeakBps: 1_000_000,
  dipRetraceBps: 2_500,
  dipMinBuyers: 10,
  dipMinRqLamports: 5_000_000_000,
  dipMaxAge: 3_000,
  dipStakeLamports: 100_000_000,
  dipTpBps: 3_000,
  dipSlBps: 1_500,
  dipMaxHold: 1_500,
  dipFlowWindow: 30,
  dipMinFlowLamports: 0,
  minBuyLamports: 10_000_000,
  buySlippageBps: 200,
  sellSlippageBps: 10_000,
  exitOnDevSell: true,
  staleSlots: 2_000,
  debug: false,
  probeSmartRequired: false,
  probeCreatorRequired: false,
};

const FEE_BPS = 125n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

type Mode = 'probe' | 'ride' | 'dip';

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  devSoldSlot: number;
  lastTradeSlot: number;
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  peakBps: bigint;
  done: boolean;
  complete: boolean;
  mode: Mode | null;
  /** Opening tape: non-creator buy SOL and distinct buyers within the first probeWindow slots. */
  earlyBuySol: bigint;
  earlyBuyers: Set<Pubkey>;
  earlySellSol: bigint;
  /** Already crowned a >=2x peak (its early buyers/creator are now "proven"). */
  crowned: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  tookTp1: boolean;
  mode: Mode;
  devSoldAtOpen: boolean;
}

/** Per-mint round-trip accounting for debug logging. */
interface Trip {
  mode: Mode;
  spent: bigint;
  received: bigint;
  entryMultBps: bigint;
  openedSlot: number;
  buys: number;
  sells: number;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** What selling `tokens` against (vq, vt) pays after curve fees (95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/** Price now vs create price, in bps over create (10000 = 2x). */
function runupBps(vq: bigint, vt: bigint, vq0: bigint, vt0: bigint): bigint {
  if (vt <= 0n || vq0 <= 0n) return 0n;
  return (vq * vt0 * BPS) / (vt * vq0) - BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();
  const trips = new Map<Pubkey, Trip>();
  /** Distinct mints ever bought (for the adaptive filler checkpoints). */
  const tradedMints = new Set<Pubkey>();
  /** Broad tier switch: on from the start unless the adaptive filler gates it. */
  let fillerOn = !P.fillerAdaptive;
  /** Creators whose previous coin peaked >=2x; wallets early in a previous >=2x coin. */
  const provenCreators = new Set<Pubkey>();
  const smartBuyers = new Set<Pubkey>();
  const minBuy = BigInt(P.minBuyLamports);

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          devSoldSlot: 0,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          peakBps: 0n,
          done: false,
          complete: false,
          mode: null,
          earlyBuySol: 0n,
          earlyBuyers: new Set(),
          earlySellSol: 0n,
          crowned: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        const age = e.slot - c.createSlot;
        if (age <= P.probeWindow) {
          if (e.is_buy && !isDev) {
            c.earlyBuySol += sol;
            c.earlyBuyers.add(e.user);
          } else if (!e.is_buy && !isDev) {
            c.earlySellSol += sol;
          }
        }
        if (e.is_buy) {
          c.bought += sol;
          if (isDev) {
            if (e.slot - c.createSlot <= 10) c.devBuy += sol;
          } else {
            c.buyers.add(e.user);
          }
        } else if (isDev) {
          if (!c.devSold) {
            c.devSold = true;
            c.devSoldSlot = e.slot;
          }
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
        const ru = runupBps(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves), c.vq0, c.vt0);
        if (ru > c.peakBps) c.peakBps = ru;
        // A coin that just peaked >=2x crowns its creator and its opening
        // buyers: the next coins they touch start with a reputation.
        if (!c.crowned && c.peakBps >= 10_000n) {
          c.crowned = true;
          provenCreators.add(c.creator);
          for (const u of c.earlyBuyers) smartBuyers.add(u);
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold over the last `w` slots; prunes old ticks. */
  function flow(c: Coin, slot: number, w: number): bigint {
    const from = slot - w;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    for (const t of c.recent) net += t.isBuy ? t.sol : -t.sol;
    return net;
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  function exitsFor(mode: Mode): { tp1Bps: number; tp1PartBps: number; tpBps: number; slBps: number; trailArmBps: number; trailBps: number; maxHold: number } {
    if (mode === 'probe') {
      return { tp1Bps: P.probeTp1Bps, tp1PartBps: P.probeTp1PartBps, tpBps: P.probeTpBps, slBps: P.probeSlBps, trailArmBps: P.probeTrailArmBps, trailBps: P.probeTrailBps, maxHold: P.probeMaxHold };
    }
    if (mode === 'dip') {
      return { tp1Bps: 1_000_000, tp1PartBps: 0, tpBps: P.dipTpBps, slBps: P.dipSlBps, trailArmBps: 0, trailBps: 0, maxHold: P.dipMaxHold };
    }
    return { tp1Bps: P.rideTp1Bps, tp1PartBps: P.rideTp1PartBps, tpBps: P.rideTpBps, slBps: P.rideSlBps, trailArmBps: P.rideTrailArmBps, trailBps: P.rideTrailBps, maxHold: P.rideMaxHold };
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      // Adaptive filler checkpoints: if the alpha tier is finding too few
      // coins for the 20-mint guardrail, switch the broad tier on (it stays
      // on for the rest of the window once latched).
      if (P.fillerAdaptive && !fillerOn) {
        const seen = coins.size;
        if (
          (seen >= P.fillerCheckCoins && tradedMints.size < P.fillerCheckMints) ||
          (seen >= P.fillerCheckCoins2 && tradedMints.size < P.fillerCheckMints2)
        ) {
          fillerOn = true;
        }
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      // Fills: open held entries, drop harness-closed ones.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          if (P.debug) {
            const t = trips.get(f.mint);
            if (t !== undefined) {
              const recv = BigInt(f.quote_lamports);
              t.received += recv;
              const pnl = Number(t.received - t.spent) / 1e9;
              console.error(`TRIP ${t.mode} ${f.mint.slice(0, 8)} pnl ${pnl.toFixed(4)} spent ${(Number(t.spent) / 1e9).toFixed(3)} recv ${(Number(t.received) / 1e9).toFixed(3)} entryMult ${(Number(t.entryMultBps) / 10000 + 1).toFixed(2)}x buys ${t.buys} sells ${t.sells} hold ${state.slot - t.openedSlot} close ${f.client_id.slice(0, 10)}`);
              trips.delete(f.mint);
            }
          }
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.status === 'filled') {
          let t = trips.get(f.mint);
          if (t === undefined) {
            const c0 = coins.get(f.mint);
            t = { mode: c0?.mode ?? 'probe', spent: 0n, received: 0n, entryMultBps: 0n, openedSlot: f.slot, buys: 0, sells: 0 };
            trips.set(f.mint, t);
          }
          if (f.side === 'buy') {
            tradedMints.add(f.mint);
            t.spent += BigInt(f.quote_lamports) + BigInt(f.tx_fee_lamports);
            t.buys += 1;
            if (t.buys === 1) {
              const c0 = coins.get(f.mint);
              if (c0 !== undefined && BigInt(f.token_amount) > 0n) {
                t.entryMultBps = (BigInt(f.quote_lamports) * c0.vt0 * BPS) / (BigInt(f.token_amount) * c0.vq0) - BPS;
              }
            }
          } else {
            t.received += BigInt(f.quote_lamports) - BigInt(f.tx_fee_lamports);
            t.sells += 1;
          }
        }
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          const c = coins.get(f.mint);
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            best: 0n,
            tookTp1: false,
            mode: c?.mode ?? 'probe',
            devSoldAtOpen: c?.devSold ?? false,
          });
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) {
          held.delete(mint);
          if (P.debug) {
            const t = trips.get(mint);
            if (t !== undefined) {
              const pnl = Number(t.received - t.spent) / 1e9;
              console.error(`TRIP ${t.mode} ${mint.slice(0, 8)} pnl ${pnl.toFixed(4)} spent ${(Number(t.spent) / 1e9).toFixed(3)} recv ${(Number(t.received) / 1e9).toFixed(3)} entryMult ${(Number(t.entryMultBps) / 10000 + 1).toFixed(2)}x buys ${t.buys} sells ${t.sells} hold ${state.slot - t.openedSlot} close self`);
              trips.delete(mint);
            }
          }
        }
      }

      // ---- Exits first ----
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, tookTp1: false, mode: c?.mode ?? 'ride', devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const X = exitsFor(h.mode);
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (!h.tookTp1 && X.tp1PartBps > 0 && value * BPS >= basis * (BPS + BigInt(X.tp1Bps))) {
            const part = (pos.token_amount * BigInt(X.tp1PartBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: P.sellSlippageBps });
              selling.add(mint);
              h.tookTp1 = true;
              h.best = 0n;
              continue;
            }
          }
          if (value * BPS >= basis * (BPS + BigInt(X.tpBps))) exit = true;
          const sl = h.tookTp1 ? 0n : BigInt(X.slBps);
          if (value * BPS <= basis * (BPS - sl)) exit = true;
          if (X.trailArmBps > 0 && h.best * BPS >= basis * (BPS + BigInt(X.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(X.trailBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= X.maxHold) exit = true;
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: P.sellSlippageBps });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // ---- Entries ----
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      const countMode = (m: Mode) => {
        let n = 0;
        for (const h of held.values()) if (h.mode === m) n++;
        return n;
      };
      const ridesOpen = () => countMode('ride') + countMode('dip');

      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        const rq = curve.real_quote_reserves;
        const runup = runupBps(vq, vt, c.vq0, c.vt0);

        // Adds to a ride already open: scale in while it keeps proving itself.
        if (c.buysSent > 0 && c.mode === 'ride' && state.positions.has(c.mint) && !selling.has(c.mint) && !hasPendingBuy(state, c.mint)) {
          if (c.buysSent - 1 < P.rideMaxAdds && state.slot - c.lastBuySlot >= P.rideAddDelay) {
            const stepped = vq * c.lastBuyVt * BPS >= c.lastBuyVq * vt * BigInt(BPS + BigInt(P.rideAddStepBps));
            if (stepped && flow(c, state.slot, P.rideFlowWindow) >= BigInt(P.rideMinFlowLamports)) {
              const want = BigInt(P.rideAddLamports);
              const room = BigInt(P.rideStakeLamports) - c.spentSent;
              const maxBuy = state.maxBuyLamports(c.mint);
              const amount = want < room ? (want < maxBuy ? want : maxBuy) : (room < maxBuy ? room : maxBuy);
              if (amount >= minBuy && free >= amount + tx) {
                orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
                free -= amount + tx;
                c.buysSent += 1;
                c.spentSent += amount;
                c.lastBuyVq = vq;
                c.lastBuyVt = vt;
                c.lastBuySlot = state.slot;
              }
            }
          }
          continue;
        }
        if (c.buysSent > 0) continue;
        if (hasPendingBuy(state, c.mint)) continue;

        // --- probe: the opening tape in the first slots ---
        // The opening tape is the signal: first-slot buy SOL >= 10 predicts a
        // >=2x peak 84% of the time on the dev window; >= 4 distinct buyers
        // predicts 52%. Decide on the batch that carries those trades; the
        // fill lands 2 slots later, still inside the pump's first seconds.
        // A smart-money buyer or a proven creator halves the tape bars.
        // Two tiers: the alpha tier (strong tape, big stake) always buys; the
        // broad tier (weaker tape, tiny stake) only buys once the adaptive
        // filler has latched on, as guardrail insurance for a thin window.
        if (age <= P.probeMaxAge && countMode('probe') < P.probeMax) {
          let hasSmart = false;
          for (const u of c.earlyBuyers) if (smartBuyers.has(u)) { hasSmart = true; break; }
          const creatorProven = provenCreators.has(c.creator);
          const boost = (P.probeSmartRequired && hasSmart) || (P.probeCreatorRequired && creatorProven);
          const minEarlySol = boost ? BigInt(P.probeMinEarlyBuySolLamports) / 2n : BigInt(P.probeMinEarlyBuySolLamports);
          const minEarlyBuyers = boost ? 2 : P.probeMinEarlyBuyers;
          const strong =
            c.earlyBuySol >= BigInt(P.probeAlphaMinEarlyBuySolLamports) &&
            c.earlyBuyers.size >= P.probeAlphaMinEarlyBuyers &&
            c.devBuy <= BigInt(P.probeAlphaMaxDevBuyLamports) &&
            !c.devSold &&
            runup <= BigInt(P.probeAlphaMaxRunupBps) &&
            runup >= -2_000n;
          const baseOk =
            c.earlyBuySol >= minEarlySol &&
            c.earlyBuyers.size >= minEarlyBuyers &&
            c.devBuy <= BigInt(P.probeMaxDevBuyLamports) &&
            !c.devSold &&
            runup <= BigInt(P.probeMaxRunupBps) &&
            runup >= -2_000n;
          const ok = strong || (fillerOn && baseOk);
          if (ok) {
            const stake = strong ? BigInt(P.probeAlphaStakeLamports) : BigInt(P.probeStakeLamports);
            const maxBuy = state.maxBuyLamports(c.mint);
            const amount = stake < maxBuy ? stake : maxBuy;
            if (amount >= minBuy && free >= amount + tx) {
              orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
              free -= amount + tx;
              c.buysSent = 1;
              c.spentSent = amount;
              c.lastBuyVq = vq;
              c.lastBuyVt = vt;
              c.lastBuySlot = state.slot;
              c.mode = 'probe';
              continue;
            }
          }
        }

        // --- ride: real SOL crossing the traction line ---
        if (age <= P.rideMaxAge && ridesOpen() < P.rideMax) {
          const ok =
            rq >= BigInt(P.rideMinRqLamports) &&
            rq <= BigInt(P.rideMaxRqLamports) &&
            c.buyers.size >= P.rideMinBuyers &&
            runup >= BigInt(P.rideMinRunupBps) &&
            runup <= BigInt(P.rideMaxRunupBps) &&
            (!P.rideSkipDevSold || !c.devSold) &&
            flow(c, state.slot, P.rideFlowWindow) >= BigInt(P.rideMinFlowLamports);
          if (ok) {
            const maxBuy = state.maxBuyLamports(c.mint);
            const amount = BigInt(P.rideFirstLamports) < maxBuy ? BigInt(P.rideFirstLamports) : maxBuy;
            if (amount >= minBuy && free >= amount + tx) {
              orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
              free -= amount + tx;
              c.buysSent = 1;
              c.spentSent = amount;
              c.lastBuyVq = vq;
              c.lastBuyVt = vt;
              c.lastBuySlot = state.slot;
              c.mode = 'ride';
              continue;
            }
          }
        }

        // --- dip: peaked, retraced, flow returning ---
        if (age <= P.dipMaxAge && ridesOpen() < P.rideMax) {
          const retraced = c.peakBps - runup;
          const ok =
            c.peakBps >= BigInt(P.dipMinPeakBps) &&
            retraced >= BigInt(P.dipRetraceBps) &&
            runup >= 0n &&
            rq >= BigInt(P.dipMinRqLamports) &&
            c.buyers.size >= P.dipMinBuyers &&
            flow(c, state.slot, P.dipFlowWindow) >= BigInt(P.dipMinFlowLamports);
          if (ok) {
            const maxBuy = state.maxBuyLamports(c.mint);
            const amount = BigInt(P.dipStakeLamports) < maxBuy ? BigInt(P.dipStakeLamports) : maxBuy;
            if (amount >= minBuy && free >= amount + tx) {
              orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
              free -= amount + tx;
              c.buysSent = 1;
              c.spentSent = amount;
              c.lastBuyVq = vq;
              c.lastBuyVt = vt;
              c.lastBuySlot = state.slot;
              c.mode = 'dip';
              continue;
            }
          }
        }
      }
      return orders;
    },
  };
}
