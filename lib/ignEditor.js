// lib/ignEditor.js — "Roster" tab (html/roster.html; routes in routes/ignEditor.js). Community Gladiators only.
// Teams, logos and players, changed live and without a server restart. The Google Sheet itself is never changed:
//   BR, MP 5v5  projects/<id>/roster_changes.json, laid over the sheet by lib/rosterLayer.js
//               (mp5v5_extra_teams.json stays the base list of MP 5v5 teams)
//   MP 1v1      mp1v1_players.json, bracket.json, champion.json
//   BR Solo     shown only, for the photo check
// A new team name or IGN also moves the photos and the logo, and follows into everything saved under the old name: Match
// Board, hand-entered scores, map_mvp, mvp_stats, champion, bracket, H2H picks, eliminated list and the L3 lists.
const fs = require('fs');
const path = require('path');
const projects = require('./projects');
const rosterLayer = require('./rosterLayer');

const ROOT = path.join(__dirname, '..');
const PHOTOS = path.join(ROOT, 'photos'), HIRES = path.join(ROOT, 'hires'), LOGOS = path.join(ROOT, 'logos');
const REPLACED = '_replaced'; /* photos/_replaced/<pose>/<team>/ and logos/_replaced/ : taken out of use, never deleted */
const MODES = { '5v5': 'MP 5v5', MP1V1: 'MP 1v1', BR: 'BR' };
const MAX_PLAYERS = { BR: 5, '5v5': 6 }; /* player columns on the sheet's Roster tab */
const MAIN = process.env.MINESKI_URL || 'http://127.0.0.1:' + require('./config').PORT;

const text = v => String(v == null ? '' : v).trim();
const same = (a, b) => text(a).normalize('NFC').toLowerCase() === text(b).normalize('NFC').toLowerCase();
const err = (status, message) => Object.assign(new Error(message), { status });
const file = f => projects.getProjectScopedFilePath(f);
const readJson = f => { try { return JSON.parse(fs.readFileSync(file(f), 'utf8')) || {}; } catch (e) { if (e.code === 'ENOENT') return null; throw err(500, f + ' could not be read. Nothing was changed.'); } };
const isActive = () => projects.getActiveKind() === 'community-gladiators';

async function main(url, body) {
  let r;
  try {
    r = await fetch(MAIN + url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  } catch { throw err(502, 'The main server did not answer. Nothing was changed.'); }
  if (!r.ok) throw err(502, 'The main server refused the change (' + r.status + '). Nothing was changed.');
  return r.json();
}
function password() { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')).dashboard_password || ''; } catch { return ''; } }

const eq = (a, b) => text(a).normalize('NFC') === text(b).normalize('NFC');
const photoPart = n => text(n).replace(/[<>:"|?*\\/]/g, ''); /* photo folders, photos and logos are stored without these */
const colName = n => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };

/* ── lists ── */
function teams5v5(rows) {
  rows = rows || [];
  const hdr = (rows[0] || []).map(text), col = hdr.findIndex(h => /^mp\s*5\s*v\s*5/i.test(h)), cols = [];
  if (col < 0) return [];
  for (let k = col + 1; k < hdr.length && hdr[k] && hdr[k] !== '#'; k++) if (/^(player\s*\d+|substitute)$/i.test(hdr[k])) cols.push(k);
  const reg = hdr.findIndex((h, k) => k > col && /^region$/i.test(h));
  return rows.slice(1).filter(r => text(r[col])).map(r => ({ team: text(r[col]), region: reg < 0 ? '' : text(r[reg]), players: cols.map(k => text(r[k])).filter(p => p && !/^(none|n\/a)$/i.test(p)) }));
}
const renamesOf = (cfg, team) => { const k = Object.keys((cfg && cfg.renames) || {}).find(t => same(t, team)); return k ? cfg.renames[k] : {}; };
const list = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const childDir = (dir, name) => { const d = list(dir).find(x => x.isDirectory() && same(x.name, name)); return d ? path.join(dir, d.name) : null; };
const png = (dir, ign) => { const f = dir && list(dir).find(x => x.isFile() && same(x.name, ign + '.png')); return f ? path.join(dir, f.name) : null; };
const photoUrl = f => f ? '/' + path.relative(ROOT, f).split(path.sep).map(encodeURIComponent).join('/') + '?v=' + Math.round(fs.statSync(f).mtimeMs) : null;

/* every BR squad: the names on the Roster tab plus the ones typed straight on a Group / Finals tab, each with its cell */
function brTeams(ext) {
  const rows = ext.rosterRows || [], hdr = (rows[0] || []).map(text), col = hdr.findIndex(h => /^br\s*squad/i.test(h)), teams = [];
  if (col < 0) return teams;
  const cols = [];
  let gcol = -1, rcol = -1;
  for (let k = col + 1; k < hdr.length && hdr[k] && hdr[k] !== '#'; k++) { if (/^(player\s*\d+|substitute)$/i.test(hdr[k])) cols.push(k); if (/^group$/i.test(hdr[k])) gcol = k; if (/^region$/i.test(hdr[k])) rcol = k; }
  rows.forEach((r, y) => {
    if (!y || !text(r[col])) return;
    teams.push({ team: text(r[col]), region: rcol < 0 ? '' : text(r[rcol]), group: gcol < 0 ? '' : text(r[gcol]),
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
const logoUrl = team => photoUrl(png(LOGOS, photoPart(team)));

async function view() {
  if (!isActive()) return { enabled: false };
  const [ext, ms] = await Promise.all([main('/tally/external'), main('/match/state')]);
  const cfg = readJson('mp5v5_extra_teams.json') || {}, solo = readJson('mp1v1_players.json') || {}, ch = readJson(rosterLayer.FILE) || {};
  const mode = String(ms.mode || '5v5').toUpperCase() === 'MP1V1' ? 'MP1V1' : /^BR/i.test(ms.mode || '') ? 'BR' : '5v5';
  const front = path.join(PHOTOS, 'FRONT');
  const live = mode === 'BR' ? [] : [ms.home, ms.away].map(t => text(t && (t.name || t.teamId)));
  const stage = /^groupstage/i.test(text(ms.stage)) ? (/([A-D])\s*$/i.exec(text(ms.stage)) || [])[1] : '';
  /* what the page shows about one team's changes */
  const card = (m, team, igns, more) => {
    const { added, key, c } = ref(ch, m, team), dir = childDir(front, photoPart(team)), old = m === '5v5' ? renamesOf(cfg, key || team) : {};
    const was = ign => (c && Object.keys(c.renames).find(k => c.renames[k] === ign)) || Object.keys(old).find(k => old[k] === ign) || '';
    const gone = c ? c.remove.map(r => c.renames[r] || r).filter((n, i, a) => a.indexOf(n) === i && !igns.some(x => eq(x, n))) : [];
    /* taken off the roster, but still on a tally tab because of their kills */
    const kept = c ? igns.filter(n => c.remove.some(r => eq(c.renames[r] || r, n))) : [];
    return Object.assign({ mode: m, team, added: !!added, was: key && !eq(key, team) ? key : '', logo: logoUrl(team), removed: gone.concat(kept),
      players: igns.filter(n => !kept.includes(n)).map(ign => ({ ign, was: was(ign), added: !!(c && c.add.some(a => eq(a, ign))), photo: photoUrl(png(dir, photoPart(ign))) })) }, more);
  };
  const groups = teams5v5(ext.rosterRows).map(t => card('5v5', t.team, t.players, { region: t.region, live: mode === '5v5' && live.some(n => same(n, t.team)) }));
  groups.push({ mode: 'MP1V1', team: '', live: mode === 'MP1V1', removed: [],
    players: (Array.isArray(solo.players) ? solo.players : []).map(p => ({ ign: text(p.name), was: '', live: mode === 'MP1V1' && live.some(n => same(n, p.name)), photo: photoUrl(png(path.join(front, 'SOLO'), text(p.name))) })) });
  brTeams(ext).forEach(t => {
    const igns = [];
    t.names.forEach(x => { if (!igns.some(n => eq(n, x.ign))) igns.push(x.ign); });
    groups.push(card('BR', t.team, igns, { region: t.region, group: t.group, onRoster: t.names.filter(x => /^Roster /.test(x.cell)).map(x => x.ign), live: mode === 'BR' && !!stage && stage.toUpperCase() === t.group.toUpperCase() }));
  });
  groups.push(brSoloGroup(ext, front));
  return { enabled: true, br: true, roster: true, groups, modes: MODES, tabs: (ext.sheets || []).map(s => s.name).filter(n => /^group /i.test(n)) };
}

/* BR Solo: shown for the photo check only (photos/FRONT/SOLO), the names are changed on the sheet. The players of the Solo
   tally tabs, or the whole Roster list while there is no such tab. */
function brSoloGroup(ext, front) {
  const names = [], add = n => { n = text(n); if (n && !/^(none|n\/a)$/i.test(n) && !names.some(x => eq(x, n))) names.push(n); };
  (ext.sheets || []).filter(sh => /solo/i.test(sh.name)).forEach(sh => {
    let at = 0, ig = -1;
    (sh.headerGroups || []).forEach(h => { if (h.label === 'Members IGN') ig = at; at += h.span; });
    if (ig >= 0) (sh.dataRows || []).forEach(r => add(r[ig]));
  });
  if (!names.length) {
    const rows = ext.rosterRows || [], col = (rows[0] || []).findIndex(h => /^br\s*solo/i.test(text(h)));
    if (col >= 0) rows.slice(1).forEach(r => add(r[col]));
  }
  const dir = path.join(front, 'SOLO');
  return { mode: 'BRSOLO', team: '', live: false, readOnly: true, players: names.map(ign => ({ ign, was: '', photo: photoUrl(png(dir, photoPart(ign))) })) };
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

/* A renamed team: its photo folder in every pose, and its logo. Files already saved under the new name are the ones that get
   used; the old ones are then put aside. copy = another game mode still has a team with the old name. */
function planTeam(from, to, copy) {
  const moves = [], a = photoPart(from), z = photoPart(to);
  let logoKept = false;
  if (a === z) return { moves, logoKept };
  const add = (x, y) => moves.push([x, y, copy]);
  [PHOTOS, HIRES].forEach(root => {
    const poses = list(root).filter(d => d.isDirectory() && d.name !== REPLACED).map(d => d.name);
    poses.concat(list(path.join(root, REPLACED)).filter(d => d.isDirectory()).map(d => path.join(REPLACED, d.name))).forEach(pose => {
      const dir = childDir(path.join(root, pose), a), dest = childDir(path.join(root, pose), z);
      if (!dir) return;
      if (!dest || dest === dir) { add(dir, path.join(root, pose, z)); return; }
      const aside = pose.startsWith(REPLACED) ? path.join(root, pose, z) : path.join(root, REPLACED, pose, z);
      list(dir).filter(f => f.isFile() && /\.png$/i.test(f.name)).forEach(f => add(path.join(dir, f.name), path.join(png(dest, f.name.slice(0, -4)) ? aside : dest, f.name)));
    });
  });
  const logo = png(LOGOS, a), ready = png(LOGOS, z);
  if (logo && ready && ready !== logo) { logoKept = true; if (!copy) add(logo, path.join(LOGOS, REPLACED, path.basename(logo))); }
  else if (logo) add(logo, path.join(LOGOS, z + '.png'));
  return { moves, logoKept };
}

/* ── saving ── */
/* Does everything or nothing: when a step fails, the ones before it are put back. moves = [[from, to, copy?]] */
async function commit(moves, writes, patch) {
  const undo = [];
  try {
    moves.forEach(([a, z, copy]) => {
      if (copy) {
        if (fs.existsSync(z)) return;
        fs.mkdirSync(path.dirname(z), { recursive: true }); fs.cpSync(a, z, { recursive: true });
        undo.push(() => fs.rmSync(z, { recursive: true })); return;
      }
      const done = move(a, z); undo.push(() => fs.renameSync(done[1], done[0]));
    });
    Object.keys(writes).forEach(f => {
      const full = file(f), had = fs.existsSync(full), before = had ? fs.readFileSync(full, 'utf8') : '{}', after = JSON.stringify(writes[f], null, 2) + '\n';
      if (JSON.stringify(JSON.parse(before)) === JSON.stringify(writes[f])) return;
      undo.push(() => (had ? fs.writeFileSync(full, before) : fs.unlinkSync(full)));
      fs.writeFileSync(full + '.tmp', after); fs.renameSync(full + '.tmp', full); /* the layer reads it on every request */
    });
    if (Object.keys(patch).length) await main('/match/state', Object.assign(patch, password() ? { token: password() } : {}));
  } catch (e) {
    undo.reverse().forEach(u => { try { u(); } catch (x) { console.warn('[roster] undo failed:', x.message); } });
    throw e.status ? e : err(500, 'Could not save: ' + e.message + '. Nothing was changed.');
  }
}
/* The hand-entered scores follow the names (lib/liveTally.js), one change at a time. */
async function withScores(work, squad) {
  const ext = require('./externalTally'), live = require('./liveTally'), settle = () => live.settle(ext.getBook(), ext.getSheet());
  settle();
  const out = await work();
  try { if (squad) live.renameSquad(ext.getBook(), squad[0], squad[1]); settle(); live.rosterChanged(); } catch (e) { console.warn('[roster] scores:', e.message); }
  return out;
}

/* one team's entry in roster_changes.json, made when there is none: { added } for a team made here, else { key: name on the sheet, c } */
function ref(ch, mode, team) {
  const sec = ch[mode] = ch[mode] || {};
  sec.teams = sec.teams || {}; sec.added = sec.added || [];
  const added = sec.added.find(t => eq(t.name, team));
  if (added) return { sec, added };
  const key = Object.keys(sec.teams).find(k => eq(sec.teams[k].name || k, team)) || text(team).normalize('NFC');
  return { sec, key, c: sec.teams[key] = Object.assign({ renames: {}, add: [], remove: [] }, sec.teams[key]) };
}
function tidy(ch) { /* leave out what says nothing */
  Object.keys(ch).forEach(m => {
    const s = ch[m];
    Object.keys(s.teams).forEach(k => {
      const c = s.teams[k];
      if (!c.name && !c.region && !Object.keys(c.renames).length && !c.add.length && !c.remove.length) delete s.teams[k];
    });
    if (!Object.keys(s.teams).length && !s.added.length) delete ch[m];
  });
}
/* every name on the sheet that is shown as this IGN */
const sources = (c, ign) => Object.keys(c.renames).filter(k => eq(c.renames[k], ign)).concat(Object.prototype.hasOwnProperty.call(c.renames, ign) || !require('./externalTally').onSheet(ign) ? [] : [ign]);

function checkName(v, what) {
  const n = text(v).normalize('NFC');
  if (!n) throw err(400, 'Type the ' + what + '.');
  if (n.length > 40) throw err(400, 'The ' + what + ' is too long (40 characters at most).');
  if (/[\\/:*?"<>|\x00-\x1f]/.test(n) || /\.$/.test(n)) throw err(400, 'These cannot be used, because the ' + (/team/.test(what) ? 'logo and photo files have' : 'photo file has') + ' the same name: \\ / : * ? " < > | or a dot at the end.');
  if (/^(none|n\/a|solo|__proto__|constructor|_replaced)$/i.test(n)) throw err(400, 'That name cannot be used.');
  return n;
}
const checkRegion = v => { const r = text(v).toUpperCase(); if (r && !/^[A-Z]{2,4}$/.test(r)) throw err(400, 'The country is a code of 2 to 4 letters, like PH.'); return r; };
async function load(mode, team) {
  if (!isActive()) throw err(409, 'Community Gladiators is not the active project.');
  if (!Object.prototype.hasOwnProperty.call(MODES, mode)) throw err(400, 'Unknown game mode.');
  const v = await view(), g = team === undefined ? null : v.groups.find(x => x.mode === mode && same(x.team, team));
  if (team !== undefined && !g) throw err(409, text(team) + ' is not on the roster anymore. The list was refreshed.');
  return { v, g, ch: readJson(rosterLayer.FILE) || {} };
}
const saveChanges = (ch, moves, writes, patch, squad) => { tidy(ch); return withScores(() => commit(moves || [], Object.assign({ [rosterLayer.FILE]: ch }, writes), patch || {}), squad); };

/* ── IGN ── */
async function renamePlayer(b) {
  const mode = b.mode, from = text(b.from), to = checkName(b.to, 'new IGN'), solo = mode === 'MP1V1';
  if (from === to) throw err(400, 'That is already the IGN.');
  const { g, ch } = await load(mode, solo ? '' : b.team), team = solo ? 'SOLO' : g.team;
  if (!g.players.some(p => eq(p.ign, from))) throw err(409, from + ' is not on that team anymore. The list was refreshed.');
  if (g.players.some(p => !eq(p.ign, from) && same(photoPart(p.ign), photoPart(to)))) throw err(409, (solo ? 'The MP 1v1 list' : team) + ' already has a player named ' + to + '.');
  const ms = await main('/match/state');
  const writes = {}, edit = f => writes[f] || (writes[f] = readJson(f) || {}), swap = n => (eq(n, from) ? to : n);
  if (!solo) {
    const { added, c } = ref(ch, mode, team);
    if (added) added.players = added.players.map(swap);
    else if (c.add.some(n => eq(n, from))) c.add = c.add.map(swap);
    else sources(c, from).forEach(k => { if (k === to) delete c.renames[k]; else c.renames[k] = to; });
  } else {
    const f = edit('mp1v1_players.json');
    f.players = (f.players || []).map(x => (eq(x.name, from) ? Object.assign({}, x, { name: to }) : x));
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
  if (champ && inTeam(champ.name) && Array.isArray(champ.hidden)) champ.hidden = champ.hidden.map(h => (same(h, photoPart(from)) ? photoPart(to) : h));

  const st = edit('mvp_stats.json')[mode];
  if (st) {
    /* 1v1 match ids are made of the two IGNs, sorted ("A | B#1") */
    const id = m => solo ? m.split(' | ').map(swap).sort().join(' | ') : m;
    const games = {};
    Object.keys(st.games || {}).forEach(k => {
      const x = st.games[k], i = k.lastIndexOf('#');
      if (inTeam(x.team)) { x.player = swap(x.player); if (solo) x.team = swap(x.team); }
      games[id(k.slice(0, i)) + k.slice(i)] = x;
    });
    st.games = games;
    if (st.active) st.active.match = id(st.active.match);
  }
  if (mode === 'BR') { const h = edit(TOP + 'player_h2h.json'); ['a', 'b'].forEach(s => { if (h[s] && inTeam(h[s].team)) h[s].name = swap(h[s].name); }); }

  /* Match Board */
  const boardMode = String(ms.mode || '5v5').toUpperCase(), patch = {};
  if (mode !== 'BR' && solo === (boardMode === 'MP1V1')) ['home', 'away'].forEach(s => {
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
    if (boardMode === 'MP1V1' && Array.isArray(ms.todayMatches) && changed(ms.todayMatches, fix(ms.todayMatches))) patch.todayMatches = fix(ms.todayMatches);
  }
  const onBoard = !!(patch.home || patch.away), plans = [PHOTOS, HIRES].map(root => planPhotos(root, photoPart(team), photoPart(from), photoPart(to)));
  await saveChanges(ch, plans[0].moves.concat(plans[1].moves), writes, patch);
  return { from, to, onBoard, hasPhoto: !!png(childDir(path.join(PHOTOS, 'FRONT'), photoPart(team)), photoPart(to)), photoKept: plans[0].kept };
}

async function addPlayer(b) {
  const mode = b.mode, solo = mode === 'MP1V1', ign = checkName(b.ign, 'IGN'), { g, ch } = await load(mode, solo ? '' : b.team);
  if (g.players.some(p => same(photoPart(p.ign), photoPart(ign)))) throw err(409, ign + ' is already on this list.');
  if (solo) {
    const f = readJson('mp1v1_players.json') || {};
    f.players = (f.players || []).concat({ name: ign, region: checkRegion(b.region) || 'PH' });
    await commit([], { 'mp1v1_players.json': f }, {});
  } else {
    /* a BR card can also show a name that is only typed on a tally tab: it takes no place on the roster */
    const main = g.onRoster || g.players.map(p => p.ign);
    if (main.length >= MAX_PLAYERS[mode]) throw err(409, 'The roster of ' + g.team + ' is full (' + main.length + '): ' + main.join(', ') + '. Remove one of them first.');
    const { added, c } = ref(ch, mode, g.team), back = c ? c.remove.filter(r => eq(c.renames[r] || r, ign)) : [];
    if (added) added.players.push(ign);
    else if (back.length) c.remove = c.remove.filter(r => !back.includes(r));
    else c.add.push(ign);
    await saveChanges(ch);
  }
  return { ign, hasPhoto: !!png(childDir(path.join(PHOTOS, 'FRONT'), solo ? 'SOLO' : photoPart(g.team)), photoPart(ign)) };
}
async function removePlayer(b) {
  const mode = b.mode, solo = mode === 'MP1V1', ign = text(b.ign), { g, ch } = await load(mode, solo ? '' : b.team);
  if (!g.players.some(p => eq(p.ign, ign))) throw err(409, ign + ' is not on that team anymore. The list was refreshed.');
  if (g.players.length < 2) throw err(409, 'This is the last player. Add the new one first.');
  if (solo) {
    const f = readJson('mp1v1_players.json') || {};
    f.players = (f.players || []).filter(p => !eq(p.name, ign));
    await commit([], { 'mp1v1_players.json': f }, {});
    return { ign };
  }
  const { added, c } = ref(ch, mode, g.team);
  if (added) added.players = added.players.filter(n => !eq(n, ign));
  else if (c.add.some(n => eq(n, ign))) c.add = c.add.filter(n => !eq(n, ign));
  else c.remove = c.remove.concat(sources(c, ign).filter(k => !c.remove.includes(k)));
  await saveChanges(ch);
  return { ign };
}

/* ── teams ── */
const TOP = '../../'; /* files() is the project's folder: these are kept next to server.js */
async function editTeam(b) {
  const mode = b.mode, { v, g, ch } = await load(mode, b.team);
  if (mode === 'MP1V1') throw err(400, 'MP 1v1 has no teams.');
  const from = g.team, to = eq(b.to, from) ? from : checkName(b.to, 'team name'), region = checkRegion(b.region);
  const { added, key, c } = ref(ch, mode, from), writes = {}, patch = {};
  if (region && region !== text(g.region).toUpperCase()) { if (added) added.region = region; else c.region = region; }
  if (to === from) { await saveChanges(ch); return { from, to }; }
  if (v.groups.some(x => x.mode === mode && x !== g && same(photoPart(x.team), photoPart(to)))) throw err(409, 'There is already a team named ' + to + '.');
  if (added) added.name = to; else if (eq(key, to)) delete c.name; else c.name = to;

  /* Everything saved under the old name: the name itself, and match ids made of two names ("A | B#1", "pair:A|B", "cheer:a|b"). */
  const swap = s => {
    if (eq(s, from)) return to;
    if (s.endsWith('-' + from.toLowerCase())) return s.slice(0, -from.length) + to.toLowerCase(); /* a skipped L3 fact, "wins-<team>" */
    if (!s.includes('|')) return s;
    const [, pre, mid, end] = /^([a-z]+:)?([\s\S]*?)(#\d+)?$/.exec(s), parts = mid.split('|').map(text), low = s === s.toLowerCase();
    if (!parts.some(p => eq(p, from) || (low && pre && p === from.toLowerCase()))) return s;
    const now = parts.map(p => (eq(p, from) ? to : low && pre && p === from.toLowerCase() ? to.toLowerCase() : p));
    return (pre || '') + (pre === 'pair:' ? now : now.sort()).join(mid.includes(' | ') ? ' | ' : '|') + (end || '');
  };
  const deep = x => (typeof x === 'string' ? swap(x) : Array.isArray(x) ? x.map(deep) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [swap(k), deep(y)])) : x);
  ['map_mvp.json', 'mvp_stats.json', 'champion.json', 'bracket.json'].forEach(f => { const d = readJson(f); if (d && d[mode]) writes[f] = Object.assign({}, d, { [mode]: deep(d[mode]) }); });
  if (mode === 'BR') {
    ['team_h2h.json', 'player_h2h.json', 'eliminated_teams.json', 'map_mvp_selection.json'].forEach(f => { const d = readJson(TOP + f); if (d) writes[TOP + f] = deep(d); });
  }
  const css = readJson('overlay_styles.json');
  if (css) { ['mp1v1_l3', 'ranking_timer'].forEach(k => { if (css[k]) css[k] = deep(css[k]); }); writes['overlay_styles.json'] = css; }

  const ms = await main('/match/state'), differs = (a, z) => JSON.stringify(a) !== JSON.stringify(z);
  if (mode === '5v5') {
    if (!/^(MP1V1|BR)/i.test(ms.mode || '')) {
      ['home', 'away'].forEach(s => { const p = {}; ['name', 'teamId', 'short'].forEach(k => { if (ms[s] && eq(ms[s][k], from)) p[k] = to; }); if (Object.keys(p).length) patch[s] = p; });
      if (differs(ms.todayMatches, deep(ms.todayMatches))) patch.todayMatches = deep(ms.todayMatches);
    }
    const by = ms.matchesByMode && ms.matchesByMode['5v5'];
    if (by && differs(by, deep(by))) patch.matchesByMode = { '5v5': deep(by) };
  } else ['todayMaps', 'tomorrowMaps'].forEach(k => { if (ms[k] && differs(ms[k], deep(ms[k]))) patch[k] = deep(ms[k]); });

  const plan = planTeam(from, to, v.groups.some(x => x.mode !== mode && x.team && same(photoPart(x.team), photoPart(from))));
  await saveChanges(ch, plan.moves, writes, patch, mode === 'BR' ? [from, to] : null);
  return { from, to, logoKept: plan.logoKept, hasLogo: !!logoUrl(to) };
}
async function addTeam(b) {
  const mode = b.mode, { v, ch } = await load(mode);
  if (!MAX_PLAYERS[mode]) throw err(400, 'Teams can be added in BR and MP 5v5.');
  const name = checkName(b.name, 'team name'), region = checkRegion(b.region), players = [];
  (Array.isArray(b.players) ? b.players : []).map(text).filter(Boolean).forEach(p => {
    const n = checkName(p, 'IGN');
    if (players.some(x => same(photoPart(x), photoPart(n)))) throw err(400, n + ' is in the list twice.');
    players.push(n);
  });
  if (!region) throw err(400, 'Type the country code, like PH.');
  if (!players.length) throw err(400, 'Add at least one player.');
  if (players.length > MAX_PLAYERS[mode]) throw err(400, 'A team can have ' + MAX_PLAYERS[mode] + ' players at most.');
  if (v.groups.some(x => x.mode === mode && same(photoPart(x.team), photoPart(name)))) throw err(409, 'There is already a team named ' + name + '.');
  const tab = text(b.tab);
  if (tab && (mode !== 'BR' || !v.tabs.includes(tab))) throw err(400, 'That tally page no longer exists.');
  ref(ch, mode, name); delete ch[mode].teams[name];
  ch[mode].added.push({ name, region, tab, players });
  await saveChanges(ch);
  return { name, hasLogo: !!logoUrl(name) };
}
async function deleteTeam(b) {
  const { g, ch } = await load(b.mode, b.team), { sec, added } = ref(ch, b.mode, g.team);
  if (!added) throw err(400, 'Only teams added here can be deleted. This one is on the Google Sheet.');
  sec.added = sec.added.filter(t => t !== added);
  await saveChanges(ch);
  return { name: g.team };
}
async function setLogo(b, data) {
  const { g } = await load(b.mode, b.team);
  if (!g.team) throw err(400, 'MP 1v1 has no logos.');
  if (!Buffer.isBuffer(data) || data.length < 100 || data.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n') throw err(400, 'That picture could not be read.');
  const name = photoPart(g.team), old = png(LOGOS, name), dest = old || path.join(LOGOS, name + '.png'), tmp = path.join(LOGOS, '.upload-' + process.pid + '.tmp');
  fs.writeFileSync(tmp, data);
  if (old) move(old, path.join(LOGOS, REPLACED, path.basename(old)));
  fs.renameSync(tmp, dest);
  return { team: g.team };
}

/* one change at a time */
const ACTIONS = { addPlayer, removePlayer, editTeam, addTeam, deleteTeam };
let queue = Promise.resolve();
const next = work => (queue = queue.catch(() => {}).then(work));
const change = b => next(() => (Object.prototype.hasOwnProperty.call(ACTIONS, (b || {}).action) ? ACTIONS[b.action](b) : renamePlayer(b || {})));

module.exports = { view, change, setLogo: (b, data) => next(() => setLogo(b, data)) };
