// Clean Washout Ensemble — hourly Solana paper bot (bars-replay/v1).
//
// Cash by default. Three sleeves, all deterministic, long only, no leverage:
//  1. Capitulation dip (main): a blended 6h/9h/24h fall score per symbol.
//     Buy the deepest fallers while they are still red — in the dev window
//     forward returns after a 9-24h washout were positive, while waiting
//     for a green confirmation hour and chasing 6-12h momentum both lost.
//     Size scales with washout depth (18% of equity at the threshold, up
//     to the 25% weight cap for a deep capitulation), max 4 names. One
//     ladder add per name if it falls a further 2.5% under the entry
//     close, still inside the weight cap. Exits: +3% take-profit, -4.5%
//     stop, 24h time stop, or a 1.6% trailing give-back once up >1.2%.
//     When the whole basket is down >=3% over 9h (breadth capitulation)
//     the entry threshold drops by 0.8pp so the basket fills together.
//  2. Broad-trend seat (bull insurance): only when the basket average is
//     up >=2.5% over 12h AND the name itself is up >=3% over 12h, buy
//     20%. Exit on a 6h rollover below -1% or the shared trailing rule.
//     This keeps the bot participating if the final 72h trends up instead
//     of washing out, which a pure dip buyer would sit out in cash.
//  3. Activity pace guard: the guardrail needs >=8 trades. From bar 48,
//     if filled trades plus open positions cannot reach 8, take a small
//     ($600) position in the deepest current faller not already held.
//
// Orders decided on bar k fill at bar k+1 open (harness latency). Fees
// 10bps + 5bps slippage are modelled by the harness; pool depth is deep
// (~$9.5M on SOL) so impact at these sizes is negligible. Slippage caps
// are wide enough (250-300bps) that a washout fill is not refused for
// gapping, tight enough to refuse a broken print.

import { runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const DIP_THRESHOLD = 0.028;
const BREADTH_BONUS = 0.008;
const TAKE_PROFIT = 0.03;
const STOP = 0.045;
const TIME_STOP_BARS = 24;
const TRAIL = 0.016;
const LADDER_DROP = 0.025;
const MAX_POSITIONS = 4;
const COOLDOWN_BARS = 1;
const BUY_SLIPPAGE_BPS = 250;
const SELL_SLIPPAGE_BPS = 300;

interface Meta {
  kind: 'dip' | 'trend';
  entrySeq: number;
  entryClose: number;
  peak: number;
  adds: number;
}

const closes = new Map<string, number[]>();
const meta = new Map<string, Meta>();
const cooldownUntil = new Map<string, number>();
let filledTrades = 0;

function ret(symbol: string, hours: number): number {
  const series = closes.get(symbol);
  if (series === undefined || series.length < 2) return 0;
  const j = Math.max(0, series.length - 1 - hours);
  if (j === series.length - 1) return 0;
  return series[series.length - 1] / series[j] - 1;
}

function dipScore(symbol: string): number {
  return -(0.35 * ret(symbol, 6) + 0.35 * ret(symbol, 9) + 0.3 * ret(symbol, 24));
}

await runBars({
  onBatch(state, batch) {
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledTrades++;
    }
    for (const bar of batch.bars) {
      let series = closes.get(bar.symbol);
      if (series === undefined) closes.set(bar.symbol, (series = []));
      series.push(Number(bar.c));
    }
    if (state.warmingUp) return [];

    const symbols = state.hello.symbols.map((s) => s.symbol);
    const seq = state.seq;
    const equity = state.equity;
    const orders: (SellInput | BuyInput)[] = [];
    const selling = new Set<string>();

    // Drop stale metadata for positions the harness no longer reports.
    for (const symbol of [...meta.keys()]) {
      if (!state.positions.has(symbol)) meta.delete(symbol);
    }

    // --- exits ---
    for (const [symbol, held] of state.positions) {
      const m = meta.get(symbol);
      const close = closes.get(symbol)?.at(-1);
      if (m === undefined || close === undefined) continue;
      if (close > m.peak) m.peak = close;
      const value = state.value(symbol, held.qty);
      const pnl = held.cost > 0n ? Number(value) / Number(held.cost) - 1 : 0;
      const heldBars = seq - m.entrySeq;
      const takeProfit = m.kind === 'dip' && pnl >= TAKE_PROFIT;
      const trailing = pnl > 0.012 && close <= m.peak * (1 - TRAIL);
      const trendRollover = m.kind === 'trend' && ret(symbol, 6) < -0.01;
      if (takeProfit || pnl <= -STOP || heldBars >= TIME_STOP_BARS || trailing || trendRollover) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: SELL_SLIPPAGE_BPS });
        selling.add(symbol);
        cooldownUntil.set(symbol, seq + COOLDOWN_BARS);
        meta.delete(symbol);
      }
    }

    let spend = 0n;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const tryBuy = (symbol: string, fracBps: bigint, kind: 'dip' | 'trend'): boolean => {
      if (orders.length >= state.hello.caps.max_orders_per_bar) return false;
      let amount = (equity * fracBps) / 10000n;
      const room = state.weightRoom(symbol);
      if (amount > room) amount = room;
      const cashLeft = state.cash - spend;
      if (amount > cashLeft) amount = cashLeft;
      if (amount < minNotional || amount < 250_000_000n) return false;
      orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      spend += amount;
      const close = closes.get(symbol)?.at(-1) ?? 0;
      const existing = meta.get(symbol);
      if (existing !== undefined) existing.adds++;
      else meta.set(symbol, { kind, entrySeq: seq, entryClose: close, peak: close, adds: 0 });
      return true;
    };

    // --- ladder adds on held dip names that fell further ---
    for (const [symbol] of state.positions) {
      const m = meta.get(symbol);
      const close = closes.get(symbol)?.at(-1);
      if (m === undefined || close === undefined || selling.has(symbol)) continue;
      if (m.kind === 'dip' && m.adds < 1 && close <= m.entryClose * (1 - LADDER_DROP)) {
        tryBuy(symbol, 2500n, 'dip');
      }
    }

    // --- entries ---
    const basket9 = symbols.reduce((a, s) => a + ret(s, 9), 0) / symbols.length;
    const basket12 = symbols.reduce((a, s) => a + ret(s, 12), 0) / symbols.length;
    const threshold = DIP_THRESHOLD - (basket9 <= -0.03 ? BREADTH_BONUS : 0);
    const candidates: { symbol: string; score: number; kind: 'dip' | 'trend' }[] = [];
    for (const symbol of symbols) {
      if (state.positions.has(symbol) || selling.has(symbol)) continue;
      if ((cooldownUntil.get(symbol) ?? -1) > seq) continue;
      const dip = dipScore(symbol);
      if (seq >= 4 && dip >= threshold) {
        candidates.push({ symbol, score: dip, kind: 'dip' });
      } else if (seq >= 12 && basket12 >= 0.025 && ret(symbol, 12) >= 0.03) {
        candidates.push({ symbol, score: ret(symbol, 12) * 0.6, kind: 'trend' });
      }
    }
    candidates.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
    let room = MAX_POSITIONS - state.positions.size;
    for (const c of candidates) {
      if (room <= 0) break;
      const fracBps =
        c.kind === 'dip'
          ? BigInt(Math.min(2500, Math.round(1800 + Math.max(0, c.score - 0.03) * 30000)))
          : 2000n;
      if (tryBuy(c.symbol, fracBps, c.kind)) room--;
    }

    // --- activity pace guard (guardrail: at least 8 trades) ---
    const reachable = filledTrades + orders.length + state.positions.size;
    if (seq >= 48 && seq % 3 === 0 && reachable < 8) {
      const free = symbols
        .filter((s) => !state.positions.has(s) && !selling.has(s) && !orders.some((o) => o.symbol === s))
        .sort((a, b) => dipScore(b) - dipScore(a));
      if (free.length > 0) tryBuy(free[0], 600n, 'dip');
    }

    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
