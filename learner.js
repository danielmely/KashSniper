// Learner: a bet kind that is not a fixed rule. It is a small online logistic model that predicts the chance YES wins from what the market and the coin
// are doing (the contract's own price, distance to the target in typical moves, short momentum, minutes left, time of day) and it keeps learning from
// every settled market. It bets a side only when its own win chance beats the price paid (after slippage and fee) by the chosen number of cents.
// It starts out believing the market price exactly (so it bets nothing), and moves away from that only where the settled history proves it wrong.
import { ctxOf, volFromB, momZ, feeC } from "./strategy.js";
import { MISSING, B_LEN } from "./history.js";

export const NF = 9, WARM = 300; // WARM = settled markets the model must have learned from before it may bet
const cl = (v, a, b) => Math.max(a, Math.min(b, v)), lg = (p) => { p = cl(p, 0.01, 0.99); return Math.log(p / (1 - p)); };
const W0 = [0, 1, 0, 0, 0, 0, 0, 0, 0]; // prior: the price itself is right
export function newModel() { return { w: W0.slice(), n: 0 }; }
export function predict(M, x) { let z = 0; for (let i = 0; i < NF; i++) z += M.w[i] * x[i]; return 1 / (1 + Math.exp(-cl(z, -12, 12))); }
export function update(M, x, won) {
  const p = predict(M, x), e = (won ? 1 : 0) - p, lr = 0.02 / Math.sqrt(1 + M.n / 4000);
  for (let i = 0; i < NF; i++) M.w[i] += lr * (e * x[i] - 0.0005 * (M.w[i] - W0[i])); // small pull back toward "the price is right"
  M.n++;
}
// y = YES price in cents, spot/target = index and strike, vol = annual volatility, m = minutes left, then1/3/5 = index 1/3/5 minutes earlier, close = market close (seconds)
export function feat(y, spot, target, vol, m, then1, then3, then5, close) {
  const c = ctxOf(spot, target, vol, m); if (!c || !(y > 0 && y < 100)) return null;
  const mz = (t, L) => { const v = momZ(spot, t, vol, L); return v === null ? 0 : cl(v, -5, 5); };
  const h = ((((close - 5 * 3600) % 86400) + 86400) % 86400) / 3600, a = (h / 24) * 2 * Math.PI;
  return [1, lg(y / 100), cl(c.d, -5, 5), mz(then1, 1), mz(then3, 3), mz(then5, 5), Math.sin(a), Math.cos(a), m / 14];
}
export function featAt(s, k) {
  const y = s.p[k]; if (y === MISSING || !s.b || !(s.b[k] > 0) || !(s.tg > 0)) return null; const vol = volFromB(s.b, k); if (!vol) return null;
  const at = (L) => (k + L < B_LEN && s.b[k + L] > 0 ? s.b[k + L] : null);
  return feat(y, s.b[k], s.tg, vol, k, at(1), at(3), at(5), s.close);
}
export function trainOn(M, s) { for (let k = 1; k <= 14; k++) { const x = featAt(s, k); if (x) update(M, x, s.won); } }
// Walk-forward state for a test: the model only ever learns from markets that had already closed before the one being decided (15 minutes of margin)
export function walk(all) { return { M: newModel(), all, i: 0, markets: 0 }; }
export function advance(L, closeSec) { while (L.i < L.all.length && L.all[L.i].close <= closeSec - 900) { trainOn(L.M, L.all[L.i]); L.i++; L.markets++; } }
// Best side for a decision, or null. cents: price of the side before slippage.
export function decide(M, markets, pYes, y, q, slip, ok) {
  if (markets < WARM) return null; let best = null;
  for (const side of ["yes", "no"]) {
    const sp = side === "yes" ? y : 100 - y, c = sp + slip; if (!ok(side) || sp < q.lo || sp > q.hi || c >= 99) continue;
    const edge = 100 * (side === "yes" ? pYes : 1 - pYes) - (c + feeC(c)); if (edge >= q.edge && (!best || edge > best.edge)) best = { side, edge };
  }
  return best;
}
