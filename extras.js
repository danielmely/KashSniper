// Extra history for the volume and hourly/daily-level bet types: per-minute trading volume for the 30 minutes before each market closes, and the
// previous hour's and day's high/low/close plus the current hour's and day's open (Coinbase, UTC hours and days). Kept in its own file per coin
// and attached to the stored samples, so the existing price history is never touched.
import fs from "fs";
import path from "path";
import { feeds, COINS } from "./history.js";

export const VL = 31, LVL = 9; // volume slots (slot k = the minute that ended k minutes before close) and level slots: 0 prevHourHigh 1 prevHourLow 2 hourOpen 3 prevDayHigh 4 prevDayLow 5 prevDayClose 6 dayOpen 7 prevWeekHigh 8 prevWeekLow
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const file = (c) => path.join(process.env.DATA_DIR || "./data", `extras_${c}.json`);
const cache = {}, jobs = {};

function loadMap(coin) {
  if (cache[coin]) return cache[coin];
  const map = new Map(); let at = 0;
  try { const j = JSON.parse(fs.readFileSync(file(coin), "utf8")); at = j.at || 0; for (const [cl, b64] of j.d) { const u = Buffer.from(b64, "base64"), f = new Float32Array(u.length / 4); for (let i = 0; i < f.length; i++) f[i] = u.readFloatLE(i * 4); map.set(cl, f); } } catch {}
  return (cache[coin] = { map, at });
}
export function attach(coin, samples) { // puts .v (volumes) and .lv (levels) on every sample we have data for; cheap to call again
  const { map } = loadMap(coin); if (!map.size) return 0; let n = 0;
  for (const s of samples) { if (s.v) { n++; continue; } const f = map.get(s.close); if (f && f.length === VL + LVL) { s.v = f.subarray(0, VL); s.lv = f.subarray(VL); n++; } }
  return n;
}
export const info = (coin) => { const c = loadMap(coin); return { count: c.map.size, at: c.at, job: jobs[coin] || null }; };

async function candles(product, gran, fromSec, toSec, per, onTick) { // Coinbase rows: [time, low, high, open, close, volume]
  const out = [], span = gran * per;
  for (let a = Math.floor(fromSec / gran) * gran; a < toSec; a += span) {
    const u = `https://api.exchange.coinbase.com/products/${product}/candles?granularity=${gran}&start=${new Date(a * 1000).toISOString()}&end=${new Date(Math.min(a + span, toSec) * 1000).toISOString()}`;
    for (let tries = 0; tries < 2; tries++) { try { for (const r of await feeds.getJson(u)) if (Array.isArray(r)) out.push(r); break; } catch (e) { if (tries) throw e; await sleep(1500); } }
    onTick && onTick(); await sleep(150);
  }
  return out;
}
export const levelsFor = (closeSec, hour, day) => { // what was already known when the market opened (15 minutes before close)
  const ref = closeSec - 900, hS = Math.floor(ref / 3600) * 3600, dS = Math.floor(ref / 86400) * 86400, pH = hour.get(hS - 3600), cH = hour.get(hS), pD = day.get(dS - 86400), cD = day.get(dS);
  let wh = -Infinity, wl = Infinity, nw = 0; for (let i = 1; i <= 7; i++) { const x = day.get(dS - i * 86400); if (x) { wh = Math.max(wh, x[2]); wl = Math.min(wl, x[1]); nw++; } }
  const f = new Float32Array(LVL); // 0 means unknown
  if (pH) { f[0] = pH[2]; f[1] = pH[1]; } if (cH) f[2] = cH[3]; if (pD) { f[3] = pD[2]; f[4] = pD[1]; f[5] = pD[4]; } if (cD) f[6] = cD[3]; if (nw >= 5) { f[7] = wh; f[8] = wl; }
  return f;
};
export async function build(coin, samples) {
  if (jobs[coin] && jobs[coin].status === "running") return jobs[coin];
  const job = (jobs[coin] = { status: "running", p: 0, started: Date.now(), err: null }); const product = (COINS[coin] || {}).product;
  if (/^(Metal|Commodities)\./.test(product || "")) { job.status = "error"; job.err = "Volume data is not available for metals, oil, gas and copper."; return; }
  (async () => {
    if (!product || samples.length < 100) throw new Error("No stored market history for " + coin + " yet. Download history first.");
    const closes = samples.map((s) => s.close), lo = Math.min(...closes), hi = Math.max(...closes);
    const mMin = Math.ceil(((hi - lo) / 60 + 40) / 290), mH = Math.ceil((hi - lo + 4 * 3600) / (3600 * 290)) + 1, mD = Math.ceil((hi - lo + 10 * 86400) / (86400 * 290)) + 1, total = mMin + mH + mD; let done = 0; const tick = () => { job.p = ++done / (total + 1); };
    const vol = new Map(); for (const r of await candles(product, 60, lo - (VL + 2) * 60, hi + 60, 290, tick)) vol.set(Number(r[0]), Number(r[5]) || 0);
    const hour = new Map(); for (const r of await candles(product, 3600, lo - 3 * 3600, hi, 290, tick)) hour.set(Number(r[0]), r.map(Number));
    const day = new Map(); for (const r of await candles(product, 86400, lo - 10 * 86400, hi, 290, tick)) day.set(Number(r[0]), r.map(Number));
    const d = []; for (const s of samples) {
      const f = new Float32Array(VL + LVL); let n = 0; for (let k = 0; k < VL; k++) { const v = vol.get(s.close - k * 60 - 60); if (v > 0) { f[k] = v; n++; } }
      f.set(levelsFor(s.close, hour, day), VL); if (n >= 20) d.push([s.close, Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString("base64")]);
    }
    fs.mkdirSync(path.dirname(file(coin)), { recursive: true }); fs.writeFileSync(file(coin), JSON.stringify({ v: 1, at: Date.now(), d })); delete cache[coin]; attach(coin, samples);
    job.status = "done"; job.p = 1; job.count = d.length; job.finished = Date.now();
  })().catch((e) => { job.status = "error"; job.err = String(e && e.message || e).slice(0, 200); });
  return job;
}

// Live data for the paper and live bots: the latest minute volumes plus hourly and daily candles, refreshed in the background about every 45 seconds.
const live = {};
export function liveGet(coin) {
  const L = live[coin] || (live[coin] = { at: 0, busy: false, data: null }), product = (COINS[coin] || {}).product; if (!product || /^(Metal|Commodities)\./.test(product)) return null;
  if (Date.now() - L.at > 45000 && !L.busy) {
    L.busy = true; const now = Math.floor(Date.now() / 1000);
    Promise.all([candles(product, 60, now - 40 * 60, now + 60, 290), candles(product, 3600, now - 4 * 3600, now + 3600, 290), candles(product, 86400, now - 10 * 86400, now + 86400, 290)]).then(([m, h, d]) => {
      const vol = new Map(), hour = new Map(), day = new Map(); for (const r of m) vol.set(Number(r[0]), Number(r[5]) || 0); for (const r of h) hour.set(Number(r[0]), r.map(Number)); for (const r of d) day.set(Number(r[0]), r.map(Number)); L.data = { vol, hour, day };
    }).catch(() => {}).finally(() => { L.at = Date.now(); L.busy = false; });
  }
  return L.data;
}
export function liveArrays(coin, closeSec) { // the same shape as a stored sample's .v and .lv, for the market closing at closeSec
  const d = liveGet(coin); if (!d) return null; const v = new Float32Array(VL); let n = 0; for (let k = 0; k < VL; k++) { const x = d.vol.get(closeSec - k * 60 - 60); if (x > 0) { v[k] = x; n++; } }
  return n >= 15 ? { v, lv: levelsFor(closeSec, d.hour, d.day) } : null;
}

export const runningJobs = () => Object.entries(jobs).filter(([, j]) => j && j.status === "running").map(([c, j]) => ({ coin: c, p: j.p || 0 }));
