// Sports mode (admin only): live Kalshi sports game markets plus a year of settled results, for finding pricing edges.
import fs from "fs";
import path from "path";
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
export function load() { try { const j = JSON.parse(fs.readFileSync(FILE, "utf8")); if (Array.isArray(j.rows)) { rows = j.rows; state.count = rows.length; state.finished = j.at || 0; if (rows.length) state.status = "done"; } } catch {} return rows.length; }
function save() { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify({ v: 1, at: state.finished || Date.now(), rows })); } catch {} }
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
export async function run(days = 365, maxPerLeague = 2500) {
  if (state.status === "running") return false;
  Object.assign(state, { status: "running", done: 0, phase: "Starting", started: Date.now(), error: null });
  const from = Math.floor(Date.now() / 1000 - days * 86400), have = new Map(rows.map((x) => [x.e, x]));
  try {
    for (const [series, name] of LEAGUES) {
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
      let i = 0; const worker = async () => { while (i < list.length) { const x = list[i++]; state.sub = i / list.length; const p = await pregame(x); if (p != null) have.set(x.e, { s: x.s, e: x.e, w: x.w, c: x.c, r: x.r, p, v: x.v }); await sleep(60); } };
      await Promise.all([worker(), worker(), worker(), worker()]);
      state.done++; state.sub = 0; rows = [...have.values()]; state.count = rows.length; if (state.done % 4 === 0) save();
    }
    rows = [...have.values()].filter((x) => x.c >= from).sort((a, b) => a.c - b.c); state.count = rows.length; state.status = "done"; state.finished = Date.now(); state.phase = ""; save();
  } catch (e) { state.status = "error"; state.error = String(e.message || e).slice(0, 160); }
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
