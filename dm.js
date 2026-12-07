// Direct messages from the admin to a user (one way). Stored in DATA_DIR/dm.json: { uid: [{ id, t, text, read }] }.
import fs from "fs";
import path from "path";
const FILE = () => path.join(process.env.DATA_DIR || "./data", "dm.json");
let db = null;
const load = () => { if (db) return db; try { db = JSON.parse(fs.readFileSync(FILE(), "utf8")) || {}; } catch { db = {}; } return db; };
const save = () => { try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(db)); } catch {} };
export function send(uid, text, opts = {}) {
  text = String(text || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, opts.long ? 1200 : 600);
  if (!text) return { ok: false, error: "Type a message first." };
  const d = load(), l = d[uid] || (d[uid] = []), id = (l.length ? l[l.length - 1].id : 0) + 1;
  l.push({ id, t: Date.now(), text, read: false, ...(opts.from ? { from: String(opts.from).slice(0, 40) } : {}), ...(opts.quiet ? { quiet: true } : {}) }); if (l.length > 100) l.splice(0, l.length - 100); save();
  return { ok: true, id };
}
export const list = (uid, n = 30) => (load()[uid] || []).slice(-n).reverse();
export const unread = (uid) => (load()[uid] || []).filter((m) => !m.read).length;
export const unreadDirect = (uid) => (load()[uid] || []).filter((m) => !m.read && !m.quiet).length; // direct messages only (not the automatic update notes)
export const listDirect = (uid, n = 30) => (load()[uid] || []).filter((m) => !m.quiet).slice(-n).reverse(); // real messages and replies only
export const listQuiet = (uid, n = 100) => (load()[uid] || []).filter((m) => m.quiet).slice(-n).reverse(); // automatic update notes and system notices (shown under App)
export const unreadQuiet = (uid) => (load()[uid] || []).filter((m) => !m.read && m.quiet).length;
function markWhere(uid, quiet) { const l = load()[uid]; if (!l) return 0; let n = 0; for (const m of l) if (!m.read && !!m.quiet === quiet) { m.read = true; n++; } if (n) save(); return n; }
export const markReadDirect = (uid) => markWhere(uid, false), markReadQuiet = (uid) => markWhere(uid, true);
export function markRead(uid) { const l = load()[uid]; if (!l) return 0; let n = 0; for (const m of l) if (!m.read) { m.read = true; n++; } if (n) save(); return n; }
export function drop(uid) { const d = load(); if (d[uid]) { delete d[uid]; save(); } }
export function clearAll() { db = {}; save(); }
export function seedOnce(uid, text) { const d = load(), s = d._seeded || (d._seeded = {}); if (s[uid] || !text) return false; s[uid] = 1; save(); if ((d[uid] || []).length) return false; send(uid, text, { from: "Updates", quiet: true }); return true; }
