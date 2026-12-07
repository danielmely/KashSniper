// The strategy engine. Given everything Kalshi's history says, plus the user's money and the
// time left, find ONE strategy: which side, what price band, when to cash out, how much to put in.
//
// Honesty rules built in:
//  * Prices include a 1-cent slippage on every trade and Kalshi's taker fee (7% x P x (1-P)).
//  * The strategy is CHOSEN on the older 70% of markets and CHECKED on the newest 30%. It is only
//    recommended if it also made money on markets it never saw while being chosen.
//  * Selection uses a conservative statistical lower bound, because thousands of combinations are compared.
//  * Position size is a quarter of the Kelly bet, using the lower bound of the edge, capped at 10%.
import { MISSING, B_LEN } from "./history.js";

export const FEE = 0.07, SLIP = 2, Z_SEL = 2.0, Z_SIZE = 1.645, MIN_TRAIN = 40, MIN_CLUSTERS = 15, MIN_TEST = 20, TOP_K = 8, Z_TEST = 1.28, KELLY_FRACTION = 0.25, MAX_FRACTION = 0.10, LEAN_FRACTION = 0.02;
export const BANDS = [[1, 10], [10, 20], [20, 30], [30, 40], [40, 50], [50, 60], [60, 70], [70, 80], [80, 90], [90, 100]];
export const RULES = [{ id: "hold" }, { id: "tp", x: 3 }, { id: "tp", x: 6 }, { id: "tp", x: 10 }, { id: "tp", x: 20 }];
// Entry filters. "any" = no Bitcoin check (the original strategy). "far" = bet the side Bitcoin is already on, only when it is
// at least z volatility-units from the target. "gap" = bet only when a fair-value model of Bitcoin's distance says the contract is
// worth at least g cents more than its price. All three use Bitcoin's price relative to the target, which is what settles these markets.
export const FILTERS = [{ id: "any" }, { id: "far", z: 1 }, { id: "far", z: 2 }, { id: "gap", g: 8 }, { id: "gap", g: 15 }];
const MIN_YEAR = 525600, erfx = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)), y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; };
const PhiN = (x) => 0.5 * (1 + erfx(x / Math.SQRT2));
// annualized volatility from the 30 minutes of 1-minute Bitcoin prices before a market closed (b[i] = price i minutes before close)
export function volFromB(b, k) {
  const r = []; for (let i = k; i < B_LEN - 1; i++) if (b[i] > 0 && b[i + 1] > 0) r.push(Math.log(b[i] / b[i + 1]));
  if (r.length < 8) return null;
  const m = r.reduce((x, y) => x + y, 0) / r.length, sd = Math.sqrt(r.reduce((x, y) => x + (y - m) ** 2, 0) / (r.length - 1));
  return Math.min(5, Math.max(0.05, sd * Math.sqrt(MIN_YEAR)));
}
// These markets settle on the AVERAGE of the last 60 seconds of Kalshi's index, not the last price. With `leftSec` seconds to go:
// - more than 60 s left: the average is centred on today's price, and its uncertainty is the wait until the window opens plus ~20 s-equivalent for averaging
// - 60 s or less: part of the average is already known (`avgSoFar` over the elapsed part); only the remaining seconds are uncertain
export function settleProb({ spot, target, vol, leftSec, avgSoFar }) {
  if (!(spot > 0 && target > 0 && vol > 0)) return null;
  const sig2 = (spot * vol) ** 2 / (MIN_YEAR * 60); // price variance per second
  let mu = spot, v;
  if (leftSec > 60) v = sig2 * (leftSec - 60 + 20);
  else { const r = Math.max(0, leftSec), e = 60 - r, known = avgSoFar > 0 ? avgSoFar : spot; mu = (e * known + r * spot) / 60; v = (r / 60) ** 2 * sig2 * (r / 3); }
  if (v < 1e-9) return mu >= target ? 1 : 0;
  return PhiN((mu - target) / Math.sqrt(v));
}
// d = distance from target in volatility units (using the averaged-settlement spread); fair = model value of YES in cents
// How far the index moved over `L` minutes, in units of its typical move over that time (positive = up)
export const momZ = (now, then, vol, L) => (now > 0 && then > 0 && vol > 0 && L > 0 ? Math.log(now / then) / (vol * Math.sqrt(L / MIN_YEAR)) : null);
// RSI (Wilder) of a list of closing prices, oldest first; needs at least period + 1 closes
export function rsi(c, period) {
  if (!c || c.length < period + 1 || c.some((x) => !(x > 0))) return null;
  let g = 0, l = 0; for (let i = 1; i <= period; i++) { const d = c[i] - c[i - 1]; if (d >= 0) g += d; else l -= d; }
  g /= period; l /= period;
  for (let i = period + 1; i < c.length; i++) { const d = c[i] - c[i - 1]; g = (g * (period - 1) + Math.max(0, d)) / period; l = (l * (period - 1) + Math.max(0, -d)) / period; }
  return l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l);
}
// RSI from the stored per-minute index prices (slot k = k minutes before close). step = candle length in minutes (1 or 5), candles close at k, k+step, ...
export function rsiAt(b, k, period, step) {
  const c = []; for (let i = period; i >= 0; i--) { const v = b[k + i * step]; if (!(v > 0)) return null; c.push(v); }
  return rsi(c, period);
}
// ---- Day-trading signals on the per-minute index prices. c = closes, oldest first, the last one is the price now. Each returns "up", "down" or null.
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const emaS = (a, p) => { const k = 2 / (p + 1); let e = a[0]; const out = [e]; for (let i = 1; i < a.length; i++) { e = a[i] * k + e * (1 - k); out.push(e); } return out; };
const niceStep = (x) => { const e = Math.pow(10, Math.floor(Math.log10(x))), f = x / e; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * e; };
export function dirOf(kind, c, q) {
  const n = c.length; if (!c.every((x) => x > 0)) return null; const now = c[n - 1];
  if (kind === "bb") { // Bollinger bands: outside the band = stretched. mode 0 bets on the snap back, mode 1 bets it keeps going
    const w = Math.round(q.n); if (n < w) return null; const s = c.slice(-w), m = avg(s), sd = Math.sqrt(avg(s.map((x) => (x - m) ** 2))); if (!(sd > 0)) return null;
    if (now > m + q.k * sd) return q.mode === 1 ? "up" : "down"; if (now < m - q.k * sd) return q.mode === 1 ? "down" : "up"; return null;
  }
  if (kind === "macd") { // MACD line crossing its signal line
    const f = Math.round(q.fast), sl = Math.round(q.slow), sg = Math.round(q.sig); if (n < sl + sg + 1) return null;
    const ef = emaS(c, f), es = emaS(c, sl), m = ef.map((x, i) => x - es[i]), sig = emaS(m, sg), h1 = m[n - 1] - sig[n - 1], h0 = m[n - 2] - sig[n - 2];
    return h0 <= 0 && h1 > 0 ? "up" : h0 >= 0 && h1 < 0 ? "down" : null;
  }
  if (kind === "breakout") { // price leaves the range of the last n minutes
    const w = Math.round(q.n); if (n < w + 1) return null; const prev = c.slice(-w - 1, -1); return now > Math.max(...prev) ? "up" : now < Math.min(...prev) ? "down" : null;
  }
  if (kind === "adx") { // trend strength from close-to-close moves (no highs/lows are stored): trade with the trend only when it is strong
    const p = Math.round(q.p); if (n < 2 * p + 2) return null; const pdm = [], mdm = [], tr = [];
    for (let i = 1; i < n; i++) { const d = c[i] - c[i - 1]; pdm.push(Math.max(d, 0)); mdm.push(Math.max(-d, 0)); tr.push(Math.abs(d)); }
    let sp = pdm.slice(0, p).reduce((x, y) => x + y, 0), sm = mdm.slice(0, p).reduce((x, y) => x + y, 0), st = tr.slice(0, p).reduce((x, y) => x + y, 0), pdi = 0, mdi = 0; const dx = [];
    for (let i = p; i <= pdm.length; i++) { if (i > p) { sp = sp - sp / p + pdm[i - 1]; sm = sm - sm / p + mdm[i - 1]; st = st - st / p + tr[i - 1]; } if (!(st > 0)) return null; pdi = 100 * sp / st; mdi = 100 * sm / st; dx.push(pdi + mdi > 0 ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0); }
    if (dx.length < p) return null; const adx = avg(dx.slice(-p)); return adx >= q.min ? (pdi > mdi ? "up" : mdi > pdi ? "down" : null) : null;
  }
  if (kind === "level") { // round-number price levels (steps picked from the price itself, e.g. $500 for Bitcoin). mode 0: bounce off it, mode 1: break through it
    if (n < 2) return null; const step = niceStep(now * q.stepPct / 100), lvl = Math.round(now / step) * step; if (Math.abs(now - lvl) / now * 100 > q.near) return null;
    const above = now >= lvl, falling = c[n - 2] > now, rising = c[n - 2] < now; let d = above && falling ? "up" : !above && rising ? "down" : null; // touching from above = support, from below = resistance
    if (d && q.mode === 1) d = d === "up" ? "down" : "up"; return d;
  }
  // ---- Price action. Candles are built from the per-minute closes: each candle opens at the previous candle's close, and its high and low are the highest and lowest minute close inside it.
  if (PA_KINDS.includes(kind)) {
    const step = Math.max(1, Math.round(q.step || 1)), cs = candlesOf(c, step), m = cs.length, L = cs[m - 1];
    if (kind === "engulf") { // a candle that swallows the one before it, in the opposite color: reversal
      if (m < 2) return null; const a = cs[m - 2], bA = Math.abs(a.c - a.o), bB = Math.abs(L.c - L.o); if (!(bA > 0) || bB < bA * q.ratio) return null;
      if (a.c < a.o && L.c > L.o && L.c >= a.o) return "up"; if (a.c > a.o && L.c < L.o && L.c <= a.o) return "down"; return null;
    }
    if (kind === "pin") { // hammer / pin bar: a long wick means the price was pushed out and rejected
      const rg = L.h - L.l; if (!(rg > 0)) return null; const body = Math.max(Math.abs(L.c - L.o), rg * 0.05), lo = Math.min(L.o, L.c) - L.l, up = L.h - Math.max(L.o, L.c);
      if (lo >= q.wick * body && up <= body) return "up"; if (up >= q.wick * body && lo <= body) return "down"; return null;
    }
    if (kind === "doji") { // a candle with almost no body (indecision) after a move: bet on a reversal (mode 0) or the move continuing (mode 1)
      if (m < 3) return null; const rg = L.h - L.l; if (!(rg > 0) || Math.abs(L.c - L.o) > rg * q.body / 100) return null;
      const mv = cs[m - 2].c - cs[m - 3].o; if (!mv) return null; const d = mv > 0 ? "up" : "down"; return q.mode === 1 ? d : d === "up" ? "down" : "up";
    }
    if (kind === "struct") { // market structure: every candle makes a higher high and a higher low (up) or a lower high and a lower low (down)
      const k = Math.round(q.n); if (m < k) return null; const r = cs.slice(-k); let up = true, dn = true;
      for (let i = 1; i < r.length; i++) { if (!(r[i].h > r[i - 1].h && r[i].l > r[i - 1].l)) up = false; if (!(r[i].h < r[i - 1].h && r[i].l < r[i - 1].l)) dn = false; } return up ? "up" : dn ? "down" : null;
    }
    if (kind === "streak") { // several candles of the same color in a row (optionally bigger than the recent ones): follow it (mode 0) or fade it (mode 1)
      const k = Math.round(q.n); if (m < k) return null; const r = cs.slice(-k); const green = r.every((x) => x.c > x.o), red = r.every((x) => x.c < x.o); if (!green && !red) return null;
      if (q.big > 0) { const prior = cs.slice(Math.max(0, m - k - 4), m - k); if (prior.length < 2) return null; const ab = avg(prior.map((x) => x.h - x.l)); if (!(ab > 0) || avg(r.map((x) => Math.abs(x.c - x.o))) < q.big * ab) return null; }
      const d = green ? "up" : "down"; return q.mode === 1 ? (d === "up" ? "down" : "up") : d;
    }
  }
  if (kind === "macross") { // moving averages: the fast one crossing the slow one (mode 0), or the price crossing the slow one (mode 1)
    const f = Math.round(q.fast), sl = Math.round(q.slow); if (n < sl + 2) return null; const es = emaS(c, sl);
    if (q.mode === 1) return c[n - 2] <= es[n - 2] && now > es[n - 1] ? "up" : c[n - 2] >= es[n - 2] && now < es[n - 1] ? "down" : null;
    const ef = emaS(c, f), d1 = ef[n - 1] - es[n - 1], d0 = ef[n - 2] - es[n - 2]; return d0 <= 0 && d1 > 0 ? "up" : d0 >= 0 && d1 < 0 ? "down" : null;
  }
  if (kind === "retest") { // the price broke out of its range, came back to the broken level and is bouncing off it (old resistance becomes support, and the mirror)
    const w = Math.round(q.n); if (n < w + 6) return null; const base = c.slice(n - w - 6, n - 6), rec = c.slice(-6, -1), hi = Math.max(...base), lo = Math.min(...base), near = (q.near / 100) * now;
    if (rec.some((x) => x > hi) && Math.abs(now - hi) <= near && now > c[n - 2]) return "up"; if (rec.some((x) => x < lo) && Math.abs(now - lo) <= near && now < c[n - 2]) return "down"; return null;
  }
  return null;
}
// Candles from closes (oldest first): candle i covers `step` minutes, opening at the close before it.
const candlesOf = (c, step) => { const out = []; for (let j = c.length - 1; j - step >= 0; j -= step) { const seg = c.slice(j - step, j + 1); out.unshift({ o: c[j - step], h: Math.max(...seg), l: Math.min(...seg), c: c[j] }); } return out; };
export const PA_KINDS = ["engulf", "pin", "doji", "struct", "streak"];
// How many one-minute closes a day-trading signal needs (the newest one is the price now)
export function dayLen(kind, q) {
  const st = Math.max(1, Math.round(q.step || 1));
  const n = kind === "bb" ? q.n : kind === "macd" ? q.slow + q.sig + 1 : kind === "breakout" ? q.n + 1 : kind === "adx" ? 2 * q.p + 2 : kind === "engulf" ? 2 * st + 1 : kind === "pin" ? st + 1 : kind === "doji" ? 3 * st + 1 : kind === "struct" ? q.n * st + 1 : kind === "streak" ? (q.n + (q.big > 0 ? 4 : 0)) * st + 1 : kind === "macross" ? q.slow + 2 : kind === "retest" ? q.n + 6 : 2;
  return Math.round(n);
}
// ---- Volume and level signals. c = closes, v = volumes (same minutes, oldest first, the last is the latest finished minute), lv = the level slots from extras.js.
export function volDir(kind, c, v, q) {
  const n = c.length; if (!c.every((x) => x > 0) || !v.every((x) => x >= 0)) return null;
  if (kind === "volspike") { // a burst of volume with the price moving: follow it (mode 0) or fade it (mode 1)
    const base = v.slice(0, -1), b = avg(base); if (!(b > 0) || v[n - 1] < q.mult * b) return null; const mv = c[n - 1] - c[n - 2]; if (!mv) return null;
    const d = mv > 0 ? "up" : "down"; return q.mode === 1 ? (d === "up" ? "down" : "up") : d;
  }
  if (kind === "vwap") { // volume-weighted average price: trend (mode 0) says above it = up, revert (mode 1) says it snaps back to it
    const tv = v.reduce((x, y) => x + y, 0); if (!(tv > 0)) return null; const vw = c.reduce((a, x, i) => a + x * v[i], 0) / tv, dev = (c[n - 1] - vw) / vw * 100; if (Math.abs(dev) < q.dev) return null;
    const d = dev > 0 ? "up" : "down"; return q.mode === 1 ? (d === "up" ? "down" : "up") : d;
  }
  if (kind === "flow") { // which way the volume has been flowing: volume on up-minutes minus volume on down-minutes, as a share of all volume
    let sg = 0, tv = 0; for (let i = 1; i < n; i++) { const m = c[i] - c[i - 1]; sg += (m > 0 ? 1 : m < 0 ? -1 : 0) * v[i]; tv += v[i]; } if (!(tv > 0)) return null; const sh = sg / tv; return Math.abs(sh) < q.min ? null : sh > 0 ? "up" : "down";
  }
  return null;
}
export function lvlDir(kind, c, lv, q) { // hourly and daily levels: bounce off the nearest one (mode 0) or break through it (mode 1)
  const n = c.length; if (n < 2 || !c.every((x) => x > 0)) return null; const idx = kind === "hourlvl" ? [0, 1, 2] : [3, 4, 5, 6, 7, 8], now = c[n - 1], prev = c[n - 2];
  const L = idx.map((i) => lv[i]).filter((x) => x > 0); if (!L.length) return null;
  if (q.mode === 1) { for (const x of L) { if (prev < x && now >= x) return "up"; if (prev > x && now <= x) return "down"; } return null; }
  let best = null; for (const x of L) if (Math.abs(now - x) / now * 100 <= q.near && (best === null || Math.abs(now - x) < Math.abs(now - best))) best = x; if (best === null) return null;
  return now >= best && prev > now ? "up" : now < best && prev < now ? "down" : null; // touching a level from above = support, from below = resistance
}
export const EXTRA_KINDS = ["volspike", "vwap", "flow", "hourlvl", "daylvl"];
export const DAY_KINDS = ["bb", "macd", "breakout", "adx", "level", "engulf", "pin", "doji", "struct", "streak", "macross", "retest"];
export function ctxOf(spot, target, vol, minutes) {
  if (!(spot > 0 && target > 0 && vol > 0 && minutes > 0)) return null;
  const sd = vol * Math.sqrt(Math.max(20, 60 * minutes - 40) / (MIN_YEAR * 60)), d = Math.log(spot / target) / sd;
  return { d, fair: 100 * PhiN(d - 0.5 * sd) };
}
// sp = the price (cents) of the side being bought, before slippage
export function passes(f, side, ctx, sp) {
  if (!f || f.id === "any") return true;
  if (!ctx) return false;
  if (f.id === "far") return side === "yes" ? ctx.d >= f.z : ctx.d <= -f.z;
  if (f.id === "gap") return (side === "yes" ? ctx.fair : 100 - ctx.fair) - sp >= f.g;
  return false;
}
export function filterText(f, side) {
  if (!f || f.id === "any") return "";
  if (f.id === "far") return "Bitcoin must already be on the " + (side === "no" ? "NO (below-target)" : side === "yes" ? "YES (above-target)" : "winning") + " side by at least " + f.z + (f.z === 1 ? " typical move" : " typical moves") + " of its recent size";
  return "a Bitcoin fair-value model must say the contract is worth at least " + f.g + "¢ more than its price";
}
const ctxAt = (s, k) => { if (!s.b || !(s.tg > 0) || !(s.b[k] > 0)) return null; const v = volFromB(s.b, k); return v ? ctxOf(s.b[k], s.tg, v, k) : null; };
export const feeC = (c) => (FEE * c * (100 - c)) / 100; // cents per contract

const bandOf = (sp) => BANDS.findIndex(([lo, hi]) => sp >= lo && sp < hi);

// One historical bet: entering `side` at k minutes before close under `rule`.
// Returns { bi (band index), r (net return per $ staked), hit } or null when it could not have been placed.
export function simulate(s, k, side, rule) {
  const p = s.p, y = p[k];
  if (y === MISSING) return null;
  const sp = side === "yes" ? y : 100 - y, bi = bandOf(sp);
  if (bi < 0) return null;
  const c = sp + SLIP; if (c >= 99) return null;
  const cost = c + feeC(c), win = side === "yes" ? s.won : !s.won;
  if (rule.id === "tp") {
    const target = c + rule.x; if (target > 99) return null;
    for (let j = k - 1; j >= 1; j--) {
      if (p[j] === MISSING) continue;
      const sj = side === "yes" ? p[j] : 100 - p[j];
      if (sj >= target) { const exit = sj - SLIP; return { bi, r: (exit - feeC(exit) - cost) / cost, hit: true }; }
    }
  }
  return { bi, r: ((win ? 100 : 0) - cost) / cost, hit: false };
}

// Markets from the same event (e.g. every strike of one Bitcoin hour) resolve together, so they are
// not independent. This standard error groups returns by event, which is the honest way to count them.
export function meanSeCluster(items) {
  const n = items.length; if (!n) return { n: 0, mean: 0, se: 0, g: 0 };
  const mean = items.reduce((x, y) => x + y.r, 0) / n, groups = new Map();
  for (const it of items) groups.set(it.c, (groups.get(it.c) || 0) + (it.r - mean));
  const g = groups.size; if (g < 2) return { n, mean, se: Infinity, g };
  let ss = 0; for (const u of groups.values()) ss += u * u;
  return { n, mean, se: Math.sqrt((g / (g - 1)) * ss) / n, g };
}
export function meanSe(a) {
  const n = a.length; if (!n) return { n: 0, mean: 0, se: 0 };
  const mean = a.reduce((x, y) => x + y, 0) / n;
  const sd = n > 1 ? Math.sqrt(a.reduce((x, y) => x + (y - mean) ** 2, 0) / (n - 1)) : 0;
  return { n, mean, se: sd / Math.sqrt(n) };
}

// Fraction of money maximizing average log growth on the (lower-bound-shrunk) returns.
export function kellyFraction(rs, shift) {
  const adj = rs.map((r) => r - shift); let best = 0, bestG = 0;
  for (let f = 0.005; f <= 1; f += 0.005) {
    let g = 0; for (const r of adj) g += Math.log(Math.max(1e-9, 1 + f * r));
    g /= adj.length; if (g > bestG) { bestG = g; best = f; }
  }
  return best;
}

const cacheKey = (minutes, cat) => minutes + "|" + cat;
let memo = { arr: null, len: -1, map: new Map() };

export function recommend(samples, { minutes, cat = "ALL" }) {
  minutes = Math.round(minutes);
  if (!(minutes >= 1 && minutes <= 14)) return { ok: false, reason: "Time left must be between 1 and 14 minutes." };
  if (memo.arr !== samples || memo.len !== samples.length) memo = { arr: samples, len: samples.length, map: new Map() };
  const ck = cacheKey(minutes, cat); if (memo.map.has(ck)) return memo.map.get(ck);
  const out = compute(samples, minutes, cat); memo.map.set(ck, out); return out;
}

function compute(samples, minutes, cat) {
  const sorted = [...samples].sort((a, b) => a.close - b.close), split = Math.floor(sorted.length * 0.7);
  const counts = {}; for (const s of sorted) counts[s.cat] = (counts[s.cat] || 0) + 1;
  const scopes = cat !== "ALL" ? [cat] : ["ALL", ...Object.keys(counts).filter((c) => counts[c] >= 150)];
  if (sorted.length < 150) return { ok: false, learning: true, reason: "Still learning from Kalshi history (" + sorted.length + " past markets so far).", total: sorted.length };
  const combos = new Map();
  const slot = (scope, side, bi, ri, fi) => { const key = scope + "|" + side + "|" + bi + "|" + ri + "|" + fi; let e = combos.get(key); if (!e) { e = { scope, side, bi, ri, fi, train: [], test: [], all: [], hits: 0 }; combos.set(key, e); } return e; };
  sorted.forEach((s, idx) => {
    const isTest = idx >= split;
    const cx = ctxAt(s, minutes);
    for (const scope of scopes) {
      if (scope !== "ALL" && s.cat !== scope) continue;
      for (let fi = 0; fi < FILTERS.length; fi++) {
        if (fi > 0 && !cx) continue;
        for (const side of ["yes", "no"]) {
          if (s.p[minutes] === MISSING) continue;
          if (!passes(FILTERS[fi], side, cx, side === "yes" ? s.p[minutes] : 100 - s.p[minutes])) continue;
          for (let ri = 0; ri < RULES.length; ri++) {
        const o = simulate(s, minutes, side, RULES[ri]); if (!o) continue;
        const e = slot(scope, side, o.bi, ri, fi); const it = { r: o.r, c: s.ev || s.close }; (isTest ? e.test : e.train).push(it); e.all.push(it); if (o.hit) e.hits++;
          }
        }
      }
    }
  });
  const cands = [];
  for (const e of combos.values()) {
    if (e.train.length < MIN_TRAIN) continue;
    const t = meanSeCluster(e.train); if (t.g < MIN_CLUSTERS) continue; cands.push({ e, train: t, score: t.mean - Z_SEL * t.se });
  }
  if (!cands.length) return { ok: false, reason: "Not enough past markets with a tradable price " + minutes + " min before close yet.", total: sorted.length };
  cands.sort((x, y) => y.score - x.score);
  // Take the few best on the older markets, then the first that ALSO clearly worked on the newest markets.
  const gate = (c) => { const te = meanSeCluster(c.e.test), a = meanSeCluster(c.e.all); return c.score > 0 && te.n >= MIN_TEST && te.mean - Z_TEST * te.se > 0 && a.mean - Z_SIZE * a.se > 0; };
  const top = cands.slice(0, TOP_K), winner = top.find(gate), best = winner || cands[0];
  const { e } = best, a = meanSeCluster(e.all), te = meanSeCluster(e.test), lb = a.mean - Z_SIZE * a.se;
  const rule = RULES[e.ri], band = BANDS[e.bi], filter = FILTERS[e.fi];
  const profitable = e.all.filter((x) => x.r > 0).length / e.all.length;
  const proven = !!winner;
  // "leaning": positive on both old and newest markets but not statistically safe -> only a small trial size
  const leaning = !proven && a.mean > 0 && te.n >= MIN_TEST && te.mean > 0;
  const tier = proven ? "proven" : leaning ? "leaning" : "none";
  const kelly = proven ? kellyFraction(e.all.map((x) => x.r), Number.isFinite(lb) ? a.mean - lb : a.mean) : 0;
  const fraction = proven ? Math.min(KELLY_FRACTION * kelly, MAX_FRACTION) : leaning ? LEAN_FRACTION : 0;
  const why = proven ? null : leaning ? "Positive on old and new markets, but not strongly enough to be sure it is more than luck." : best.score <= 0 ? "No pattern beat the fees by a safe margin." : te.n < MIN_TEST ? "Too few recent markets to double-check the best pattern." : "The best-looking patterns lost money on the newest markets.";
  const stack = tier === "none" ? null : buildStack(sorted, split, minutes, { scope: e.scope, side: e.side, bi: e.bi, ri: e.ri, fi: e.fi }, fraction);
  return {
    ok: true, proven, tier, minutes, stack, scope: e.scope, side: e.side, band, filter, filterText: filterText(filter, e.side), rule: { id: rule.id, x: rule.x || null }, why,
    n: a.n, events: a.g, profitable, hitRate: rule.id === "tp" ? e.hits / e.all.length : null, avgReturn: a.mean, lowReturn: lb,
    test: { n: te.n, avgReturn: te.mean, se: te.se, events: te.g }, train: { n: best.train.n, avgReturn: best.train.mean },
    kelly, fraction, total: sorted.length, from: sorted[0].close, to: sorted[sorted.length - 1].close
  };
}

// ---- Stacking: add in several parts and cash out in stages, and chain wins across markets ----
const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function wilsonLow(p, n, z = 1.645) { if (!n) return 0; const d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return Math.max(0, (c - m) / d); }
const quantile = (arr, q) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1))))]; };

// The base strategy (side, price band, cash-out rule) is the first part. Extra parts are added one minute apart,
// each only if the price is still in the same band. Return is measured on the whole budget, so a plan that only
// fills one part is not flattered. Plans are chosen on the older markets and checked on the newer ones.
export function buildStack(sorted, split, minutes, st, fraction) {
  const rule = RULES[st.ri], maxT = Math.min(3, minutes), plans = [];
  for (let T = 1; T <= maxT; T++) for (const mode of (rule.id === "tp" ? ["rule", "half"] : ["rule"])) plans.push({ T, mode, train: [], test: [], all: [], filled: 0 });
  const part = (s, k, mode) => {
    const o = simulate(s, k, st.side, rule); if (!o || o.bi !== st.bi) return null;
    if (st.fi > 0 && !passes(FILTERS[st.fi], st.side, ctxAt(s, k), st.side === "yes" ? s.p[k] : 100 - s.p[k])) return null;
    if (mode === "half") { const h = simulate(s, k, st.side, RULES[0]); if (!h) return null; return (o.r + h.r) / 2; }
    return o.r;
  };
  let markets = 0;
  sorted.forEach((s, idx) => {
    if (st.scope !== "ALL" && s.cat !== st.scope) return;
    if (part(s, minutes, "rule") === null) return;
    markets++;
    for (const pl of plans) {
      let sum = 0, filled = 0;
      for (let j = 0; j < pl.T; j++) { const r = part(s, minutes - j, pl.mode); if (r !== null) { sum += r; filled++; } }
      const it = { r: sum / pl.T, c: s.ev || s.close }; pl.filled += filled / pl.T;
      (idx >= split ? pl.test : pl.train).push(it); pl.all.push(it);
    }
  });
  if (!markets) return null;
  const stat = (pl) => { const t = meanSeCluster(pl.train), te = meanSeCluster(pl.test), a = meanSeCluster(pl.all); return { pl, t, te, a, score: t.mean - Z_SEL * t.se }; };
  const all = plans.map(stat), base = all[0];
  const ok = (x) => Number.isFinite(x.score) && x.te.n >= MIN_TEST && x.te.mean > 0;
  const better = all.filter((x) => x !== base && ok(x) && x.score > base.score + 0.002 && x.te.mean >= base.te.mean - 0.002 && x.te.mean - Z_TEST * x.te.se > 0);
  better.sort((x, y) => y.score - x.score);
  const pick = better[0] || base, pl = pick.pl;
  // chance model: re-draw past results, with the edge shrunk to a cautious level
  const lb = pick.a.mean - Z_SIZE * pick.a.se, shift = Number.isFinite(lb) ? Math.max(0, pick.a.mean - lb) : Math.max(0, pick.a.mean);
  const rs = pl.all.map((x) => x.r - shift), pHat = pl.all.filter((x) => x.r > 0).length / pl.all.length, nEff = Math.max(2, pick.a.g || 2), pLow = wilsonLow(pHat, nEff);
  const rnd = mulberry32(12345), sessions = {};
  for (const K of [4, 8]) {
    const comp = [], flat = []; let anyLoss = 0, up = 0, down25 = 0;
    for (let i = 0; i < 3000; i++) {
      let b = 1, f = 1, loss = false;
      for (let k = 0; k < K; k++) { const r = rs[Math.floor(rnd() * rs.length)]; b *= Math.max(0, 1 + fraction * r); f += fraction * r; if (r < 0) loss = true; }
      comp.push(b); flat.push(f); if (loss) anyLoss++; if (b >= 1) up++; if (b <= 0.75) down25++;
    }
    sessions[K] = { anyLoss: anyLoss / 3000, up: up / 3000, down25: down25 / 3000, median: quantile(comp, .5), p10: quantile(comp, .1), p90: quantile(comp, .9), flatMedian: quantile(flat, .5), allWin: Math.pow(pHat, K) };
  }
  return {
    parts: pl.T, exit: pl.mode, stacked: pl !== base.pl, delta: pick.te.mean - base.te.mean, markets,
    avgReturn: pick.a.mean, lowReturn: lb, test: { n: pick.te.n, avgReturn: pick.te.mean }, single: { avgReturn: base.a.mean, testAvg: base.te.mean, testN: base.te.n },
    fillRate: pl.filled / pl.all.length,
    pWin: pHat, pWinLow: pLow, streak: [2, 3, 4].map((n) => ({ n, p: Math.pow(pHat, n), low: Math.pow(pLow, n) })), sessions
  };
}

// ---- Live matching ----
const erf = (x) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)), y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; };
const Phi = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
export function fairYes(spot, vol, hours, m, avg) {
  if ((m.stype === "greater" || m.stype === "greater_or_equal") && m.floor != null) return settleProb({ spot, target: m.floor, vol, leftSec: Math.max(hours * 3600, 0.5), avgSoFar: avg });
  const T = Math.max(hours, 0.01) / 8760, sd = vol * Math.sqrt(T);
  const above = (K) => Phi((Math.log(spot / K) - 0.5 * vol * vol * T) / sd);
  if ((m.stype === "greater" || m.stype === "greater_or_equal") && m.floor != null) return above(m.floor);
  if ((m.stype === "less" || m.stype === "less_or_equal") && m.cap != null) return 1 - above(m.cap);
  if (m.stype === "between" && m.floor != null && m.cap != null) return above(m.floor) - above(m.cap);
  return null;
}

export function matchLive(markets, rec, { stake, btc, now = Date.now() }) {
  if (!rec || !rec.ok || rec.tier === "none") return [];
  const T = rec.minutes, [lo, hi] = rec.band, out = [];
  for (const m of markets) {
    if (!m.close) continue;
    const left = (Date.parse(m.close) - now) / 60000; // minutes
    if (left < Math.max(0.5, T - 1) || left > T + 1) continue;
    if (rec.scope !== "ALL" && m.category !== rec.scope) continue;
    const ask = rec.side === "yes" ? m.yes : m.no, sp = ask - SLIP;
    if (!(sp >= lo && sp < hi) || m.vol24 < 20) continue;
    if (rec.filter && rec.filter.id !== "any") { // needs live Bitcoin vs this market's target
      const c = btc && btc.spot && m.floor > 0 ? ctxOf(btc.spot, m.floor, btc.vol30 || btc.vol, left) : null;
      if (!passes(rec.filter, rec.side, c, sp)) continue;
    }
    const unit = (ask + feeC(ask)) / 100, contracts = Math.floor(stake / unit);
    const target = rec.rule.id === "tp" && ask + rec.rule.x <= 99 ? ask + rec.rule.x : null;
    let model = null;
    if (btc && btc.spot && /^KXBTC/.test(m.ticker)) {
      const fy = fairYes(btc.spot, btc.vol, left / 60, m);
      if (fy !== null) { const fair = rec.side === "yes" ? fy : 1 - fy; model = { fair: Math.round(fair * 100), edge: Math.round(fair * 100 - ask) }; }
    }
    out.push({ ticker: m.ticker, title: m.title, event: m.event, category: m.category, side: rec.side, ask, left, contracts, cost: contracts * unit, target, vol24: m.vol24, model });
  }
  out.sort((a, b) => ((b.model && b.model.edge > 0) - (a.model && a.model.edge > 0)) || b.vol24 - a.vol24);
  return out.slice(0, 5);
}
