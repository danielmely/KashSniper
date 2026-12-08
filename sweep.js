// Strategy sweep: tries every kind of bet x minutes-left x side on the stored history and ranks what made money.
// Robustness: the window is split into an older and a recent half, and the newest 30% is scored on its own as a held-back test. A combo only counts as "holds up" if BOTH halves AND the held-back 30% profit, so one lucky stretch can't win.
import { backtest, KINDS } from "./backtest.js";
const DAY = 86400000, MIN_TRADES = 60;
// admin-only kinds (the 15-minute streak) are left out of the normal sweep: they have their own test on the Streaks page
export async function runSweep(samplesOf, coins, { days = 365, now = Date.now(), onProgress = () => {}, kinds: only = null } = {}) {
  const rows = [], kinds = only || Object.keys(KINDS).filter((k) => !KINDS[k].admin), sides = ["both", "yes", "no"], mins = Array.from({ length: 14 }, (_, i) => i + 1);
  const base = { amount: 1000, sizeMode: "fixed", fixed: 5, maxBet: 250 }; // same $5 per bet everywhere so results compare fairly
  const variants = (kind) => (kind === "wstreak" ? [2, 3, 4, 5, 6].flatMap((n) => [0, 1].map((mode) => ({ n, mode }))) : [null]); // streak bets: every run length, continue or reverse
  let done = 0; const total = coins.length * kinds.reduce((a, k) => a + variants(k).length, 0) * sides.length * mins.length;
  const half = Math.floor(days / 2), tail = Math.max(14, Math.round(days * 0.3));
  for (const coin of coins) {
    const samples = samplesOf(coin);
    for (const kind of kinds) for (const vr of variants(kind)) for (const side of sides) for (const m of mins) {
      const o = { ...base, kinds: [kind], minutes: [m], sides: side, ...(vr ? { kp: { [kind]: vr } } : {}) };
      await new Promise((r) => setImmediate(r)); // let the live bots and users breathe between combos
      const all = backtest(samples, { ...o, days, now }), a = backtest(samples, { ...o, days: half, now: now - (days - half) * DAY }), b = backtest(samples, { ...o, days: days - half, now }), c = backtest(samples, { ...o, days: tail, now });
      done++; if (done % 50 === 0) onProgress(done / total);
      if (all.trades < MIN_TRADES) continue;
      const staked = all.avgBet * all.trades;
      rows.push({ coin, kind, label: KINDS[kind].label + (vr ? `: ${vr.n} in a row, ${vr.mode ? "reverse" : "continue"}` : ""), vr: vr || undefined, side, min: m, trades: all.trades, win: all.winRate, pnl: all.pnl, roi: staked ? all.pnl / staked : 0, ab: +all.avgBet.toFixed(2), aw: all.avgWin == null ? 0 : +all.avgWin.toFixed(2), awr: all.avgBet && all.avgWin != null ? +(all.avgWin / all.avgBet).toFixed(3) : 0, ddb: all.avgBet ? +((all.maxDrawdown * base.amount) / all.avgBet).toFixed(1) : 0, older: a.pnl, recent: b.pnl, oos: c.pnl, oosN: c.trades, holds: a.pnl > 0 && b.pnl > 0 && c.pnl > 0, span: all.coverage.spanDays });
    }
  }
  rows.sort((x, y) => (y.holds - x.holds) || (y.pnl - x.pnl));
  return { at: now, days, minTrades: MIN_TRADES, tested: done, profitable: rows.filter((r) => r.pnl > 0).length, holds: rows.filter((r) => r.holds).length, top: rows.slice(0, 40), worst: [...rows].sort((x, y) => x.pnl - y.pnl).slice(0, 5), all: rows.map((r) => ({ ...r, win: +r.win.toFixed(4), roi: +r.roi.toFixed(4), pnl: Math.round(r.pnl), older: Math.round(r.older), recent: Math.round(r.recent), oos: Math.round(r.oos), span: undefined })) };
}
