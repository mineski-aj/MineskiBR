// lib/ignEditor.js — "Edit IGN" tab (html/ign-editor.html; routes in routes/ignEditor.js). Community Gladiators only.
// Changes a player's IGN everywhere it is used, live, without a server restart:
//   MP 5v5  projects/<id>/mp5v5_extra_teams.json ("renames" for teams on the Google Sheet, "teams" for the ones that are not)
//   MP 1v1  mp1v1_players.json, bracket.json, champion.json
//   both    Match Board (sides, lineups, today's matches), map_mvp.json, mvp_stats.json, champion.json, photos
// The Google Sheet itself is never changed. BR names come straight from the tally tabs, so a person changes them on the
// sheet: Save only notes the change (ign_pending.json) and says which cell to change; the moment the sheet shows the new
// name, the photo and the saved Map MVP / Champion picks follow (see "BR" below).
// Everything it needs from the main server goes over HTTP, so this also runs in its own small process
// (Tools/ign-editor-server.js) next to a main server that was started before this file existed.
const fs = require('fs');
const path = require('path');
const projects = require('./projects');

const ROOT = path.join(__dirname, '..');
const PHOTOS = path.join(ROOT, 'photos'), HIRES = path.join(ROOT, 'hires');
const REPLACED = '_replaced'; /* photos/_replaced/<pose>/<team>/ : photos taken out of use, never deleted */
const MODES = { '5v5': 'MP 5v5', MP1V1: 'MP 1v1' };
const MAIN = process.env.MINESKI_URL || 'http://127.0.0.1:' + require('./config').PORT;

const text = v => String(v == null ? '' : v).trim();
const same = (a, b) => text(a).normalize('NFC').toLowerCase() === text(b).normalize('NFC').toLowerCase();
const err = (status, message) => Object.assign(new Error(message), { status });
const file = f => projects.getProjectScopedFilePath(f);
const readJson = f => { try { return JSON.parse(fs.readFileSync(file(f), 'utf8')) || {}; } catch (e) { if (e.code === 'ENOENT') return null; throw err(500, f + ' could not be read. Nothing was changed.'); } };
const isActive = () => projects.getActiveProject() === 'community-gladiators';

async function main(url, body) {
  let r;
  try {
    r = await fetch(MAIN + url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  } catch { throw err(502, 'The main server did not answer. Nothing was changed.'); }
  if (!r.ok) throw err(502, 'The main server refused the change (' + r.status + '). Nothing was changed.');
  return r.json();
}
function password() { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')).dashboard_password || ''; } catch { return ''; } }

/* ── lists ── */
function teams5v5(rows) {
  rows = rows || [];
  const hdr = (rows[0] || []).map(text), col = hdr.findIndex(h => /^mp\s*5\s*v\s*5/i.test(h)), cols = [];
  if (col < 0) return [];
  for (let k = col + 1; k < hdr.length && hdr[k] && hdr[k] !== '#'; k++) if (/^(player\s*\d+|substitute)$/i.test(hdr[k])) cols.push(k);
  return rows.slice(1).filter(r => text(r[col])).map(r => ({ team: text(r[col]), players: cols.map(k => text(r[k])).filter(p => p && !/^(none|n\/a)$/i.test(p)) }));
}
const renamesOf = (cfg, team) => { const k = Object.keys((cfg && cfg.renames) || {}).find(t => same(t, team)); return k ? cfg.renames[k] : {}; };
const list = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const childDir = (dir, name) => { const d = list(dir).find(x => x.isDirectory() && same(x.name, name)); return d ? path.join(dir, d.name) : null; };
const png = (dir, ign) => { const f = dir && list(dir).find(x => x.isFile() && same(x.name, ign + '.png')); return f ? path.join(dir, f.name) : null; };
const photoUrl = f => f ? '/' + path.relative(ROOT, f).split(path.sep).map(encodeURIComponent).join('/') + '?v=' + Math.round(fs.statSync(f).mtimeMs) : null;

async function view() {
  if (!isActive()) return { enabled: false };
  const [ext, ms] = await Promise.all([main('/tally/external'), main('/match/state')]);
  const cfg = readJson('mp5v5_extra_teams.json') || {}, solo = readJson('mp1v1_players.json') || {};
  const mode = String(ms.mode || '5v5').toUpperCase() === 'MP1V1' ? 'MP1V1' : /^BR/i.test(ms.mode || '') ? 'BR' : '5v5';
  const front = path.join(PHOTOS, 'FRONT');
  const live = mode === 'BR' ? [] : [ms.home, ms.away].map(t => text(t && (t.name || t.teamId)));
  const groups = teams5v5(ext.rosterRows).map(t => {
    const map = renamesOf(cfg, t.team), dir = childDir(front, t.team);
    return { mode: '5v5', team: t.team, live: mode === '5v5' && live.some(n => same(n, t.team)),
      players: t.players.map(ign => ({ ign, was: Object.keys(map).find(k => map[k] === ign) || '', photo: photoUrl(png(dir, ign)) })) };
  });
  const players = Array.isArray(solo.players) ? solo.players : [];
  groups.push({ mode: 'MP1V1', team: '', live: mode === 'MP1V1',
    players: players.map(p => ({ ign: text(p.name), was: '', live: mode === 'MP1V1' && live.some(n => same(n, p.name)), photo: photoUrl(png(path.join(front, 'SOLO'), text(p.name))) })) });
  groups.push(...brGroups(ext, ms, mode, front));
  return { enabled: true, br: true, groups, modes: MODES, sheetUrl: ext.sourceUrl || '', done: brDone.filter(d => Date.now() - d.at < 60000) };
}

/* ── photos ── */
/* Plans the moves for one player's photo in one folder. A photo already saved under the new name (in the folder, or put
   aside by an earlier change) is the one that gets used; the old name's photo is then put aside instead of overwriting it. */
function planPhotos(root, team, from, to) {
  const moves = [];
  let kept = false;
  list(root).filter(d => d.isDirectory() && d.name !== REPLACED).forEach(pose => {
    const dir = childDir(path.join(root, pose.name), team);
    if (!dir) return;
    const aside = path.join(root, REPLACED, pose.name, path.basename(dir));
    ['', '_2', '_3', '_4'].forEach(n => {
      const old = png(dir, from + n), dest = path.join(dir, to + n + '.png');
      if (same(from, to)) { if (old) moves.push([old, dest]); return; }
      const ready = png(dir, to + n), stored = ready ? null : png(aside, to + n);
      if (old) moves.push([old, ready || stored ? path.join(aside, path.basename(old)) : dest]);
      if (stored) moves.push([stored, dest]);
      if (!n && pose.name === 'FRONT' && old && (ready || stored)) kept = true;
    });
  });
  return { moves, kept };
}
function move(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  /* never overwrite: an older photo put aside under the same name keeps its place */
  if (from.toLowerCase() !== to.toLowerCase() && fs.existsSync(to)) to = to.replace(/\.png$/i, '') + ' (' + Date.now() + ').png';
  fs.renameSync(from, to);
  return [from, to];
}

/* ── rename ── */
let queue = Promise.resolve();
const rename = b => (queue = queue.catch(() => {}).then(() => (b && b.mode === 'BR' ? brNote(b) : doRename(b || {})))); /* one at a time */

async function doRename(b) {
  if (!isActive()) throw err(409, 'Community Gladiators is not the active project.');
  const mode = b.mode, from = text(b.from), to = text(b.to).normalize('NFC'), solo = mode === 'MP1V1';
  if (!Object.prototype.hasOwnProperty.call(MODES, mode)) throw err(400, 'Unknown game mode.');
  if (!to) throw err(400, 'Type the new IGN.');
  if (to.length > 40) throw err(400, 'The IGN is too long (40 characters at most).');
  if (/[\\/:*?"<>|\x00-\x1f]/.test(to) || /\.$/.test(to)) throw err(400, 'These cannot be used, because the photo file has the same name: \\ / : * ? " < > | or a dot at the end.');
  if (/^(none|n\/a)$/i.test(to)) throw err(400, 'That name means "no player" on the sheet.');
  if (from === to) throw err(400, 'That is already the IGN.');

  const [ext, ms] = await Promise.all([main('/tally/external'), main('/match/state')]);
  const writes = {}, edit = f => writes[f] || (writes[f] = readJson(f) || {});
  const swap = n => (text(n) === from ? to : n);
  let team = 'SOLO';

  if (!solo) {
    const t = teams5v5(ext.rosterRows).find(x => same(x.team, b.team));
    if (!t || !t.players.includes(from)) throw err(409, from + ' is not on that team anymore. The list was refreshed.');
    if (t.players.some(p => p !== from && same(p, to))) throw err(409, t.team + ' already has a player named ' + to + '.');
    team = t.team;
    const cfg = edit('mp5v5_extra_teams.json');
    (cfg.teams || []).filter(x => same(x.name, team)).forEach(x => { x.players = (x.players || []).map(swap); });
    cfg.renames = cfg.renames || {};
    const key = Object.keys(cfg.renames).find(k => same(k, team)) || team, map = cfg.renames[key] = cfg.renames[key] || {};
    /* changed before: keep the sheet's name as the key, so the sheet still matches */
    const src = Object.keys(map).filter(k => map[k] === from);
    if (!src.length) src.push(from);
    src.forEach(k => { if (k === to) delete map[k]; else map[k] = to; });
    if (!Object.keys(map).length) delete cfg.renames[key];
  } else {
    const f = edit('mp1v1_players.json'), all = Array.isArray(f.players) ? f.players : [];
    const p = all.find(x => text(x.name) === from);
    if (!p) throw err(409, from + ' is not on the MP 1v1 list anymore. The list was refreshed.');
    if (all.some(x => x !== p && same(x.name, to))) throw err(409, to + ' is already on the MP 1v1 list.');
    p.name = to;
    const br = edit('bracket.json').MP1V1;
    ['r1', 'sf', 'f', 'third'].forEach(r => ((br && br[r]) || []).forEach(m => ['a', 'b'].forEach(s => {
      if (!m[s] || text(m[s].team) !== from) return;
      m[s].team = to; m[s].tag = swap(m[s].tag);
    })));
  }

  const inTeam = t => solo || same(t, team);
  const pick = edit('map_mvp.json')[mode];
  if (pick && inTeam(pick.team)) { pick.player = swap(pick.player); if (solo) pick.team = swap(pick.team); }

  const champ = edit('champion.json')[mode];
  if (champ && solo) champ.name = swap(champ.name);
  if (champ && inTeam(champ.name) && Array.isArray(champ.hidden)) champ.hidden = champ.hidden.map(h => same(h, from) ? to : h);

  const st = edit('mvp_stats.json')[mode];
  if (st) {
    /* 1v1 match ids are made of the two IGNs, sorted ("A | B#1") */
    const id = m => solo ? m.split(' | ').map(swap).sort().join(' | ') : m;
    const games = {};
    Object.keys(st.games || {}).forEach(k => {
      const g = st.games[k], i = k.lastIndexOf('#');
      if (inTeam(g.team)) { g.player = swap(g.player); if (solo) g.team = swap(g.team); }
      games[id(k.slice(0, i)) + k.slice(i)] = g;
    });
    st.games = games;
    if (st.active) st.active.match = id(st.active.match);
  }

  /* Match Board */
  const liveSolo = String(ms.mode || '').toUpperCase() === 'MP1V1', patch = {};
  if (solo === liveSolo) ['home', 'away'].forEach(s => {
    const t = ms[s];
    if (!t || (!solo && !same(t.name || t.teamId, team))) return;
    const p = {};
    if ((t.lineup || []).some(x => x && text(x.ign) === from)) p.lineup = t.lineup.map(x => x && text(x.ign) === from ? Object.assign({}, x, { ign: to }) : x);
    if (solo) ['name', 'teamId', 'short'].forEach(k => { if (text(t[k]) === from) p[k] = to; });
    if (Object.keys(p).length) patch[s] = p;
  });
  if (solo) {
    const fix = arr => arr.map(m => { const o = Object.assign({}, m); ['team1Id', 'team1Name', 'team1Short', 'team2Id', 'team2Name', 'team2Short'].forEach(k => { if (k in o) o[k] = swap(o[k]); }); return o; });
    const changed = (a, z) => JSON.stringify(a) !== JSON.stringify(z);
    const by = ms.matchesByMode && ms.matchesByMode.MP1V1;
    if (Array.isArray(by) && changed(by, fix(by))) patch.matchesByMode = { MP1V1: fix(by) };
    if (liveSolo && Array.isArray(ms.todayMatches) && changed(ms.todayMatches, fix(ms.todayMatches))) patch.todayMatches = fix(ms.todayMatches);
  }

  const plans = await commit(team, from, to, writes, patch);
  return { from, to, onBoard: !!(patch.home || patch.away), hasPhoto: !!png(childDir(path.join(PHOTOS, 'FRONT'), team), to), photoKept: plans[0].kept };
}

/* apply; anything that fails puts back what was already done */
async function commit(team, from, to, writes, patch) {
  const plans = [planPhotos(PHOTOS, team, from, to), planPhotos(HIRES, team, from, to)], undo = [];
  try {
    plans.forEach(p => p.moves.forEach(([a, z]) => { const done = move(a, z); undo.push(() => fs.renameSync(done[1], done[0])); }));
    Object.keys(writes).forEach(f => {
      const full = file(f), had = fs.existsSync(full), before = had ? fs.readFileSync(full, 'utf8') : null, after = JSON.stringify(writes[f], null, 2) + '\n';
      if (!had || JSON.stringify(JSON.parse(before)) === JSON.stringify(writes[f])) return;
      undo.push(() => fs.writeFileSync(full, before));
      fs.writeFileSync(full, after);
    });
    if (Object.keys(patch).length) await main('/match/state', Object.assign(patch, password() ? { token: password() } : {}));
  } catch (e) {
    undo.reverse().forEach(u => { try { u(); } catch (x) { console.warn('[ign] undo failed:', x.message); } });
    throw e.status ? e : err(500, 'Could not save: ' + e.message + '. Nothing was changed.');
  }
  return plans;
}

/* ── BR ── */
const PENDING = 'ign_pending.json';
const brDone = []; /* finished changes, shown on the page for a minute */
const photoPart = n => text(n).replace(/[<>:"|?*\\/]/g, ''); /* photo folders and files are stored without these */
const eq = (a, b) => text(a).normalize('NFC') === text(b).normalize('NFC');
const colName = n => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
const pendingList = () => { const p = readJson(PENDING); return Array.isArray(p && p.list) ? p.list : []; };
const savePending = l => fs.writeFileSync(file(PENDING), JSON.stringify({ list: l }, null, 2) + '\n');

/* every BR squad: the names on the Roster tab plus the ones typed straight on a Group / Finals tab, each with its cell */
function brTeams(ext) {
  const rows = ext.rosterRows || [], hdr = (rows[0] || []).map(text), col = hdr.findIndex(h => /^br\s*squad/i.test(h)), teams = [];
  if (col < 0) return teams;
  const cols = [];
  let gcol = -1;
  for (let k = col + 1; k < hdr.length && hdr[k] && hdr[k] !== '#'; k++) { if (/^(player\s*\d+|substitute)$/i.test(hdr[k])) cols.push(k); if (/^group$/i.test(hdr[k])) gcol = k; }
  rows.forEach((r, y) => {
    if (!y || !text(r[col])) return;
    teams.push({ team: text(r[col]), group: gcol < 0 ? '' : text(r[gcol]),
      names: cols.filter(k => text(r[k]) && !/^(none|n\/a)$/i.test(text(r[k]))).map(k => ({ ign: text(r[k]), cell: 'Roster ' + colName(k) + (y + 1) })) });
  });
  (ext.sheets || []).forEach(sh => {
    let at = 0, sq = -1, ig = -1, cur = null;
    (sh.headerGroups || []).forEach(h => { if (h.label === 'Squad') sq = at; if (h.label === 'Members IGN') ig = at; at += h.span; });
    if (sq < 0 || ig < 0) return;
    (sh.dataRows || []).forEach((r, y) => {
      if (text(r[sq])) cur = teams.find(t => same(t.team, r[sq])) || null;
      const n = text(r[ig]);
      /* a name that is on the Roster row too follows that cell */
      if (cur && n && !cur.names.some(x => eq(x.ign, n) && /^Roster /.test(x.cell))) cur.names.push({ ign: n, cell: sh.name + ' ' + colName(ig) + (y + 3) });
    });
  });
  return teams;
}
/* the same player on the BR Solo list: a separate cell on the sheet */
function soloCells(ext, ign) {
  const rows = ext.rosterRows || [], col = (rows[0] || []).findIndex(h => /^br\s*solo/i.test(text(h)));
  return col < 0 ? [] : rows.map((r, y) => (y && eq(r[col], ign) ? 'Roster ' + colName(col) + (y + 1) : '')).filter(Boolean);
}
const cellsOf = (t, ign) => t.names.filter(x => eq(x.ign, ign)).map(x => x.cell);

function brGroups(ext, ms, mode, front) {
  const pend = pendingList(), stage = /([A-D])\s*$/i.exec(text(ms.stage));
  return brTeams(ext).map(t => {
    const dir = childDir(front, photoPart(t.team)), seen = [];
    t.names.forEach(x => { if (!seen.some(n => eq(n, x.ign))) seen.push(x.ign); });
    return { mode: 'BR', team: t.team, group: t.group, live: mode === 'BR' && !!stage && /^groupstage/i.test(text(ms.stage)) && stage[1].toUpperCase() === t.group.toUpperCase(),
      players: seen.map(ign => ({ ign, was: '', photo: photoUrl(png(dir, photoPart(ign))) })),
      pending: pend.filter(p => same(p.team, t.team)).map(p => ({ from: p.from, to: p.to, cells: cellsOf(t, p.from), was: p.cells || [], solo: soloCells(ext, p.from), error: p.error || '' })) };
  });
}

async function brNote(b) {
  if (!isActive()) throw err(409, 'Community Gladiators is not the active project.');
  const from = text(b.from), list = pendingList();
  if (b.cancel) { savePending(list.filter(p => !(same(p.team, b.team) && eq(p.from, from)))); return { cancelled: true }; }
  const to = text(b.to).normalize('NFC');
  if (!to) throw err(400, 'Type the new IGN.');
  if (to.length > 40) throw err(400, 'The IGN is too long (40 characters at most).');
  if (!photoPart(to) || /\.$/.test(to) || /[\x00-\x1f]/.test(to)) throw err(400, 'That IGN cannot be used as a photo name.');
  if (eq(from, to)) throw err(400, 'That is already the IGN.');
  const ext = await main('/tally/external');
  const t = brTeams(ext).find(x => same(x.team, b.team));
  if (!t || !cellsOf(t, from).length) throw err(409, from + ' is not on that squad anymore. The list was refreshed.');
  if (t.names.some(x => !eq(x.ign, from) && same(photoPart(x.ign), photoPart(to)))) throw err(409, t.team + ' already has a player named ' + to + '.');
  const rest = list.filter(p => !(same(p.team, t.team) && eq(p.from, from)));
  if (rest.some(p => same(p.team, t.team) && same(p.to, to))) throw err(409, 'Another player of that squad is already being changed to ' + to + '.');
  savePending(rest.concat({ team: t.team, from, to, cells: cellsOf(t, from) }));
  return { from, to, pending: true };
}

/* the sheet shows the new name: photo and saved picks follow */
async function brApply(p, ext, real) {
  const writes = {}, edit = f => writes[f] || (writes[f] = readJson(f) || {}), a = photoPart(p.from), z = photoPart(real);
  const mvp = edit('map_mvp.json'), champ = edit('champion.json');
  if (mvp.BR && same(mvp.BR.team, p.team) && eq(mvp.BR.player, p.from)) mvp.BR.player = real;
  if (champ.BR && same(champ.BR.name, p.team) && Array.isArray(champ.BR.hidden)) champ.BR.hidden = champ.BR.hidden.map(h => (same(h, a) ? z : h));
  const solo = soloCells(ext, p.from);
  if (!solo.length) {
    if (mvp.BRSOLO && eq(mvp.BRSOLO.player, p.from)) { mvp.BRSOLO.player = real; if (eq(mvp.BRSOLO.team, p.from)) mvp.BRSOLO.team = real; }
    if (champ.BRSOLO && eq(champ.BRSOLO.name, p.from)) champ.BRSOLO.name = real;
  }
  const plans = await commit(photoPart(p.team), a, z, writes, {});
  brDone.push({ at: Date.now(), team: p.team, from: p.from, to: real, solo, photoKept: plans[0].kept, hasPhoto: !!png(childDir(path.join(PHOTOS, 'FRONT'), photoPart(p.team)), z) });
}
async function brStep() {
  if (!isActive() || !pendingList().length) return;
  const ext = await main('/tally/external'), teams = brTeams(ext);
  for (const p of pendingList()) {
    const t = teams.find(x => same(x.team, p.team)), hit = t && t.names.find(x => eq(x.ign, p.to));
    if (!hit || cellsOf(t, p.from).length) continue;
    let error = '';
    try { await brApply(p, ext, hit.ign); } catch (e) { error = e.message; }
    if (error && error === p.error) continue;
    savePending(pendingList().map(q => (same(q.team, p.team) && eq(q.from, p.from) ? (error ? Object.assign(q, { error }) : null) : q)).filter(Boolean));
  }
}
let stepping = false;
setInterval(() => {
  if (stepping) return;
  stepping = true;
  queue = queue.catch(() => {}).then(brStep).catch(() => {}).then(() => { stepping = false; });
}, 1500).unref();

module.exports = { view, rename };
