// Copy trading (owner only): follow a Kalshi Social trader and mirror their new crypto 15-minute entries (and optionally exits) into the follower's live bot.
// Data comes from Kalshi's unofficial keyless social feed (api.elections.kalshi.com/v1/social/...), which only shows traders who set "Who can see your positions" to Everyone.
// Parsing is fail-closed: anything we cannot read with certainty is ignored rather than guessed, and only trades where the followed person is the TAKER are copied.
import fs from "fs";
import path from "path";

const SOCIAL = process.env.KALSHI_SOCIAL_BASE || "https://api.elections.kalshi.com/v1/social";
const HEAD = { "User-Agent": "KashCow/1.0", Accept: "application/json" };
const FILE = () => path.join(process.env.DATA_DIR || "./data", "copy.json");
const CRYPTO = /^KX(BTC|ETH|SOL|XRP|DOGE)15M-/; // the only markets the live bot trades
const MAX_FOLLOWS = 8, POLL_MS = 5000, MAX_AGE_MS = 60000;

let DB = { users: {} };
try { DB = JSON.parse(fs.readFileSync(FILE(), "utf8")); if (!DB.users) DB = { users: {} }; } catch {}
const save = () => { try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(DB)); } catch {} };
const mine = (uid) => (DB.users[uid] ||= { on: false, follows: [], log: [] });
const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null; };
const priceC = (t) => { const v = num(t.price_dollars ?? t.yes_price_dollars ?? t.price); if (v === null) return null; return v > 0 && v <= 1 ? Math.round(v * 100) : Math.round(v); };

async function sget(pathAndQuery) {
  const r = await fetch(SOCIAL + pathAndQuery, { headers: HEAD, signal: AbortSignal.timeout(8000) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
  if (!r.ok) { const e = new Error("Kalshi said HTTP " + r.status); e.status = r.status; throw e; }
  return j;
}
// One raw trade -> what the followed person did, or null when it cannot be read for certain.
export function readTrade(t, nick) {
  if (!t || typeof t !== "object" || !nick) return null;
  const n = nick.toLowerCase(), taker = String(t.taker_nickname || "").toLowerCase();
  if (!taker || taker !== n) return null; // maker fills are skipped: which side the maker ends up on is not certain from this feed
  const side = String(t.taker_side || "").toLowerCase(), action = String(t.taker_action || "").toLowerCase(), ticker = String(t.ticker || t.market_ticker || ""), count = num(t.count ?? t.count_fp);
  if (!["yes", "no"].includes(side) || !["buy", "sell"].includes(action) || !ticker || !(count > 0)) return null;
  const yes = priceC(t), at = Date.parse(t.created_time || t.ts || t.time || "") || (num(t.ts) ? num(t.ts) * (num(t.ts) < 1e12 ? 1000 : 1) : null);
  const id = String(t.trade_id || t.id || `${ticker}|${side}|${action}|${count}|${yes}|${at}`);
  return { id, ticker, side, action, count, price: yes === null ? null : side === "yes" ? yes : 100 - yes, at };
}
const tradesOf = (j) => (j && Array.isArray(j.trades) ? j.trades : Array.isArray(j) ? j : []);

export function createCopy({ liveFor, tell = () => {} }) {
  const ev = (uid, msg) => { const m = mine(uid); m.log.unshift({ t: Date.now(), msg }); m.log.length = Math.min(m.log.length, 60); save(); };
  async function poll(uid) {
    const m = mine(uid); if (!m.follows.length) return;
    for (const f of m.follows) {
      if (f.backoff && Date.now() < f.backoff) continue;
      try {
        const j = await sget(`/trades?nickname=${encodeURIComponent(f.nick)}&limit=30`);
        f.visibility = (j && j.visibility_state) || (tradesOf(j).length ? "visible" : f.visibility || "unknown"); f.checked = Date.now(); f.err = null;
        const mapped = tradesOf(j).map((t) => readTrade(t, f.nick)).filter(Boolean);
        f.recent = mapped.slice(0, 10);
        const seen = new Set(f.seen || []);
        if (!f.baselined) { for (const t of mapped) seen.add(t.id); f.baselined = true; } // everything that already happened is history, never copied
        else for (const t of mapped.slice().reverse()) {
          if (seen.has(t.id)) continue; seen.add(t.id);
          if (!m.on || !f.on) continue;
          const age = t.at ? Date.now() - t.at : 0; if (age > MAX_AGE_MS) { ev(uid, `Skipped ${f.nick}'s trade on ${t.ticker}: it was ${Math.round(age / 1000)}s old.`); continue; }
          if (!CRYPTO.test(t.ticker)) { ev(uid, `Skipped ${f.nick}'s trade on ${t.ticker}: only crypto 15-minute markets can be copied.`); continue; }
          await act(uid, f, t);
        }
        f.seen = [...seen].slice(-300);
      } catch (e) { f.err = e.message; if (e.status === 429) f.backoff = Date.now() + 60000; else f.backoff = Date.now() + 15000; }
    }
    save();
  }
  async function act(uid, f, t) {
    const live = liveFor(uid);
    try {
      if (t.action === "buy") {
        const mk = await live.marketNow(t.ticker), ask = t.side === "yes" ? mk.yesAsk : mk.noAsk;
        if (ask == null || !mk.close) return ev(uid, `Skipped ${f.nick} ${t.side.toUpperCase()} on ${t.ticker}: could not read the market.`);
        const e = { ticker: t.ticker, side: t.side, ask, tier: "copy", close: mk.close }; if (f.mode === "pct") e.capPct = f.pct; else e.capUsd = f.usd;
        const r = await live.onEntry("copy:" + f.nick, e);
        ev(uid, r && r.skipped ? `Skipped ${f.nick} ${t.side.toUpperCase()} on ${t.ticker}: ${r.skipped}.` : `Copied ${f.nick}: bought ${t.side.toUpperCase()} on ${t.ticker} (they paid ${t.price ?? "?"}¢, ask ${ask}¢).`);
      } else if (f.exit === "mirror") {
        const r = await live.sellOut({ ticker: t.ticker, side: t.side, tag: f.nick });
        ev(uid, r && r.skipped ? `${f.nick} sold ${t.side.toUpperCase()} on ${t.ticker}; not copied: ${r.skipped}.` : `${f.nick} sold ${t.side.toUpperCase()} on ${t.ticker}: sold ${r.sold} of ${r.wanted} here.`);
      }
    } catch (e) { ev(uid, `Copy failed on ${t.ticker}: ${String(e.message || e).slice(0, 120)}`); }
  }
  let timer = null, busy = false;
  function start() { if (timer) return; timer = setInterval(async () => { if (busy) return; busy = true; try { for (const uid of Object.keys(DB.users)) await poll(uid); } finally { busy = false; } }, POLL_MS); }
  return {
    start,
    state(uid) { const m = mine(uid); return { on: m.on, follows: m.follows.map((f) => ({ ...f, seen: undefined })), log: m.log.slice(0, 30), max: MAX_FOLLOWS }; },
    async follow(uid, nick) {
      nick = String(nick || "").trim().replace(/^@/, ""); if (!/^[\w.\-]{2,40}$/.test(nick)) throw new Error("Enter the trader's Kalshi nickname.");
      const m = mine(uid); if (m.follows.some((f) => f.nick.toLowerCase() === nick.toLowerCase())) throw new Error("Already following " + nick + ".");
      if (m.follows.length >= MAX_FOLLOWS) throw new Error("You can follow up to " + MAX_FOLLOWS + " traders.");
      const f = { nick, on: false, mode: "fixed", usd: 2, pct: 5, exit: "hold", added: Date.now(), baselined: false, seen: [], stats: null, profile: null };
      m.follows.push(f); await refresh(uid, f); save(); return f;
    },
    unfollow(uid, nick) { const m = mine(uid); m.follows = m.follows.filter((f) => f.nick !== nick); save(); },
    config(uid, nick, c) {
      const m = mine(uid), f = m.follows.find((x) => x.nick === nick); if (!f) throw new Error("Not following " + nick + ".");
      if (c.on !== undefined) f.on = !!c.on; if (c.mode === "fixed" || c.mode === "pct") f.mode = c.mode; if (c.exit === "mirror" || c.exit === "hold") f.exit = c.exit;
      if (c.usd !== undefined) f.usd = Math.min(25, Math.max(1, num(c.usd) ?? f.usd)); if (c.pct !== undefined) f.pct = Math.min(100, Math.max(1, num(c.pct) ?? f.pct)); save(); return f;
    },
    setOn(uid, v) { const m = mine(uid); m.on = !!v; liveFor(uid).setCopy(!!v); save(); },
    refresh: async (uid, nick) => { const f = mine(uid).follows.find((x) => x.nick === nick); if (f) await refresh(uid, f); save(); return f; },
    async probe(nick) { const out = {}; for (const [k, p] of [["profile", `/profile?nickname=${encodeURIComponent(nick)}`], ["metrics", `/profile/metrics?nickname=${encodeURIComponent(nick)}`], ["trades", `/trades?nickname=${encodeURIComponent(nick)}&limit=5`]]) { try { out[k] = await sget(p); } catch (e) { out[k] = { error: e.message }; } } return out; },
  };
  async function refresh(uid, f) { // profile and performance numbers shown on the Copy Trade page
    try { f.profile = await sget(`/profile?nickname=${encodeURIComponent(f.nick)}`); } catch (e) { f.err = e.message; }
    try { f.stats = await sget(`/profile/metrics?nickname=${encodeURIComponent(f.nick)}`); } catch (e) { f.err = f.err || e.message; }
    f.statsAt = Date.now();
  }
}
