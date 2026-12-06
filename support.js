// Support: one thread per user with the admin. Tickets when the admin is away, live chat when the admin has the app open.
import fs from "fs";
import path from "path";
const FILE = () => path.join(process.env.DATA_DIR || "./data", "support.json");
let db = null, timer = null, lastPing = 0;
const load = () => { if (db) return db; try { db = JSON.parse(fs.readFileSync(FILE(), "utf8")) || {}; } catch { db = {}; } db.threads ||= {}; return db; };
const save = () => { clearTimeout(timer); timer = setTimeout(() => { try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(db)); } catch {} }, 400); if (timer.unref) timer.unref(); };
const MAXLEN = 1000, ONLINE_MS = 75000;
export const adminOnline = () => Date.now() - lastPing < ONLINE_MS;
export const ping = () => { lastPing = Date.now(); };
const view = (t) => t ? { status: t.status, subject: t.subject, msgs: t.msgs.slice(-200), updated: t.updated } : null;
export const unreadAdmin = () => Object.values(load().threads).filter((t) => t.adminUnread > 0).length;
export const dropUser = (uid) => { const d = load(); if (d.threads[uid]) { delete d.threads[uid]; save(); } };
const sent = new Map(); // uid -> recent post times
export function mount(app, users, wrap, hooks = {}) {
  load();
  const label = (uid) => { const u = users.userList().find((x) => x.uid === uid) || {}; return u.nick || u.email || uid; };
  app.get("/api/support", users.requireUser, (req, res) => { const t = load().threads[req.uid]; res.json({ online: adminOnline(), thread: view(t) }); });
  app.post("/api/support/read", users.requireUser, (req, res) => { const t = load().threads[req.uid]; if (t && t.userUnread) { t.userUnread = 0; save(); } res.json({ ok: true }); });
  app.post("/api/support", users.requireUser, (req, res) => {
    const b = req.body || {}, text = String(b.text || "").replace(/\r/g, "").trim().slice(0, MAXLEN), d = load();
    if (!text) return res.status(400).json({ error: "Type a message." });
    const now = Date.now(), a = (sent.get(req.uid) || []).filter((x) => now - x < 3600e3);
    if (a.length && now - a[a.length - 1] < 1500) return res.status(429).json({ error: "Slow down a little." });
    if (a.length >= 20) return res.status(429).json({ error: "Too many messages for now. Try again in a bit." });
    let t = d.threads[req.uid]; const fresh = !t || t.status === "closed";
    const subject = String(b.subject || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (fresh && !adminOnline() && !subject) return res.status(400).json({ error: "Add a short subject so we know what it's about." });
    a.push(now); sent.set(req.uid, a);
    if (!t) t = d.threads[req.uid] = { uid: req.uid, status: "open", subject: subject || "Live chat", created: now, updated: now, userUnread: 0, adminUnread: 0, lastNote: 0, msgs: [], seq: 0 };
    if (t.status === "closed") { t.status = "open"; t.subject = subject || t.subject; }
    t.msgs.push({ id: ++t.seq, t: now, from: "user", text }); t.updated = now; t.adminUnread++; if (t.msgs.length > 400) t.msgs.splice(0, t.msgs.length - 400); save();
    if (now - t.lastNote > 5 * 60000) { t.lastNote = now; try { hooks.toAdmin && hooks.toAdmin(fresh ? `🎫 New ${adminOnline() ? "live chat" : "support ticket"} from ${label(req.uid)}${subject ? "\nSubject: " + subject.slice(0, 80) : ""}\n"${text.slice(0, 300)}"` : `💬 ${label(req.uid)}: ${text.slice(0, 200)}`, "ticket"); } catch {} }
    res.json({ ok: true, online: adminOnline(), thread: view(t) });
  });
  // admin side
  app.post("/api/admin/presence", users.requireOwner, (req, res) => { ping(); res.json({ ok: true, unread: unreadAdmin() }); });
  app.get("/api/admin/support", users.requireOwner, (req, res) => {
    ping(); const list = Object.values(load().threads).map((t) => ({ uid: t.uid, who: label(t.uid), subject: t.subject, status: t.status, updated: t.updated, unread: t.adminUnread, last: (t.msgs[t.msgs.length - 1] || {}).text || "", lastFrom: (t.msgs[t.msgs.length - 1] || {}).from || "" }))
      .sort((a, b) => (b.unread > 0) - (a.unread > 0) || (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) || b.updated - a.updated);
    res.json({ unread: list.filter((x) => x.unread).length, threads: list });
  });
  app.get("/api/admin/support/:uid", users.requireOwner, (req, res) => { ping(); const t = load().threads[req.params.uid]; if (!t) return res.status(404).json({ error: "No such conversation." }); if (t.adminUnread) { t.adminUnread = 0; save(); } res.json({ who: label(t.uid), thread: view(t) }); });
  app.post("/api/admin/support/:uid", users.requireOwner, (req, res) => {
    const t = load().threads[req.params.uid]; if (!t) return res.status(404).json({ error: "No such conversation." });
    const b = req.body || {};
    if (b.close !== undefined) { t.status = b.close ? "closed" : "open"; t.updated = Date.now(); save(); return res.json({ ok: true, thread: view(t) }); }
    const text = String(b.text || "").trim().slice(0, MAXLEN); if (!text) return res.status(400).json({ error: "Type a reply." });
    ping(); t.status = "open"; t.msgs.push({ id: ++t.seq, t: Date.now(), from: "admin", text }); t.updated = Date.now(); t.userUnread++; t.adminUnread = 0; save();
    try { hooks.toUser && hooks.toUser(t.uid, text); } catch {}
    res.json({ ok: true, thread: view(t) });
  });
}
