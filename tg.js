// Telegram alerts. Needs TELEGRAM_BOT_TOKEN (from @BotFather) and TELEGRAM_BOT_USERNAME. Users link with a one-time code (t.me/<bot>?start=<code>).
// Stored in DATA_DIR/tg.json: { users: { uid: { chat, prefs } }, codes: { code: { uid, exp } }, offset }.
import fs from "fs";
import path from "path";
import crypto from "crypto";
const FILE = () => path.join(process.env.DATA_DIR || "./data", "tg.json");
const TOKEN = () => process.env.TELEGRAM_BOT_TOKEN || "";
let db = null;
const load = () => { if (db) return db; try { db = JSON.parse(fs.readFileSync(FILE(), "utf8")) || {}; } catch { db = {}; } db.users ||= {}; db.codes ||= {}; return db; };
const save = () => { try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(db), { mode: 0o600 }); } catch {} };
export const KINDS = ["trade", "settle", "stop", "key", "start", "miss", "daily", "support", "ticket"];
const DEFAULT_PREFS = { trade: true, settle: true, stop: true, key: true, start: true, miss: true, daily: true, support: true, ticket: true };
export const configured = () => !!TOKEN();
export const botName = () => (process.env.TELEGRAM_BOT_USERNAME || "").replace(/^@/, "");
async function api(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN()}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(40000) });
  return r.json();
}
export function status(uid) {
  const u = load().users[uid];
  return { configured: configured(), bot: botName(), linked: !!u, prefs: u ? { ...DEFAULT_PREFS, ...u.prefs } : { ...DEFAULT_PREFS } };
}
export function makeCode(uid) {
  if (!configured()) return { ok: false, error: "Telegram alerts are not set up yet." };
  const d = load(); for (const [k, v] of Object.entries(d.codes)) if (v.exp < Date.now() || v.uid === uid) delete d.codes[k];
  const code = crypto.randomBytes(6).toString("hex"); d.codes[code] = { uid, exp: Date.now() + 15 * 60000 }; save();
  return { ok: true, code, url: botName() ? `https://t.me/${botName()}?start=${code}` : null };
}
export function unlink(uid) { const d = load(); if (d.users[uid]) { delete d.users[uid]; save(); } }
export function setPrefs(uid, p) { const u = load().users[uid]; if (!u) return { ok: false, error: "Connect Telegram first." }; u.prefs = { ...DEFAULT_PREFS, ...u.prefs }; for (const k of KINDS) if (typeof (p || {})[k] === "boolean") u.prefs[k] = p[k]; save(); return { ok: true, prefs: u.prefs }; }
export async function send(uid, kind, text) {
  if (!configured()) return false; const u = load().users[uid]; if (!u) return false;
  if (kind && KINDS.includes(kind) && { ...DEFAULT_PREFS, ...u.prefs }[kind] === false) return false;
  try { const r = await api("sendMessage", { chat_id: u.chat, text: String(text).slice(0, 1000), disable_web_page_preview: true }); if (!r.ok && r.error_code === 403) unlink(uid); return !!r.ok; } catch { return false; }
}
let polling = false;
export async function poll() {
  if (polling || !configured()) return; polling = true;
  for (;;) {
    try {
      const d = load(), r = await api("getUpdates", { offset: (d.offset || 0) + 1, timeout: 30, allowed_updates: ["message"] });
      if (!r.ok) { await new Promise((x) => setTimeout(x, 15000)); continue; }
      for (const up of r.result || []) {
        d.offset = up.update_id; const m = up.message; if (!m || !m.text || !m.chat) continue;
        const mt = m.text.trim().match(/^\/start(?:@\w+)?(?:\s+(\w+))?/);
        if (mt) {
          const c = mt[1] && d.codes[mt[1]];
          if (c && c.exp > Date.now()) { d.users[c.uid] = { chat: m.chat.id, prefs: { ...DEFAULT_PREFS }, t: Date.now() }; delete d.codes[mt[1]]; save(); await api("sendMessage", { chat_id: m.chat.id, text: "✅ Alerts on. Change them in KashCow → Settings → Alerts." }).catch(() => {}); }
          else await api("sendMessage", { chat_id: m.chat.id, text: "Open KashCow → Settings → Alerts → Connect." }).catch(() => {});
        }
      }
      save();
    } catch { await new Promise((x) => setTimeout(x, 10000)); }
  }
}
export const linkedUids = () => Object.keys(load().users);
