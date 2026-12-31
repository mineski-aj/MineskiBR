// lib/liveTally.js — scores entered by hand on html/tally-live.html ("Tally (Experimental)"), and the switch that says
// where every overlay gets its scores from: the Google Sheet or this tally.
//
// The Google Sheet always supplies the STRUCTURE (tabs, maps, squads, IGNs). Only the scores come from here.
// lib/externalTally.js's get() passes its sheets through sheetsWithScores() while the source is 'live', so the result has the
// sheet's exact shape (P / K / TKP / PS cells + totals) and nothing that reads the tally had to change.
//
// THE FALLBACK RULE: a map nobody has touched on the tally page keeps the sheet's scores. The first edit (or lock) copies
// the sheet's scores for that map and from then on the map belongs to the tally. So switching source mid-series never
// wipes the maps or groups that were scored on the sheet.
//
// PAGES: on top of the sheet's tabs a page can have another number of maps / other map names, and there can be match pages
// made on the tally page itself (own name, squads and maps). layered() turns both into ordinary parsed sheets, so scoring,
// overlays and export treat them like any tab. They only reach overlays while the source is 'live'.
//
// Scores are kept per spreadsheet, so pointing Settings at another sheet with the same tab names starts clean.
const fs = require('fs');
const path = require('path');
const overlayState = require('./state');

const root = f => path.join(__dirname, '..', f);
const SCORES_FILE = root('tally_live_scores.json'), SOURCE_FILE = root('tally_source.json');
const SQUADS_FILE = root('tally_live_squads.json');   // last good read of the sheet (a cache, git-ignored)
const SOURCES = ['sheet', 'live'];
const PLACE_PTS = [0, 10, 6, 5, 4, 3, 2, 1, 1];        // index = place, 9th and below = 0. Same list in html/tally-live.html
const MAX_KILLS = 99, MAX_MAPS = 12, MAX_SQUADS = 60, MAX_PLAYERS = 8;

const text = v => String(v == null ? '' : v).trim();
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const num = v => (text(v) !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    console.warn('[liveTally] Could not read ' + path.basename(file) + ', kept as .bad');
    try { fs.renameSync(file, file + '.bad'); } catch (e2) {}
    return null;
  }
}
// Write next to the file, then swap: a crash mid-write can't leave half a score file.
function writeJson(file, data) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1));
  fs.renameSync(file + '.tmp', file);
}

// books[spreadsheetId][tab][map] = { locked, squads:[names], players:{ squad:[igns] }, teams:{ squad:{ p, k:{ign:n}, absent } } }
// squads / players remember the sheet's order when it was scored, so a renamed squad or IGN keeps its scores (carryNames).
let saved = readJson(SCORES_FILE);
if (!saved || !saved.books) saved = { rev: 0, books: {} };
// pages[spreadsheetId][tab] = { count, names:{ mapKey: name } } and, for a match page made here, custom:true and
// teams:[{ name, region, players, from: tab the squad was picked from | null when typed in }]
if (!saved.pages) saved.pages = {};
let source = (readJson(SOURCE_FILE) || {}).source;
if (SOURCES.indexOf(source) === -1) source = 'sheet';
const boot = Date.now().toString(36);                  // tells an open page that the server restarted

function broadcast(msg) {
  const line = 'event: tallylive\ndata: ' + JSON.stringify(msg) + '\n\n';
  overlayState.overlayClients.forEach(c => { try { c.write(line); } catch (e) {} });
}
const fail = (status, message) => Object.assign(new Error(message), { status });

/* ── reading a parsed sheet ── */
const parsed = new WeakMap();                          // parsed sheet -> its structure (the sheet objects are replaced on every poll)
function structure(sheet) {
  let s = parsed.get(sheet);
  if (s) return s;
  const at = {}; let off = 0;
  (sheet.headerGroups || []).forEach(g => { if (!has(at, g.label)) at[g.label] = off; off += g.span; });
  const squadCol = has(at, 'Squad') ? at.Squad : 0, ignCol = has(at, 'Members IGN') ? at['Members IGN'] : 1, regionCol = at.Region;
  const teams = []; let cur = null;
  (sheet.dataRows || []).forEach((row, i) => {
    const squad = text(row[squadCol]), ign = text(row[ignCol]);
    if (squad) {
      cur = teams.find(t => t.name === squad);
      if (!cur) teams.push(cur = { name: squad, region: regionCol === undefined ? '' : text(row[regionCol]), row: i, players: [], rows: [] });
    }
    if (cur && ign && cur.players.indexOf(ign) === -1) { cur.players.push(ign); cur.rows.push(i); }
  });
  const maps = (sheet.mapNames || []).map(m => ({ key: String(m.map), name: m.name, col: m.startCol }));
  s = { name: sheet.name, teams, maps, killTotalCol: at['Total\nKill Points'], totalCol: at['Total\nScores'] };
  parsed.set(sheet, s);
  return s;
}
function sheetTeams(sheet, st, map) {
  const teams = {};
  let winner = false;
  st.teams.forEach(t => {
    const k = {};
    t.players.forEach((ign, i) => { const n = num(sheet.dataRows[t.rows[i]][map.col + 1]); if (n) k[ign] = n; });
    const p = num(sheet.dataRows[t.row][map.col]) || null;
    if (p === 1) winner = true;
    teams[t.name] = { p, k, absent: false };
  });
  // The sheet has no "absent" mark: on a finished map, a squad with no place and no kills didn't play.
  if (winner) st.teams.forEach(t => { const r = teams[t.name]; if (!r.p && !Object.keys(r.k).length) r.absent = true; });
  return teams;
}

/* ── pages ── */
const pageOf = (book, tab) => { const p = saved.pages[book]; return p && has(p, tab) ? p[tab] : null; };
const mapHead = (key, name) => (name ? [{ label: 'Map ' + key, span: 1 }, { label: name, span: 4 }] : [{ label: 'Map ' + key, span: 5 }]);
// The page's maps: the sheet's own first, then new numbers after the last one.
function pageMaps(page, own) {
  const maps = own.slice(0, page.count);
  for (let n = own.reduce((m, x) => Math.max(m, Math.floor(Number(x.key)) || 0), 0) + 1; maps.length < page.count; n++) maps.push({ key: String(n), name: null });
  return maps.map(m => Object.assign({}, m, { name: has(page.names || {}, m.key) ? page.names[m.key] : m.name }));
}
// The same sheet with other map columns: what stands before the maps and from the totals on is kept.
function reshape(sheet, page) {
  const st = structure(sheet);
  if (!st.maps.length) return sheet;
  const maps = pageMaps(page, st.maps), first = st.maps[0].col;
  const rest = st.killTotalCol !== undefined ? st.killTotalCol : st.maps[st.maps.length - 1].col + 5;
  const row = (r, block) => r.slice(0, first).concat(...maps.map(m => block(r, m)), r.slice(rest));
  const lead = [], tail = []; let off = 0;
  sheet.headerGroups.forEach(g => { if (off < first) lead.push(g); else if (off >= rest) tail.push(g); off += g.span; });
  return Object.assign({}, sheet, {
    headerGroups: lead.concat(...maps.map(m => mapHead(m.key, m.name)), tail),
    mapNames: maps.map((m, i) => ({ map: Number(m.key), name: m.name, startCol: first + i * 5 })),
    subHeader: row(sheet.subHeader, () => ['P', 'K', 'TKP', 'PS', '']),
    dataRows: sheet.dataRows.map(r => row(r, (x, m) => (m.col === undefined ? ['', '', '', '', ''] : [0, 1, 2, 3].map(c => x[m.col + c]).concat('')))),
  });
}
function customSheet(name, page, sheets) {
  const maps = pageMaps(page, []), blanks = Array(maps.length * 5 + 2).fill(''), dataRows = [];
  page.teams.forEach(t => {
    // a squad picked from the sheet keeps following its line-up there
    const from = t.from && sheets.find(s => s.name === t.from), live = (from && structure(from).teams.find(x => x.name === t.name)) || t;
    live.players.forEach((ign, i) => dataRows.push([i ? '' : t.name, i ? '' : live.region, ign].concat(blanks)));
  });
  return {
    name, dataRows,
    headerGroups: ['Squad', 'Region', 'Members IGN'].map(label => ({ label, span: 1 })).concat(...maps.map(m => mapHead(m.key, m.name)), { label: 'Total\nKill Points', span: 1 }, { label: 'Total\nScores', span: 1 }),
    mapNames: maps.map((m, i) => ({ map: Number(m.key), name: m.name, startCol: 3 + i * 5 })),
    subHeader: ['', '', ''].concat(...maps.map(() => ['P', 'K', 'TKP', 'PS', '']), '', ''),
  };
}
const reshaped = new WeakMap(); let made = { sheets: [] };
// data = externalTally.getSheet(). Nothing until the sheet has loaded, or the pages would show up without its tabs.
function layered(book, data) {
  if (!data.fetchedAt) return [];
  const pages = saved.pages[book] || {};
  const out = data.sheets.map(sheet => {
    const page = pageOf(book, sheet.name);
    if (!page || page.custom) return sheet;             // a real tab with a made page's name takes over from it
    let hit = reshaped.get(sheet);
    if (!hit || hit.page !== page) reshaped.set(sheet, hit = { page, out: reshape(sheet, page) });
    return hit.out;
  });
  if (made.pages !== pages || made.at !== data.fetchedAt || made.roster !== data.rosterKey || made.sheets.length !== out.length) {
    const taken = data.sheets.map(s => s.name.toLowerCase());
    made = { pages, at: data.fetchedAt, roster: data.rosterKey, sheets: out, custom: Object.keys(pages).filter(n => pages[n].custom && taken.indexOf(n.toLowerCase()) === -1).map(n => customSheet(n, pages[n], data.sheets)) };
  }
  return out.concat(made.custom);
}

/* ── names: the sheet is edited during the show ── */
function carryNames(before, now) {
  const to = {};
  if (!before || before.length !== now.length) return to;
  before.forEach((n, i) => { if (now.indexOf(n) === -1 && before.indexOf(now[i]) === -1) to[n] = now[i]; });
  return to;
}
// The stored map with today's names. Scores of a squad / player that is no longer on the sheet stay in the file.
function current(rec, st) {
  const squadTo = carryNames(rec.squads, st.teams.map(t => t.name)), teams = {}, players = {};
  Object.keys(rec.teams).forEach(old => {
    const name = has(squadTo, old) ? squadTo[old] : old, r = rec.teams[old], t = st.teams.find(x => x.name === name);
    const ignTo = t ? carryNames((rec.players || {})[old], t.players) : {}, k = {};
    Object.keys(r.k || {}).forEach(ign => { k[has(ignTo, ign) ? ignTo[ign] : ign] = r.k[ign]; });
    teams[name] = { p: r.p || null, k, absent: !!r.absent };
  });
  st.teams.forEach(t => { players[t.name] = t.players; });
  return { locked: !!rec.locked, squads: st.teams.map(t => t.name), players, teams };
}
const stored = (book, tab, map) => (((saved.books[book] || {})[tab]) || {})[map] || null;

/* What a map shows: { origin:'sheet'|'tally', locked, teams } with only squads and players that are on the sheet. */
function mapView(book, sheet, st, map) {
  const rec = stored(book, st.name, map.key);
  if (!rec) return { origin: 'sheet', locked: false, teams: sheetTeams(sheet, st, map) };
  const cur = current(rec, st), teams = {};
  st.teams.forEach(t => {
    const r = cur.teams[t.name];
    if (!r) return;
    const k = {};
    t.players.forEach(ign => { if (r.k[ign]) k[ign] = r.k[ign]; });
    teams[t.name] = { p: r.p, k, absent: r.absent };
  });
  return { origin: 'tally', locked: cur.locked, teams };
}
function view(book, data) {
  return layered(book, data).map(sheet => {
    const st = structure(sheet), scores = {}, page = pageOf(book, st.name), src = data.sheets.find(s => s.name === st.name);
    const inSheet = src ? structure(src).maps.map(m => m.key) : [];
    st.maps.forEach(m => { scores[m.key] = mapView(book, sheet, st, m); });
    return {
      name: st.name, custom: !src, sheetMaps: inSheet.length, maps: st.maps.map(m => ({ key: m.key, name: m.name, inSheet: inSheet.indexOf(m.key) !== -1 })), scores,
      teams: st.teams.map(t => ({ name: t.name, region: t.region, players: t.players, from: src ? st.name : ((page.teams.find(x => x.name === t.name) || {}).from || null) })),
    };
  }).filter(t => t.teams.length && t.maps.length);
}

/* ── the sheet with this tally's scores in it ── */
const applied = new WeakMap();                         // parsed sheet -> { rev, book, out }
function applyToSheet(book, sheet) {
  const hit = applied.get(sheet);
  if (hit && hit.rev === saved.rev && hit.book === book) return hit.out;
  const st = structure(sheet), maps = st.maps.filter(m => stored(book, st.name, m.key));
  let out = sheet;
  if (maps.length) {
    const rows = sheet.dataRows.map(r => r.slice());
    maps.forEach(m => {
      rows.forEach(r => { for (let c = 0; c < 4; c++) r[m.col + c] = ''; });
      const v = mapView(book, sheet, st, m);
      st.teams.forEach(t => {
        const r = v.teams[t.name];
        if (!r || r.absent) return;
        let kills = 0;
        t.players.forEach((ign, i) => { const n = r.k[ign] || 0; if (n) rows[t.rows[i]][m.col + 1] = n; kills += n; });
        const lead = rows[t.row];
        if (kills) lead[m.col + 2] = kills;
        if (r.p) { lead[m.col] = r.p; lead[m.col + 3] = PLACE_PTS[r.p] || 0; }
      });
    });
    st.teams.forEach(t => {
      const lead = rows[t.row]; let kp = 0, ps = 0;
      st.maps.forEach(m => { kp += num(lead[m.col + 2]) || 0; ps += num(lead[m.col + 3]) || 0; });
      if (st.killTotalCol !== undefined) lead[st.killTotalCol] = kp;
      if (st.totalCol !== undefined) lead[st.totalCol] = kp + ps;
    });
    out = Object.assign({}, sheet, { dataRows: rows });
  }
  applied.set(sheet, { rev: saved.rev, book, out });
  return out;
}

/* ── changes ── */
function find(book, data, tab, map) {
  const sheets = layered(book, data);
  if (!sheets.length) throw fail(503, 'The squads are not loaded yet.');
  const sheet = sheets.find(s => s.name === tab), st = sheet && structure(sheet), m = st && st.maps.find(x => x.key === String(map));
  if (!m) throw fail(400, 'That stage or map is no longer on the sheet.');
  return { sheet, st, m };
}
// The map's own record, ready to change: today's names, or a copy of the sheet's scores the first time.
function own(book, f) {
  const rec = stored(book, f.st.name, f.m.key);
  return current(rec || { teams: sheetTeams(f.sheet, f.st, f.m) }, f.st);
}
function save(change) {
  const next = Object.assign({}, saved, { books: JSON.parse(JSON.stringify(saved.books)), rev: saved.rev + 1 });
  change(next);
  try { writeJson(SCORES_FILE, next); }
  catch (e) { console.warn('[liveTally] ' + e.message); throw fail(500, 'The server could not save this.'); }   // nothing changed
  saved = next;
}
function commit(book, f, rec) {
  save(next => {
    const b = next.books[book] = next.books[book] || {}, t = b[f.st.name] = b[f.st.name] || {};
    if (rec) t[f.m.key] = rec; else delete t[f.m.key];
  });
  const msg = { type: 'map', rev: saved.rev, tab: f.st.name, map: f.m.key, view: mapView(book, f.sheet, f.st, f.m) };
  broadcast(msg);
  return msg;
}
/* patch: { p: place|null } | { k: { ign: total } } | { absent: bool } | { out: true }, any mix. Values are absolute (never
   "+1"), so a page that sends the same change twice after a dropped connection does no harm. out = the next open place,
   chosen here so two people marking squads out at once can't both hand out 18th. */
function edit(book, data, tab, map, team, patch) {
  const f = find(book, data, tab, map), t = f.st.teams.find(x => x.name === team);
  if (!t) throw fail(400, team + ' is no longer on the sheet.');
  if (!patch || typeof patch !== 'object') throw fail(400, 'Nothing to change.');
  const rec = own(book, f);
  if (rec.locked) throw fail(409, 'Map ' + f.m.key + ' is locked.');
  const r = rec.teams[team] = rec.teams[team] || { p: null, k: {}, absent: false };
  if (patch.absent !== undefined) { r.absent = !!patch.absent; if (r.absent) { r.p = null; r.k = {}; } }
  if (patch.p !== undefined) {
    if (patch.p !== null && !(Number.isInteger(patch.p) && patch.p >= 1 && patch.p <= f.st.teams.length)) throw fail(400, 'Place must be 1 to ' + f.st.teams.length + '.');
    r.p = patch.p;
    if (r.p) r.absent = false;
  }
  if (patch.k) Object.keys(patch.k).forEach(ign => {
    const n = patch.k[ign];
    if (t.players.indexOf(ign) === -1) throw fail(400, ign + ' is no longer on the sheet.');
    if (!Number.isInteger(n) || n < 0 || n > MAX_KILLS) throw fail(400, 'Kills must be 0 to ' + MAX_KILLS + '.');
    if (n) { r.k[ign] = n; r.absent = false; } else delete r.k[ign];
  });
  if (patch.out && !r.p && !r.absent) {
    const playing = f.st.teams.filter(x => !(rec.teams[x.name] || {}).absent), used = playing.map(x => (rec.teams[x.name] || {}).p);
    for (let p = playing.length; p >= 1; p--) if (used.indexOf(p) === -1) { r.p = p; break; }
  }
  return commit(book, f, rec);
}
function mapAction(book, data, tab, map, action) {
  const f = find(book, data, tab, map), rec = own(book, f);
  if (action === 'lock' || action === 'unlock') { rec.locked = action === 'lock'; return commit(book, f, rec); }
  if (rec.locked) throw fail(409, 'Map ' + f.m.key + ' is locked.');
  if (action === 'clear') { rec.teams = {}; return commit(book, f, rec); }
  if (action === 'sheet') return commit(book, f, null);
  throw fail(400, 'Unknown action.');
}

/* Pages: what = { count, names:{key:name} } for any page, plus { name, teams:[{ name, region, players, from }] } for a match
   page made here. tab = the page to change, or nothing to make a new one. Taking maps away hides them; their scores stay in
   the file and come back with the map. */
function cleanTeams(list) {
  const seen = new Set(), str = (v, n) => text(v).slice(0, n);
  const teams = (Array.isArray(list) ? list : []).map(t => ({
    name: str(t && t.name, 60), region: str(t && t.region, 6).toUpperCase(), from: t && t.from ? String(t.from) : null,
    players: Array.from(new Set((Array.isArray(t && t.players) ? t.players : []).map(p => str(p, 60)).filter(Boolean))).slice(0, MAX_PLAYERS),
  }));
  if (teams.length < 2) throw fail(400, 'Choose at least 2 squads.');
  if (teams.length > MAX_SQUADS) throw fail(400, 'A page can have up to ' + MAX_SQUADS + ' squads.');
  teams.forEach(t => {
    if (!t.name || !t.players.length) throw fail(400, (t.name || 'A squad') + ' needs a name and at least one player.');
    if (seen.has(t.name)) throw fail(400, t.name + ' is in the list twice.');
    seen.add(t.name);
  });
  return teams;
}
function setPage(book, data, tab, what) {
  const now = layered(book, data), src = data.sheets.find(s => s.name === tab), was = tab ? pageOf(book, tab) : null;
  if (!now.length) throw fail(503, 'The squads are not loaded yet.');
  if (tab && !now.some(s => s.name === tab)) throw fail(400, 'That page no longer exists.');
  const count = what.count, names = {};
  if (!Number.isInteger(count) || count < 1 || count > MAX_MAPS) throw fail(400, 'A page can have 1 to ' + MAX_MAPS + ' maps.');
  const own = src ? structure(src).maps : [];
  pageMaps({ count }, own).forEach(m => { const n = text((what.names || {})[m.key]).slice(0, 40); if (n && n !== m.name) names[m.key] = n; });
  let name = tab, page = { count, names };
  if (!src) {
    name = text(what.name).slice(0, 50);
    if (!name || name === '__proto__') throw fail(400, 'Give the page a name.');
    if (/^(roster|dynamic comments)$/i.test(name) || now.some(s => s.name !== tab && s.name.toLowerCase() === name.toLowerCase())) throw fail(400, 'There is already a page called ' + name + '.');
    page = { custom: true, count, names, teams: cleanTeams(what.teams) };
  }
  const plain = src && count === own.length && !Object.keys(names).length;   // back to exactly the sheet
  save(next => {
    const pages = Object.assign({}, saved.pages[book]);
    if (tab) delete pages[tab];
    if (!plain) pages[name] = page;
    next.pages = Object.assign({}, saved.pages, { [book]: pages });
    const b = next.books[book];
    if (was && was.custom && b && b[tab]) {
      // Squads were chosen by hand here, so a squad swapped for another must not inherit its scores (see carryNames).
      const before = structure(now.find(s => s.name === tab)), after = structure(customSheet(name, page, data.sheets)), recs = {};
      Object.keys(b[tab]).forEach(k => { recs[k] = Object.assign({}, current(b[tab][k], before), { squads: after.teams.map(t => t.name) }); after.teams.forEach(t => { recs[k].players[t.name] = recs[k].players[t.name] || t.players; }); });
      delete b[tab]; b[name] = recs;
    } else if (!tab && b) delete b[name];               // leftovers of a page or tab that had this name
  });
  broadcast({ type: 'pages', rev: saved.rev });
  return { tab: name };
}
function deletePage(book, tab) {
  const page = pageOf(book, tab);
  if (!page || !page.custom) throw fail(400, 'Only pages made here can be deleted.');
  save(next => {
    const pages = Object.assign({}, saved.pages[book]); delete pages[tab];
    next.pages = Object.assign({}, saved.pages, { [book]: pages });
    if (next.books[book]) delete next.books[book][tab];
  });
  broadcast({ type: 'pages', rev: saved.rev });
  return {};
}
// What overlays read while the source is 'live'.
function sheetsWithScores(book, data) { return layered(book, data).map(s => applyToSheet(book, s)); }

/* ── the Roster tab ── */
// Kills typed here for a player under any of these names (all maps of the tab).
function hasKills(book, tab, names) {
  const maps = (saved.books[book] || {})[tab] || {};
  return Object.keys(maps).some(m => Object.keys(maps[m].teams).some(t => names.some(n => (maps[m].teams[t].k || {})[n] > 0)));
}
// Stores every map under the names shown right now. lib/ignEditor.js calls it before and after each change, so carryNames only
// ever has one change to follow and a rename plus an added player cannot lose a score.
function settle(book, data) {
  const next = JSON.parse(JSON.stringify(saved.books[book] || {}));
  layered(book, data).forEach(sheet => {
    const maps = next[sheet.name], st = structure(sheet);
    if (maps) Object.keys(maps).forEach(m => { maps[m] = current(maps[m], st); });
  });
  if (JSON.stringify(next) !== JSON.stringify(saved.books[book] || {})) save(n => { n.books[book] = next; });
}
// A squad picked for a match page is found by its name.
function renameSquad(book, from, to) {
  const pages = saved.pages[book] || {}, out = {}; let changed = false;
  Object.keys(pages).forEach(n => {
    const p = pages[n]; out[n] = p;
    if (!p.custom || !p.teams.some(t => t.from && t.name === from) || p.teams.some(t => t.name === to)) return;
    changed = true; out[n] = Object.assign({}, p, { teams: p.teams.map(t => (t.from && t.name === from ? Object.assign({}, t, { name: to }) : t)) });
  });
  if (changed) save(n => { n.pages = Object.assign({}, saved.pages, { [book]: out }); });
}
const rosterChanged = () => broadcast({ type: 'pages', rev: saved.rev });

/* ── source ── */
function getSource() { return source; }
function setSource(next) {
  if (SOURCES.indexOf(next) === -1) throw fail(400, 'Unknown tally source.');
  if (next !== source) {
    try { writeJson(SOURCE_FILE, { source: next }); } catch (e) { throw fail(500, 'The server could not save this.'); }
    source = next;
    console.log('[liveTally] Overlays now read scores from: ' + (source === 'live' ? 'Tally (Experimental)' : 'Google Sheet'));
  }
  broadcast({ type: 'source', source });
  return source;
}

/* ── squads cache: with this tally on air, a restart while Google can't be reached must not empty every overlay ── */
let squadsAt = 0;
function rememberSquads(book, result) {
  if (Date.now() - squadsAt < 60000 || !result.sheets.length) return;
  squadsAt = Date.now();
  try { writeJson(SQUADS_FILE, { book, at: squadsAt, sheets: result.sheets, rosterRows: result.rosterRows, commentRows: result.commentRows }); } catch (e) {}
}
function recallSquads(book) {
  const s = source === 'live' ? readJson(SQUADS_FILE) : null;
  return s && s.book === book && Array.isArray(s.sheets) ? s : null;
}

module.exports = { boot, rev: () => saved.rev, view, sheetsWithScores, edit, mapAction, setPage, deletePage, hasKills, settle, renameSquad, rosterChanged, getSource, setSource, rememberSquads, recallSquads };
