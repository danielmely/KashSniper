// Chart screener (admin): scans 5m, 10m and 15m candles every minute for signal candles (doji, hammer, inverted hammer, shooting star,
// hanging man, engulfing, morning/evening star, piercing line / dark cloud). A setup is announced once, right after its candle closes.
// Confidence comes from how often the same pattern on the same time frame was followed by a candle that closed in the signalled direction.
import fs from "fs";
import path from "path";
const FILE = () => path.join(process.env.DATA_DIR || "./data", "screener.json");
export const TFS = [5, 10, 15];
const PRIOR = 20; // how strongly a coin's own record is pulled toward the all-coin record
let db = null, products = {}, notify = () => {}, busy = false;
const load = () => { if (db) return db; try { db = JSON.parse(fs.readFileSync(FILE(), "utf8")) || {}; } catch { db = {}; } db.signals ||= []; db.seen ||= {}; db.set ||= { tg: true, min: "any" }; return db; };
const save = () => { try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(db)); } catch {} };
export const settings = () => ({ ...load().set });
export function setSettings(b) { const s = load().set; if (typeof b.tg === "boolean") s.tg = b.tg; if (["any", "med", "high"].includes(b.min)) s.min = b.min; save(); return { ...s }; }
const watch = {}, stat = { at: 0, scanned: 0, errors: 0, last: "" };

// candle = { t (start, sec), o, h, l, c }
export function detect(c, i) {
  const out = [], x = c[i]; if (!x || i < 3) return out;
  const R = x.h - x.l; if (!(R > 0)) return out;
  const body = Math.abs(x.c - x.o), top = Math.max(x.o, x.c), bot = Math.min(x.o, x.c), uw = x.h - top, lw = bot - x.l;
  let atr = 0, n = 0; for (let k = Math.max(0, i - 14); k < i; k++) { atr += c[k].h - c[k].l; n++; } atr = n ? atr / n : R; if (!(atr > 0)) return out;
  const tr = (c[i - 1].c - c[i - 3].o) / atr, down = tr <= -0.5, up = tr >= 0.5;
  const p = c[i - 1], pb = Math.abs(p.c - p.o), pTop = Math.max(p.o, p.c), pBot = Math.min(p.o, p.c), green = x.c > x.o, red = x.c < x.o, pg = p.c > p.o, pr = p.c < p.o;
  const add = (pat, dir) => out.push({ pat, dir });
  if (body <= 0.1 * R) {
    if (lw >= 0.6 * R && uw <= 0.1 * R) { if (!up) add("Dragonfly doji", "up"); }
    else if (uw >= 0.6 * R && lw <= 0.1 * R) { if (!down) add("Gravestone doji", "down"); }
    else if (down) add("Doji", "up"); else if (up) add("Doji", "down");
  } else {
    if (body >= 0.1 * R && lw >= 2 * body && uw <= Math.max(0.1 * R, 0.5 * body)) { if (down) add("Hammer", "up"); else if (up) add("Hanging man", "down"); }
    if (body >= 0.1 * R && uw >= 2 * body && lw <= Math.max(0.1 * R, 0.5 * body)) { if (down) add("Inverted hammer", "up"); else if (up) add("Shooting star", "down"); }
    if (green && pr && pb > 0 && x.c >= pTop && x.o <= pBot && body >= pb && down) add("Bullish engulfing", "up");
    if (red && pg && pb > 0 && x.c <= pBot && x.o >= pTop && body >= pb && up) add("Bearish engulfing", "down");
    if (green && pr && pb >= 0.5 * atr * 0.5 && x.o < p.c && x.c > (p.o + p.c) / 2 && x.c < p.o && down) add("Piercing line", "up");
    if (red && pg && pb >= 0.5 * atr * 0.5 && x.o > p.c && x.c < (p.o + p.c) / 2 && x.c > p.o && up) add("Dark cloud cover", "down");
  }
  const a = c[i - 2], ab = Math.abs(a.c - a.o);
  if (ab >= 0.5 * atr && pb <= 0.4 * ab && Math.max(p.o, p.c) < Math.max(a.o, a.c)) { if (a.c < a.o && green && x.c > (a.o + a.c) / 2 && down) add("Morning star", "up"); }
  if (ab >= 0.5 * atr && pb <= 0.4 * ab && Math.min(p.o, p.c) > Math.min(a.o, a.c)) { if (a.c > a.o && red && x.c < (a.o + a.c) / 2 && up) add("Evening star", "down"); }
  return out;
}
const agg = (c5) => { const out = []; for (let i = 0; i + 1 < c5.length; i++) { const a = c5[i], b = c5[i + 1]; if (a.t % 600 === 0 && b.t === a.t + 300) out.push({ t: a.t, o: a.o, h: Math.max(a.h, b.h), l: Math.min(a.l, b.l), c: b.c }); } return out; };
async function candles(product, gran) {
  const r = await fetch(`https://api.exchange.coinbase.com/products/${product}/candles?granularity=${gran}`, { signal: AbortSignal.timeout(8000), headers: { "user-agent": "kashcow" } });
  if (!r.ok) throw new Error("HTTP " + r.status); const j = await r.json(); if (!Array.isArray(j)) throw new Error("bad data");
  return j.filter((a) => a[4] > 0).map((a) => ({ t: a[0], l: a[1], h: a[2], o: a[3], c: a[4] })).sort((a, b) => a.t - b.t);
}
const closed = (arr, tf, now) => arr.filter((x) => x.t + tf * 60 <= now);
const rateOf = (s) => (s.k ? (s.w + 0.5 * PRIOR) / (s.n + PRIOR) : 0.5);
function history(all) { // how often each pattern was followed by a candle closing in its direction, per coin and across all coins
  const G = {}, C = {};
  for (const [coin, byTf] of Object.entries(all)) for (const tf of TFS) {
    const c = byTf[tf] || [];
    for (let i = 3; i < c.length - 1; i++) for (const d of detect(c, i)) {
      const win = d.dir === "up" ? c[i + 1].c > c[i].c : c[i + 1].c < c[i].c, k = tf + "|" + d.pat + "|" + d.dir;
      for (const [M, key] of [[G, k], [C, coin + "|" + k]]) { const s = M[key] || (M[key] = { n: 0, w: 0 }); s.n++; if (win) s.w++; }
    }
  }
  return { G, C };
}
function conf(H, coin, tf, pat, dir) {
  const k = tf + "|" + pat + "|" + dir, g = H.G[k] || { n: 0, w: 0 }, c = H.C[coin + "|" + k] || { n: 0, w: 0 };
  const pg = (g.w + 5) / (g.n + 10), p = (c.w + PRIOR * pg) / (c.n + PRIOR);
  const level = g.n < 30 ? "Low" : p >= 0.58 ? "High" : p >= 0.54 ? "Medium" : "Low";
  return { pct: Math.round(p * 1000) / 10, n: g.n, coinN: c.n, level };
}
const RANK = { Low: 0, Medium: 1, High: 2 };
export function start(map, onSignal) { products = map; notify = onSignal; setTimeout(() => { scan().catch(() => {}); setInterval(() => scan().catch(() => {}), 60000); }, 25000); }
export async function scan() {
  if (busy) return; busy = true; const d = load(), now = Math.floor(Date.now() / 1000), all = {}; let err = 0;
  try {
    for (const [coin, product] of Object.entries(products)) {
      try { const c5 = await candles(product, 300), c15 = await candles(product, 900); all[coin] = { 5: closed(c5, 5, now), 10: closed(agg(c5), 10, now), 15: closed(c15, 15, now) }; } catch { err++; }
      await new Promise((r) => setTimeout(r, 150));
    }
    const H = history(all), fresh = [];
    for (const [coin, byTf] of Object.entries(all)) {
      watch[coin] = {};
      for (const tf of TFS) {
        const c = byTf[tf]; if (!c || c.length < 8) continue; const i = c.length - 1, closeT = c[i].t + tf * 60, ds = detect(c, i).map((x) => ({ ...x, ...conf(H, coin, tf, x.pat, x.dir) }));
        watch[coin][tf] = { closeT, price: c[i].c, found: ds };
        if (now - closeT > 150) continue; // only just-closed candles count, never old ones after a restart
        for (const x of ds) { const key = `${coin}|${tf}|${x.pat}|${closeT}`; if (d.seen[key]) continue; d.seen[key] = closeT; fresh.push({ t: Date.now(), coin, tf, pat: x.pat, dir: x.dir, price: c[i].c, ...x }); }
      }
    }
    for (const s of fresh) { // a setup on another time frame pointing the same way on the same coin raises the rating one step
      const al = fresh.filter((o) => o !== s && o.coin === s.coin && o.dir === s.dir && o.tf !== s.tf).map((o) => o.tf + "m");
      s.agree = [...new Set(al)]; if (s.agree.length && s.n >= 30 && s.level !== "High") s.level = s.level === "Low" ? "Medium" : "High";
    }
    for (const k of Object.keys(d.seen)) if (now - d.seen[k] > 7200) delete d.seen[k];
    if (fresh.length) { d.signals.unshift(...fresh); d.signals.length = Math.min(d.signals.length, 300); }
    save(); Object.assign(stat, { at: Date.now(), scanned: Object.keys(all).length, errors: err });
    for (const s of fresh) { const set = d.set; if (set.tg && RANK[s.level] >= (set.min === "high" ? 2 : set.min === "med" ? 1 : 0)) { try { notify(s); } catch {} } }
  } finally { busy = false; }
}
export const view = () => { const d = load(); return { signals: d.signals.slice(0, 100), watch, settings: { ...d.set }, at: stat.at, scanned: stat.scanned, errors: stat.errors, coins: Object.keys(products) }; };
export const message = (s) => `🕯️ ${s.coin} · ${s.tf}m ${s.pat}\nBet: ${s.dir === "up" ? "UP (Yes)" : "DOWN (No)"}\nConfidence: ${s.level} · ${s.pct}% hit rate in the past (${s.n} setups)${s.agree && s.agree.length ? "\nAlso pointing " + s.dir + " on " + s.agree.join(", ") : ""}`;
