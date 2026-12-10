// Sports mode (admin only): live Kalshi sports game markets plus a year of settled results, for finding pricing edges.
import fs from "fs";
import path from "path";
import { feeC, SLIP } from "./strategy.js";
const BASE = "https://external-api.kalshi.com/trade-api/v2";
const HEADERS = { "User-Agent": "KashSniper/1.0", Accept: "application/json" };
const FILE = path.join(process.env.DATA_DIR || "./data", "sports.json");
export const LEAGUES = [
  ["KXNFLGAME", "NFL", "Football"], ["KXNCAAFGAME", "College Football", "Football"], ["KXNCAAFCSGAME", "FCS Football", "Football"], ["KXCFLGAME", "CFL", "Football"], ["KXUFLGAME", "UFL", "Football"],
  ["KXNBAGAME", "NBA", "Basketball"], ["KXNCAAMBGAME", "College Basketball (M)", "Basketball"], ["KXNCAAWBGAME", "College Basketball (W)", "Basketball"], ["KXWNBAGAME", "WNBA", "Basketball"], ["KXEUROLEAGUEGAME", "Euroleague", "Basketball"],
  ["KXNHLGAME", "NHL", "Hockey"], ["KXNCAAHGAME", "College Hockey", "Hockey"], ["KXAHLGAME", "AHL", "Hockey"], ["KXKHLGAME", "KHL", "Hockey"],
  ["KXMLBGAME", "MLB", "Baseball"], ["KXNPBGAME", "NPB", "Baseball"], ["KXKBOGAME", "KBO", "Baseball"],
  ["KXEPLGAME", "Premier League", "Soccer"], ["KXLALIGAGAME", "La Liga", "Soccer"], ["KXSERIEAGAME", "Serie A", "Soccer"], ["KXBUNDESLIGAGAME", "Bundesliga", "Soccer"], ["KXLIGUE1GAME", "Ligue 1", "Soccer"], ["KXMLSGAME", "MLS", "Soccer"], ["KXUCLGAME", "Champions League", "Soccer"], ["KXUELGAME", "Europa League", "Soccer"], ["KXLIGAMXGAME", "Liga MX", "Soccer"], ["KXEFLCHAMPIONSHIPGAME", "EFL Championship", "Soccer"], ["KXWCGAME", "World Cup", "Soccer"],
  ["KXUFCFIGHT", "UFC", "MMA"], ["KXBOXINGFIGHT", "Boxing", "Boxing"], ["KXATPMATCH", "ATP Tennis", "Tennis"], ["KXWTAMATCH", "WTA Tennis", "Tennis"], ["KXIPLGAME", "IPL Cricket", "Cricket"],
];
const L = Object.fromEntries(LEAGUES.map(([s, n, sp]) => [s, { name: n, sport: sp }]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20000) });
    if (r.status === 429) { await sleep(1500 * (i + 1)); continue; }
    if (!r.ok) throw new Error(url.split("?")[0].slice(-40) + " " + r.status);
    return r.json();
  }
  throw new Error("rate limited");
}
const c100 = (d) => (d == null || d === "" ? null : Math.round(Number(d) * 100));

// ---- live games ----
let liveCache = { t: 0, j: null };
export async function live() {
  if (liveCache.j && Date.now() - liveCache.t < 20000) return liveCache.j;
  const events = new Map(); let next = 0, fails = 0;
  const work = async () => { while (next < LEAGUES.length) { const [series] = LEAGUES[next++]; try { const j = await getJson(`${BASE}/markets?series_ticker=${series}&status=open&limit=500`); for (const m of j.markets || []) { let e = events.get(m.event_ticker); if (!e) events.set(m.event_ticker, e = { ev: m.event_ticker, series, league: L[series].name, sport: L[series].sport, t: m.expected_expiration_time || m.close_time, close: m.close_time, markets: [] }); e.markets.push({ team: m.yes_sub_title || m.title, yesBid: c100(m.yes_bid_dollars), yesAsk: c100(m.yes_ask_dollars), last: c100(m.last_price_dollars), vol: Number(m.volume_fp || 0) }); } } catch { fails++; } } };
  await Promise.all([work(), work(), work(), work(), work(), work()]);
  const games = [...events.values()].map((g) => ({ ...g, vol: g.markets.reduce((s, m) => s + m.vol, 0) })).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  liveCache = { t: Date.now(), j: { now: Date.now(), games, fails } };
  return liveCache.j;
}

// ---- a year of settled results ----
let rows = []; // { s: series, e: event, w: team, c: close (sec), r: 1 won / 0 lost, p: price (cents) a day before, v: volume }
export const state = { status: "idle", sub: 0, done: 0, total: LEAGUES.length, phase: "", started: 0, finished: 0, error: null, count: 0 };
// Each sport (Football, Basketball, ...) can be downloaded on its own; `by` remembers when each last finished and how long it took.
let by = {};
export const SPORTS = [...new Set(LEAGUES.map((x) => x[2]))];
export const sportOf = (series) => (L[series] || {}).sport || null;
export const sportInfo = (sp) => { const rs = rows.filter((r) => sportOf(r.s) === sp); let newest = 0; for (const r of rs) if (r.c > newest) newest = r.c; return { count: rs.length, newest: newest ? newest * 1000 : null, finished: (by[sp] || {}).at || 0, took: (by[sp] || {}).took || null, leagues: LEAGUES.filter((x) => x[2] === sp).length }; };
export function load() { try { const j = JSON.parse(fs.readFileSync(FILE, "utf8")); if (Array.isArray(j.rows)) { rows = j.rows; state.count = rows.length; state.finished = j.at || 0; by = j.by || {}; if (rows.length) state.status = "done"; } } catch {} return rows.length; }
function save() { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify({ v: 1, at: state.finished || Date.now(), rows, by })); } catch {} }
// One row per game: the first-listed outcome, with its price an hour before the game started (a price someone could really have traded at).
const toCand = (series, m, live) => {
  const r = m.result === "yes" ? 1 : m.result === "no" ? 0 : null; if (r === null) return null;
  const c = Math.floor(Date.parse(m.close_time) / 1000), st = Math.floor(Date.parse(m.occurrence_datetime || m.expected_expiration_time || m.close_time) / 1000) - (m.occurrence_datetime ? 0 : 3 * 3600);
  if (!Number.isFinite(c) || !Number.isFinite(st)) return null;
  return { s: series, e: m.event_ticker, tk: m.ticker, w: String(m.yes_sub_title || m.title || "").slice(0, 40), c, st, r, v: Math.round(Number(m.volume_fp || 0)), live };
};
async function pregame(x) {
  const t = x.st - 3600, mk = (live) => { const u = new URL(BASE + (live ? "/series/" + x.s + "/markets/" : "/historical/markets/") + encodeURIComponent(x.tk) + "/candlesticks"); u.searchParams.set("start_ts", String(t - 6 * 3600)); u.searchParams.set("end_ts", String(t)); u.searchParams.set("period_interval", "60"); return u.toString(); };
  let j; try { j = await getJson(mk(x.live)); } catch { try { j = await getJson(mk(!x.live)); } catch { return null; } }
  let best = null; for (const k of j.candlesticks || []) { const e = Number(k.end_period_ts); if (e > t) continue; const bid = c100(k.yes_bid && k.yes_bid.close_dollars), ask = c100(k.yes_ask && k.yes_ask.close_dollars), pr = c100(k.price && k.price.close_dollars); const p = bid != null && ask != null && bid > 0 && ask > 0 && ask >= bid && ask - bid <= 20 ? Math.round((bid + ask) / 2) : pr; if (p != null && p >= 1 && p <= 99 && (!best || e >= best.e)) best = { e, p }; }
  return best ? best.p : null;
}
let epochS = 0, pausedS = false;
export const isPaused = () => pausedS;
export function cancel() { epochS++; pausedS = true; }
export function pause() { pausedS = true; }
export function resume() { pausedS = false; }
export async function run(days = 365, maxPerLeague = 2500, force = false, only = null) {
  if (state.status === "running" || (pausedS && !force)) return false;
  const ep = epochS; if (force) pausedS = false;
  const todo = LEAGUES.filter((x) => !only || x[2] === only), t0 = Date.now(), tSport = {};
  Object.assign(state, { status: "running", done: 0, total: todo.length, cur: only, phase: "Starting", started: t0, error: null });
  const from = Math.floor(Date.now() / 1000 - days * 86400), have = new Map(rows.map((x) => [x.e, x]));
  try {
    for (const [series, name, sp] of todo) {
      state.cur = sp; if (!tSport[sp]) tSport[sp] = Date.now();
      if (ep !== epochS) { state.status = "idle"; state.phase = ""; state.cur = null; rows = [...have.values()].filter((x) => x.c >= from).sort((a, b) => a.c - b.c); state.count = rows.length; save(); return true; } // stopped by the admin: keep what was read
      state.phase = "Listing " + name + " games";
      const cands = new Map();
      for (const [ep, q, live] of [["/markets", { status: "settled", min_close_ts: String(from) }, true], ["/historical/markets", {}, false]]) {
        let cursor = "", pages = 0;
        do {
          const u = new URL(BASE + ep); u.searchParams.set("series_ticker", series); u.searchParams.set("limit", "1000"); for (const k in q) u.searchParams.set(k, q[k]); if (cursor) u.searchParams.set("cursor", cursor);
          let j; try { j = await getJson(u.toString()); } catch (e) { state.error = name + ": " + String(e.message).slice(0, 80); break; }
          for (const m of j.markets || []) { const x = toCand(series, m, live); if (x && x.c >= from && !have.has(x.e) && (!cands.has(x.e) || x.tk < cands.get(x.e).tk)) cands.set(x.e, x); }
          cursor = j.cursor || ""; pages++; await sleep(150);
        } while (cursor && pages < 60);
      }
      let list = [...cands.values()].sort((a, b) => a.c - b.c);
      if (list.length > maxPerLeague) { const k = list.length / maxPerLeague; list = Array.from({ length: maxPerLeague }, (_, i) => list[Math.floor(i * k)]); }
      state.phase = "Reading " + name + " prices (" + list.length + " games)"; state.sub = 0;
      let i = 0; const worker = async () => { while (i < list.length && ep === epochS) { const x = list[i++]; state.sub = i / list.length; const p = await pregame(x); if (p != null) have.set(x.e, { s: x.s, e: x.e, w: x.w, c: x.c, r: x.r, p, v: x.v }); await sleep(60); } };
      await Promise.all([worker(), worker(), worker(), worker()]);
      state.done++; state.sub = 0; rows = [...have.values()]; state.count = rows.length; { const nx = todo[state.done]; if (!nx || nx[2] !== sp) by[sp] = { at: Date.now(), took: Math.round((Date.now() - tSport[sp]) / 1000) }; } if (state.done % 4 === 0) save();
    }
    rows = [...have.values()].filter((x) => x.c >= from).sort((a, b) => a.c - b.c); state.count = rows.length; state.status = "done"; state.finished = Date.now(); state.phase = ""; state.cur = null; save();
  } catch (e) { state.cur = null; state.status = "error"; state.error = String(e.message || e).slice(0, 160); }
  return true;
}
// How often the pre-game price was right, by price band: the first thing to look at when hunting for an edge.
const BANDS = [[1, 19], [20, 39], [40, 59], [60, 79], [80, 99]];
export function summary() {
  const bands = BANDS.map(([lo, hi]) => { const r = rows.filter((x) => x.p >= lo && x.p <= hi); const n = r.length, w = r.reduce((s, x) => s + x.r, 0); return { lo, hi, n, win: n ? w / n : null, price: n ? r.reduce((s, x) => s + x.p, 0) / n / 100 : null }; });
  const by = {}; for (const x of rows) { const k = L[x.s] ? L[x.s].name : x.s; (by[k] || (by[k] = { league: k, sport: L[x.s] ? L[x.s].sport : "", n: 0, fav: 0, favWin: 0 })).n++; if (x.p >= 55) { by[k].fav++; by[k].favWin += x.r; } }
  const oldest = rows.length ? rows[0].c * 1000 : null;
  return { state, count: rows.length, oldest, bands, leagues: Object.values(by).sort((a, b) => b.n - a.n) };
}

// ---- Backtesting: buy the favorite or the underdog before the game, in a price range, hold to the end. Same fee and slippage as every other test. ----
const bet = (x, side) => { const yesFav = x.p >= 50, yes = side === "fav" ? yesFav : !yesFav, sp = yes ? x.p : 100 - x.p, won = yes ? x.r === 1 : x.r === 0; return { sp, won }; };
function evalRows(list, side, lo, hi, amount) {
  let n = 0, w = 0, pnl = 0, cost = 0, px = 0; const half = list.length ? list[Math.floor(list.length / 2)].c : 0; let older = 0, recent = 0;
  for (const x of list) {
    const { sp, won } = bet(x, side); if (sp < lo || sp > hi) continue; const c = sp + SLIP; if (c >= 99) continue;
    const k = c + feeC(c), q = Math.max(1, Math.floor((amount * 100) / k)), d = (q * ((won ? 100 : 0) - k)) / 100;
    n++; if (won) w++; pnl += d; cost += (q * k) / 100; px += sp; if (x.c < half) older += d; else recent += d;
  }
  return { bets: n, win: n ? w / n : null, price: n ? px / n / 100 : null, pnl, roi: cost ? pnl / cost : null, older, recent, holds: older > 0 && recent > 0 };
}
const pick = (o) => { const days = Math.min(365, Math.max(7, Number(o.days) || 365)), from = Date.now() / 1000 - days * 86400, set = o.league && o.league !== "ALL" ? (x) => (L[x.s] ? L[x.s].name : x.s) === o.league : o.sport && o.sport !== "ALL" ? (x) => L[x.s] && L[x.s].sport === o.sport : () => true; return rows.filter((x) => x.c >= from && set(x)); };
export function backtest(o = {}) {
  const side = o.side === "dog" ? "dog" : "fav", lo = Math.max(1, Number(o.lo) || 1), hi = Math.min(98, Number(o.hi) || 98), amount = Math.min(1e6, Math.max(1, Number(o.amount) || 5));
  const list = pick(o), r = evalRows(list, side, lo, hi, amount), by = {};
  for (const lg of [...new Set(list.map((x) => (L[x.s] ? L[x.s].name : x.s)))]) { const e = evalRows(list.filter((x) => (L[x.s] ? L[x.s].name : x.s) === lg), side, lo, hi, amount); if (e.bets >= 10) by[lg] = e; }
  return { ...r, games: list.length, side, lo, hi, amount, byLeague: Object.entries(by).map(([league, e]) => ({ league, ...e })).sort((a, b) => b.pnl - a.pnl) };
}
export function sweep(o = {}) {
  const amount = 5, days = Math.min(365, Math.max(7, Number(o.days) || 365)), list = pick({ days }), out = [];
  const bands = [[1, 29], [30, 49], [50, 64], [65, 79], [80, 94], [50, 94], [1, 49]], names = [...new Set(list.map((x) => (L[x.s] ? L[x.s].name : x.s)))];
  for (const lg of ["ALL", ...names]) { const sub = lg === "ALL" ? list : list.filter((x) => (L[x.s] ? L[x.s].name : x.s) === lg); for (const side of ["fav", "dog"]) for (const [lo, hi] of bands) { const e = evalRows(sub, side, lo, hi, amount); if (e.bets >= 30) out.push({ league: lg, side, lo, hi, ...e }); } }
  out.sort((a, b) => (b.holds - a.holds) || (b.pnl - a.pnl)); return { tested: out.length, profitable: out.filter((x) => x.pnl > 0).length, holds: out.filter((x) => x.holds).length, top: out.slice(0, 40) };
}
