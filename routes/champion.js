// routes/champion.js — Champion banner (Fullscreen.html "Champion" scene, Community Gladiators only).
// One champion is saved PER MODE ('5v5' | 'MP1V1' | 'BR' | 'BRSOLO') in projects/<id>/champion.json,
// picked in the Dynamic tab. The scene shows the one for the Match Board's current mode.
// Team modes show every photo in photos/FRONT/<team>/ (minus the ones un-ticked in the picker);
// solo modes show one player (photos/FRONT/SOLO/<ign>.png, else the same IGN in any team folder).
const express = require('express');
const fs      = require('fs');
const path    = require('path');
const router  = express.Router();
const state   = require('../lib/state');
const projects = require('../lib/projects');

const PROJECT = 'community-gladiators';
const FILE = 'champion.json';
const PHOTOS = path.join(__dirname, '..', 'photos', 'FRONT');
const MAX_PHOTOS = 8;
const PLACEHOLDER = '/photos/placeholder.png';
const MODES = {
  '5v5':  { solo: false, table: /^mp\s*5\s*v\s*5/i },
  MP1V1:  { solo: true,  table: /^mp\s*1\s*v\s*1/i },
  BR:     { solo: false, table: /^br\s*squad/i },
  BRSOLO: { solo: true,  table: /^br\s*solo/i },
};
const modeOf = q => {
  const m = String(q || '').toUpperCase();
  return m === 'MP1V1' || m === 'BR' || m === 'BRSOLO' ? m : '5v5';
};
const liveMode = () => modeOf(require('../lib/matchState').get().mode);
const isActive = () => projects.getActiveProject() === PROJECT;
/* < > : " | ? * cannot be in a Windows file name, so photo folders/files are stored without them (NRX 4:13 -> NRX 413) */
const same = s => String(s || '').replace(/[<>:"|?*]/g, '').normalize('NFC').trim().toLowerCase();
const readJson = f => { try { return JSON.parse(fs.readFileSync(projects.getProjectScopedFilePath(f), 'utf8')) || {}; } catch { return {}; } };

/* ── who can be picked ── */
function rosterOf(mode) {
  const rows = require('../lib/externalTally').get().rosterRows || [];
  const hdr = (rows[0] || []).map(h => String(h == null ? '' : h).trim());
  const col = hdr.findIndex(h => MODES[mode].table.test(h));
  const out = [];
  if (col < 0) return out;
  const playerCols = [];
  for (let k = col + 1; k < hdr.length && hdr[k] && hdr[k] !== '#'; k++) if (/^(player\s*\d+|substitute)$/i.test(hdr[k])) playerCols.push(k);
  rows.slice(1).forEach(row => {
    const name = String(row[col] == null ? '' : row[col]).trim();
    if (!name || /^(none|n\/a)$/i.test(name) || out.some(t => same(t.name) === same(name))) return;
    out.push({ name, players: playerCols.map(k => String(row[k] == null ? '' : row[k]).trim()).filter(p => p && !/^(none|n\/a)$/i.test(p)) });
  });
  return out;
}
function entries(mode) {
  if (mode === 'MP1V1') { /* finalists file, shared with Match Board and Bracket */
    const f = readJson('mp1v1_players.json').players;
    if (Array.isArray(f) && f.length) return f.map(p => ({ name: String(p.name), players: [] }));
  }
  const list = rosterOf(mode);
  /* teams typed into the bracket that the sheet does not have */
  const bracket = readJson('bracket.json')[mode];
  ['r1', 'sf', 'f'].forEach(r => ((bracket && bracket[r]) || []).forEach(m => ['a', 'b'].forEach(s => {
    const n = String((m[s] && m[s].team) || '').trim();
    if (n && !list.some(t => same(t.name) === same(n))) list.push({ name: n, players: [] });
  })));
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

/* ── photos ── */
function readDir(dir) { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } }
function photo(folder, file) {
  let v = 0;
  try { v = Math.round(fs.statSync(path.join(PHOTOS, folder, file)).mtimeMs); } catch {}
  return { name: file.replace(/\.png$/i, ''), url: '/photos/FRONT/' + encodeURIComponent(folder) + '/' + encodeURIComponent(file) + '?v=' + v };
}
const pngs = folder => readDir(path.join(PHOTOS, folder)).filter(f => f.isFile() && /\.png$/i.test(f.name)).map(f => f.name);
function teamPhotos(team) {
  const dir = readDir(PHOTOS).find(d => d.isDirectory() && same(d.name) === same(team.name));
  if (!dir) return [];
  const files = pngs(dir.name), base = new Set(files.map(f => same(f.replace(/\.png$/i, ''))));
  const order = f => { const i = team.players.findIndex(p => same(p) === same(f.replace(/\.png$/i, ''))); return i < 0 ? 99 : i; };
  return files
    .filter(f => { const m = f.match(/^(.*)_\d\.png$/i); return !(m && base.has(same(m[1]))); }) /* NAME_2.png = alternate pose */
    .sort((a, b) => order(a) - order(b) || a.localeCompare(b))
    .map(f => photo(dir.name, f));
}
function soloPhoto(name) {
  const dirs = readDir(PHOTOS).filter(d => d.isDirectory()).map(d => d.name).sort((a, b) => (b === 'SOLO') - (a === 'SOLO'));
  for (const d of dirs) {
    const f = pngs(d).find(x => same(x.replace(/\.png$/i, '')) === same(name));
    if (f) return [photo(d, f)];
  }
  return [];
}
const photosOf = (mode, team) => MODES[mode].solo ? soloPhoto(team.name) : teamPhotos(team);

/* ── saved pick ── */
function readPick(mode) {
  const p = readJson(FILE)[mode] || {};
  return { name: String(p.name || ''), hidden: Array.isArray(p.hidden) ? p.hidden.map(String) : [], showName: p.showName !== false };
}

/* Picker feed for one mode (default: the Match Board's mode). */
router.get('/api/champion-options', (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isActive()) return res.json({ enabled: false });
  const live = liveMode(), mode = req.query.mode ? modeOf(req.query.mode) : live;
  const pick = readPick(mode), list = entries(mode);
  if (pick.name && !list.some(t => same(t.name) === same(pick.name))) list.push({ name: pick.name, players: [] });
  res.json({
    enabled: true, liveMode: live, mode, solo: MODES[mode].solo, maxPhotos: MAX_PHOTOS, pick,
    entries: list.map(t => ({ name: t.name, photos: photosOf(mode, t) })),
  });
});

router.post('/api/champion-selection', (req, res) => {
  if (!isActive()) return res.status(409).json({ ok: false, error: 'Community Gladiators is not the active project' });
  const b = req.body || {};
  if (!Object.prototype.hasOwnProperty.call(MODES, b.mode)) return res.status(400).json({ ok: false, error: 'unknown mode' });
  const pick = {
    name: String(b.name || '').trim().slice(0, 80),
    hidden: (Array.isArray(b.hidden) ? b.hidden : []).map(h => String(h).slice(0, 80)).slice(0, 40),
    showName: b.showName !== false,
  };
  const all = readJson(FILE);
  all[b.mode] = pick;
  try { fs.writeFileSync(projects.getProjectScopedFilePath(FILE), JSON.stringify(all, null, 2)); }
  catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  res.json({ ok: true, mode: b.mode, pick });
});

/* Overlay feed: the live mode's champion. ?demo=1 (Edit tab) falls back to the first entry with photos. */
router.get('/api/champion', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const mode = liveMode(), solo = MODES[mode].solo;
  const out = { mode, solo, name: '', showName: true, photos: [] };
  if (!isActive()) return res.json(out);
  const pick = readPick(mode), list = entries(mode);
  let team = pick.name && (list.find(t => same(t.name) === same(pick.name)) || { name: pick.name, players: [] });
  if (!team && req.query.demo === '1') team = list.find(t => photosOf(mode, t).length) || list[0];
  if (!team) return res.json(out);
  const found = photosOf(mode, team);
  let photos = found.filter(p => solo || !pick.hidden.includes(p.name));
  if (!found.length) { /* no photos on disk yet: silhouettes */
    const n = solo ? 1 : Math.max(1, team.players.length || 5);
    photos = Array.from({ length: n }, (_, i) => ({ name: team.players[i] || '', url: PLACEHOLDER }));
  }
  res.json({ mode, solo, name: team.name, showName: pick.showName, photos: photos.slice(0, MAX_PHOTOS) });
});

['show', 'hide'].forEach(action => {
  router.get('/overlay/champion/' + action, (req, res) => {
    state.fullscreenScene.activeFeature = action === 'show' ? 'champion' : null;
    state.overlayClients.forEach(c => { try { c.write('event: champion\ndata: {"action":"' + action + '"}\n\n'); } catch {} });
    res.set({ 'Cache-Control': 'no-store' }).json({ ok: true, action });
  });
});

router.soloPhoto = soloPhoto; /* also used by routes/pov1v1.js */
module.exports = router;
