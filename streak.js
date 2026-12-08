// "15-minute streak" bets: after N Kalshi 15-minute windows in a row that all ended up (or all down), bet that the run continues or that it reverses.
// A window's result is the settled result of that coin's 15-minute market (YES = up). Results come from the saved history, plus a live cache the server keeps fresh.
import { samplesFor, COINS, feeds } from "./history.js";
export const WIN = 900, KIND = "wstreak";
const live = {}, hcache = {}; // live: coin -> Map(closeSec -> won) · hcache: coin -> { a, n, m }
export function noteResult(coin, close, won) { const m = live[coin] || (live[coin] = new Map()); m.set(close, !!won); if (m.size > 600) for (const k of [...m.keys()].sort((a, b) => a - b).slice(0, 100)) m.delete(k); }
const histIdx = (coin) => { const a = samplesFor(coin) || [], c = hcache[coin]; if (c && c.a === a && c.n === a.length) return c.m; const m = new Map(); for (const s of a) m.set(s.close, s.won); hcache[coin] = { a, n: a.length, m }; return m; };
export const resultOf = (coin, close) => { const l = live[coin]; if (l && l.has(close)) return l.get(close); return histIdx(coin).get(close); }; // true = up, false = down, undefined = unknown
export const indexOf = (samples) => { const m = new Map(); for (const s of samples) m.set(s.close, s.won); return m; };
// direction of the N windows before the one closing at `close` (seconds): "up" or "down" when all N agree, otherwise null (also null when one is unknown)
export function windowDir(get, close, n) { let up = 0; for (let i = 1; i <= n; i++) { const w = get(close - WIN * i); if (w === undefined) return null; if (w) up++; } return up === n ? "up" : up === 0 ? "down" : null; }
export const streakDir = (d, mode) => (!d ? null : mode === 1 ? (d === "up" ? "down" : "up") : d);
// the run that ends with the latest settled window before `nextClose`
export function streakNow(get, nextClose, max = 15) { const f = get(nextClose - WIN); if (f === undefined) return { len: 0, dir: null }; let len = 1; while (len < max) { if (get(nextClose - WIN * (len + 1)) !== f) break; len++; } return { len, dir: f ? "up" : "down" }; }
// live refresh: the newest settled windows of every coin, straight from Kalshi
let busy = false;
export async function refreshLive(coins = Object.keys(COINS)) {
  if (busy) return; busy = true;
  try { for (const c of coins) { try { const j = await feeds.getJson("https://external-api.kalshi.com/trade-api/v2/markets?series_ticker=" + COINS[c].series + "&status=settled&limit=20"); for (const m of (j && j.markets) || []) if (m.result === "yes" || m.result === "no") { const t = Date.parse(m.close_time) / 1000; if (t > 0) noteResult(c, t, m.result === "yes"); } } catch {} } } finally { busy = false; }
}
export const nextClose = (nowSec = Date.now() / 1000) => Math.floor(nowSec / WIN) * WIN + WIN;
// how often the next window kept the run going, over everything saved (for the alert text)
export function contStats(coin, dir, len) { let n = 0, c = 0; const get = (t) => resultOf(coin, t), up = dir === "up"; for (const t of histIdx(coin).keys()) { if (windowDir(get, t, len) !== dir) continue; n++; if (get(t) === up) c++; } return { n, cont: n ? c / n : null }; }
// for every run length 2..8: how often the next window went the same way as the run (up runs and down runs), over everything saved. One pass, cached briefly.
const rsCache = {};
export function runStats(coin) {
  const c = rsCache[coin]; if (c && Date.now() - c.t < 300000) return c.v;
  const m = histIdx(coin), ks = [...m.keys()].sort((a, b) => a - b), out = []; for (let l = 2; l <= 8; l++) out.push({ len: l, up: { n: 0, c: 0 }, down: { n: 0, c: 0 } });
  let run = 0, dir = null, prev = null;
  for (const t of ks) {
    const w = m.get(t); if (prev !== null && t - prev !== WIN) { run = 0; dir = null; } // a gap in the history breaks the run
    if (run >= 2) for (let l = 2; l <= Math.min(8, run); l++) { const o = out[l - 2][dir]; o.n++; if (w === (dir === "up")) o.c++; }
    const d = w ? "up" : "down"; if (d === dir) run++; else { dir = d; run = 1; } prev = t;
  }
  const v = out.map((o) => ({ len: o.len, up: { n: o.up.n, cont: o.up.n ? o.up.c / o.up.n : null }, down: { n: o.down.n, cont: o.down.n ? o.down.c / o.down.n : null } })); rsCache[coin] = { t: Date.now(), v }; return v;
}
export const lastWindows = (coin, n = 24, nc = nextClose()) => { const a = []; for (let i = n; i >= 1; i--) { const w = resultOf(coin, nc - WIN * i); a.push(w === undefined ? null : w); } return a; };
