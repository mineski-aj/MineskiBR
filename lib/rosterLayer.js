// lib/rosterLayer.js — what was changed on the dashboard's Roster tab, laid over the Google Sheet (which is never written to).
// lib/externalTally.js's getSheet() runs everything through here, so the Match Board, tally, overlays and export all agree.
// projects/<id>/roster_changes.json, written by lib/ignEditor.js:
//   { BR | 5v5: { teams: { "<name on the sheet>": { name?, region?, renames:{old:new}, add:[ign], remove:[ign on the sheet] } },
//                 added: [{ name, region, tab, players }] } }          tab = the tally tab a new BR squad is scored on
// A removed player stays on a tally tab where they already have kills, so no score is lost.
const fs = require('fs');
const projects = require('./projects');

const FILE = 'roster_changes.json';
const TABLES = { BR: /^br\s*squad/i, '5v5': /^mp\s*5\s*v\s*5/i };
const text = v => String(v == null ? '' : v).trim();
const nfc = v => text(v).normalize('NFC');
const eq = (a, b) => nfc(a) === nfc(b);
const blank = n => Array(Math.max(0, n)).fill('');

let hit = { key: '', data: {} };
function changes() {
  const f = projects.getProjectScopedFilePath(FILE);
  let key = '';
  try { const s = fs.statSync(f); key = f + '|' + s.mtimeMs + '|' + s.size; } catch (e) { return { key: '', data: {} }; }
  if (key !== hit.key) {
    try { hit = { key, data: JSON.parse(fs.readFileSync(f, 'utf8')) || {} }; }
    catch (e) { console.warn('[roster] roster_changes.json could not be read'); return hit; }   // keep the last good one
  }
  return hit;
}
const teamOf = (sec, name) => { const k = Object.keys((sec && sec.teams) || {}).find(x => eq(x, name)); return k ? sec.teams[k] : null; };
const renamed = (c, ign) => { const k = Object.keys(c.renames || {}).find(x => eq(x, ign)); return k ? c.renames[k] : ign; };
const isRemoved = (c, ign) => (c.remove || []).some(x => eq(x, ign));
function players(c, list) {
  const out = list.filter(n => !isRemoved(c, n)).map(n => renamed(c, n));
  (c.add || []).forEach(n => { if (!out.some(x => eq(x, n))) out.push(n); });
  return out;
}

/* a "BR Squad" / "MP 5v5 Team" table of the Roster tab */
function table(rows, re, sec) {
  const hdr = (rows[0] || []).map(text), col = hdr.findIndex(h => re.test(h));
  if (col < 0) return;
  let end = col + 1, region = -1, group = -1; const cols = [];
  for (; end < hdr.length && hdr[end] && hdr[end] !== '#'; end++) {
    if (/^(player\s*\d+|substitute)$/i.test(hdr[end])) cols.push(end);
    if (/^region$/i.test(hdr[end])) region = end;
    if (/^group$/i.test(hdr[end])) group = end;
  }
  const put = (row, c, v) => { row.push(...blank(c - row.length + 1)); row[c] = v; };
  let last = 0;
  rows.forEach((row, y) => {
    if (!y || !text(row[col])) return;
    last = y;
    const c = teamOf(sec, row[col]);
    if (!c) return;
    if (c.name) row[col] = c.name;
    if (c.region && region >= 0) put(row, region, c.region);
    const list = players(c, cols.map(k => text(row[k])).filter(p => p && !/^(none|n\/a)$/i.test(p)));
    cols.forEach((k, i) => put(row, k, list[i] || ''));
  });
  (sec.added || []).forEach(t => {
    if (!rows[++last]) rows.push([]);
    const row = rows[last], g = /^group ([a-z])$/i.exec(text(t.tab));
    put(row, col, t.name);
    if (hdr[col - 1] === '#') row[col - 1] = last;
    if (region >= 0) put(row, region, t.region || '');
    if (group >= 0) put(row, group, g ? g[1].toUpperCase() : '');
    cols.forEach((k, i) => put(row, k, (t.players || [])[i] || ''));
  });
}
/* the "letter / team + country under it / players" blocks at the left of the Roster tab */
function groupBlocks(rows, sec) {
  const hdr = (rows[0] || []).map(text);
  for (let col = 0; hdr[col] && hdr[col] !== '#'; col += 3) {
    const letter = hdr[col], teams = [];
    let cur = null, codeNext = false;
    rows.forEach(row => {
      const n = text(row[col + 1]), p = text(row[col + 2]);
      if (n && codeNext && /^[A-Za-z]{2,4}$/.test(n)) { cur.region = n; codeNext = false; }
      else if (n) { teams.push(cur = { name: n, region: '', players: [] }); codeNext = true; }
      else codeNext = false;
      if (cur && p) cur.players.push(p);
    });
    let touched = false;
    teams.forEach(t => {
      const c = teamOf(sec, t.name);
      if (!c) return;
      touched = true; t.players = players(c, t.players); t.name = c.name || t.name; t.region = c.region || t.region;
    });
    (sec.added || []).forEach(t => { if (text(t.tab).toLowerCase() === 'group ' + letter.toLowerCase()) { touched = true; teams.push({ name: t.name, region: t.region || '', players: t.players || [] }); } });
    if (!touched) continue;
    const lines = [];
    teams.forEach(t => { for (let i = 0; i < Math.max(2, t.players.length); i++) lines.push([i === 0 ? t.name : i === 1 ? t.region : '', t.players[i] || '']); });
    for (let y = 0; y < Math.max(rows.length, lines.length); y++) {
      if (!rows[y]) rows.push([]);
      rows[y].push(...blank(col + 3 - rows[y].length));
      rows[y][col + 1] = lines[y] ? lines[y][0] : ''; rows[y][col + 2] = lines[y] ? lines[y][1] : '';
    }
  }
}
function applyRoster(rows) {
  const ch = changes().data;
  if (!rows || !rows.length || !(ch.BR || ch['5v5'])) return rows;
  const out = rows.map(r => r.slice());
  if (ch.BR) groupBlocks(out, ch.BR);
  Object.keys(TABLES).forEach(m => { if (ch[m]) table(out, TABLES[m], ch[m]); });
  return out;
}

/* one tally tab. hasKills(tab, names): kills typed on the Tally (Experimental) page */
function applyTab(sheet, sec, hasKills) {
  const at = {}; let width = 0;
  (sheet.headerGroups || []).forEach(g => { if (!(g.label in at)) at[g.label] = width; width += g.span; });
  const sq = at.Squad, ig = at['Members IGN'], reg = at.Region, ks = (sheet.mapNames || []).map(m => m.startCol + 1);
  if (sq === undefined || ig === undefined) return sheet;
  const added = (sec.added || []).filter(t => text(t.tab).toLowerCase() === text(sheet.name).toLowerCase());
  if (!added.length && !sheet.dataRows.some(r => text(r[sq]) && teamOf(sec, r[sq]))) return sheet;
  const out = [], row = () => blank(Math.max(width, (sheet.dataRows[0] || []).length));
  for (let y = 0; y < sheet.dataRows.length;) {
    let end = y + 1;
    while (end < sheet.dataRows.length && !text(sheet.dataRows[end][sq])) end++;
    const block = sheet.dataRows.slice(y, end), c = text(block[0][sq]) && teamOf(sec, block[0][sq]);
    y = end;
    if (!c) { out.push(...block); continue; }
    const mine = block.map(r => r.slice()), list = [];
    block.forEach(r => {
      const ign = text(r[ig]), now = renamed(c, ign);
      if (!ign || (isRemoved(c, ign) && !ks.some(k => Number(r[k]) > 0) && !hasKills(sheet.name, [ign, now]))) return;
      list.push([now, ks.map(k => r[k])]);
    });
    (c.add || []).forEach(n => { if (!list.some(x => eq(x[0], n))) list.push([n, ks.map(() => '')]); });
    while (mine.length < list.length) mine.push(row());
    mine.forEach((r, i) => { r[ig] = list[i] ? list[i][0] : ''; ks.forEach((k, j) => { r[k] = list[i] ? list[i][1][j] : ''; }); });
    if (c.name) mine[0][sq] = c.name;
    if (c.region && reg !== undefined) mine[0][reg] = c.region;
    out.push(...mine);
  }
  added.forEach(t => {
    const list = (t.players || []).length ? t.players : [''];
    list.forEach((n, i) => {
      const r = row(); r[ig] = n;
      if (!i) { r[sq] = t.name; if (reg !== undefined) r[reg] = t.region || ''; ['Total\nKill Points', 'Total\nScores'].forEach(l => { if (l in at) r[at[l]] = 0; }); }
      out.push(r);
    });
  });
  return Object.assign({}, sheet, { dataRows: out });
}
const done = new WeakMap();                            // parsed sheet -> { key, out }: the same object until something changes
function applySheets(sheets, rev, hasKills) {
  const ch = changes();
  if (!ch.data.BR) return sheets;
  return sheets.map(s => {
    const key = ch.key + '|' + rev; let h = done.get(s);
    if (!h || h.key !== key) done.set(s, h = { key, out: applyTab(s, ch.data.BR, hasKills) });
    return h.out;
  });
}

module.exports = { FILE, changes, teamOf, applyRoster, applySheets };
