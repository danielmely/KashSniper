// Daily Summary PDF: every bot trade today plus day / week / month P&L review.
import PDFDocument from "pdfkit";
const $ = (n) => (n < 0 ? "-$" : "+$") + Math.abs(n).toFixed(2);
const pc = (x) => (x == null ? "-" : Math.round(x * 100) + "%");
export function buildPdf(res, { name, date, periods, today, daily, tz }) {
  const doc = new PDFDocument({ size: "LETTER", margin: 40, info: { Title: "KashCow Daily Summary " + date } });
  doc.pipe(res);
  const W = 532, L = 40, ink = "#111", mute = "#666", line = "#ddd", g = "#12805c", r = "#c62828";
  const hdr = (t) => { doc.moveDown(0.8).fillColor(ink).font("Helvetica-Bold").fontSize(13).text(t, L); doc.moveTo(L, doc.y + 2).lineTo(L + W, doc.y + 2).strokeColor(line).stroke(); doc.moveDown(0.5); };
  // Cut a cell's text so it fits its column on one line (long bot names used to wrap over the next row)
  const fit = (t, w) => { t = String(t); if (doc.widthOfString(t) <= w) return t; while (t.length > 1 && doc.widthOfString(t + "...") > w) t = t.slice(0, -1); return t + "..."; };
  const row = (y, cells, cols, o = {}) => { let x = L; cells.forEach((c, i) => { doc.font(o.bold ? "Helvetica-Bold" : "Helvetica").fontSize(o.size || 9); doc.fillColor(o.colors && o.colors[i] || ink).text(fit(c, cols[i] - 4), x + 2, y, { width: cols[i] - 4, align: i === 0 || (o.left || []).includes(i) ? "left" : "right", lineBreak: false }); x += cols[i]; }); };
  const LIMIT = 715; // below this the page is full: text drawn lower than the margin makes the PDF library start a new page for every single cell
  const table = (head, cols, rows, colorFn, left, size) => {
    if (doc.y > LIMIT - 40) doc.addPage();
    let y = doc.y; row(y, head, cols, { bold: true, left, size, colors: head.map(() => mute) }); y += 14; doc.moveTo(L, y - 2).lineTo(L + W, y - 2).strokeColor(line).stroke();
    for (const rw of rows) { if (y > LIMIT) { doc.addPage(); y = 50; row(y, head, cols, { bold: true, left, size, colors: head.map(() => mute) }); y += 16; } row(y, rw, cols, { left, size, colors: colorFn ? colorFn(rw) : null }); y += 13; }
    doc.y = y + 4;
  };
  doc.font("Helvetica-Bold").fontSize(20).fillColor(ink).text("KashCow Daily Summary", L, 40);
  doc.font("Helvetica").fontSize(10).fillColor(mute).text(`${date}  ·  ${name}  ·  days run on US Eastern time`, L);
  hdr("Profit and loss");
  const pc3 = [92, 70, 60, 60, 70, 90, 90];
  table(["Period", "Trades", "Wins", "Losses", "Win rate", "Wagered", "P/L"], pc3, periods.flatMap((p) => [[p.label + " · Paper", p.paper], [p.label + " · Live", p.live]]).map(([l, t]) => [l, t.trades, t.wins, t.losses, pc(t.winRate), "$" + t.wagered.toFixed(2), $(t.pnl)]), (rw) => [ink, ink, ink, ink, ink, ink, rw[6][0] === "-" ? r : g]);
  for (const p of periods) {
    if (!p.bots.length) continue; hdr(p.label + " by bot");
    table(["Bot", "Trades", "Wins", "Losses", "Win rate", "Avg win", "P/L"], [172, 60, 50, 50, 60, 70, 70], p.bots.map((b) => [b.label, b.trades, b.wins, b.losses, pc(b.winRate), b.avgWin == null ? "-" : $(b.avgWin), $(b.pnl)]), (rw) => [ink, ink, ink, ink, ink, ink, rw[6][0] === "-" ? r : g]);
  }
  if (daily.length) { hdr("Day by day (last 30 days)"); table(["Day", "Paper trades", "Paper P/L", "Live trades", "Live P/L"], [112, 105, 105, 105, 105], daily.map((d) => [d.date, d.paper.trades, $(d.paper.pnl), d.live.trades, $(d.live.pnl)]), (rw) => [ink, ink, rw[2][0] === "-" ? r : g, ink, rw[4][0] === "-" ? r : g]); }
  hdr(`Every trade today (${today.length})`);
  if (!today.length) doc.font("Helvetica").fontSize(10).fillColor(mute).text("No bot trades have finished today.", L);
  else table(["Time", "Bot", "Market", "Side", "Qty", "Cost", "Result", "P/L"], [38, 158, 126, 32, 28, 48, 34, 68], today.map((x) => [new Date(x.t - tz * 60000).toISOString().slice(11, 16), x.label || x.id, x.ticker, (x.side || "").toUpperCase(), x.contracts == null ? "-" : x.contracts, "$" + (x.cost || 0).toFixed(2), x.result || "", $(x.pnl)]), (rw) => [ink, ink, ink, ink, ink, ink, ink, rw[7][0] === "-" ? r : g], [1, 2, 3, 6], 8);
  doc.moveDown(1).font("Helvetica").fontSize(8).fillColor(mute).text("Paper bots use pretend money. Live trades use real money and show Kalshi's locked-in result minus fees. Only trades placed by a KashCow bot are counted. Not financial advice.", L, doc.y, { width: W });
  doc.end();
}
