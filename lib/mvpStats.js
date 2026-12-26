// lib/mvpStats.js — post-match stats of the Map MVP for Community Gladiators MP 5v5 / MP 1v1 (dashboard "MVP Stats" tab,
// html/mvp-stats.html; routes in routes/mvpStats.js). One entry per GAME (map) of the matchup on the Match Board:
//   projects/<id>/mvp_stats.json = { '5v5': { active: { match, n } | null, games: { '<match>#<n>': entry } }, MP1V1: {...} }
// `active` = the game whose stats are on the Map MVP scene; they only show while that game's player is the current Map MVP
// pick and that matchup is still on the Match Board (forPick), so old numbers can never appear under another player.
const fs = require('fs');
const projects = require('./projects');
const matchState = require('./matchState');
const mapMvp = require('./mapMvp');

const MAPS_HP = ['Summit', 'Hacienda', 'Combine', 'Takeoff', 'Arsenal'];
/* Game modes, order of play and map pools: Community Gladiators 2026 S3 Rulebook ("Multiplayer Grand Finals", "MAP POOL"). */
const RULES = {
  '5v5': { order: ['Hardpoint', 'Search & Destroy', 'Control', 'Hardpoint', 'Search & Destroy'],
    maps: { 'Hardpoint': MAPS_HP, 'Search & Destroy': ['Tunisia', 'Firing Range', 'Coastal', 'Slums', 'Meltdown'], 'Control': ['Raid', 'Standoff', 'Crossroads Strike'] } },
  MP1V1: { order: ['Team Death Match', 'Hardpoint', 'Search & Destroy', 'Team Death Match', 'Search & Destroy'],
    maps: { 'Team Death Match': ['Nuketown Russia', 'Killhouse', 'Rust', 'Shipment', 'Cage'], 'Hardpoint': MAPS_HP, 'Search & Destroy': ['Tunisia', 'Firing Range', 'Coastal'] } },
};
/* What each game mode shows, in order. A stat left blank is not drawn. */
const STATS = {
  'Hardpoint': ['score', 'kda', 'time', 'impact'],
  'Search & Destroy': ['score', 'kda', 'plants', 'defuses', 'impact'],
  'Control': ['score', 'kda', 'captures', 'time', 'impact'],
  'Team Death Match': ['score', 'kda', 'impact'],
};
const LABELS = { score: 'Score', kda: 'K / D / A', time: 'Time', impact: 'Impact', plants: 'Plants', defuses: 'Defuses', captures: 'Captures' };

const file = () => projects.getProjectScopedFilePath('mvp_stats.json');
function readAll() { try { return JSON.parse(fs.readFileSync(file(), 'utf8')) || {}; } catch { return {}; } }
function ofMode(all, mode) { const m = all[mode] || {}; return { active: m.active || null, games: m.games || {} }; }

const isMp = mode => mode === '5v5' || mode === 'MP1V1';
function sides() {
  const ms = matchState.get();
  return [ms.home, ms.away].map(t => (t && (t.name || t.teamId)) || '');
}
const matchId = () => { const s = sides(); return s[0] && s[1] ? s.slice().sort().join(' | ') : ''; }; /* same id if the sides are swapped */

const int = (v, max) => { const s = String(v == null ? '' : v).replace(/[,\s]/g, ''); return /^\d+$/.test(s) ? String(Math.min(parseInt(s, 10), max)) : ''; };
/* "85" (seconds), "1:25" or "1.25" typed as m:ss → "1:25" */
function time(v) {
  const s = String(v == null ? '' : v).trim();
  let m = s.match(/^(\d{1,3})[:.](\d{1,2})$/), sec;
  if (m) sec = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  else if (/^\d{1,4}$/.test(s)) sec = parseInt(s, 10);
  else return '';
  return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}
function cleanEntry(mode, n, b) {
  const rules = RULES[mode], str = (v, l) => String(v == null ? '' : v).trim().slice(0, l);
  const gameMode = rules.maps[b.gameMode] ? b.gameMode : rules.order[n - 1];
  const impact = str(b.impact, 7);
  return { team: str(b.team, 80), player: str(b.player, 80), gameMode, map: str(b.map, 30),
    score: int(b.score, 999999), k: int(b.k, 999), d: int(b.d, 999), a: int(b.a, 999),
    time: time(b.time), impact: /^\d+([.,]\d+)?%?$/.test(impact) ? impact : '',
    plants: int(b.plants, 99), defuses: int(b.defuses, 99), captures: int(b.captures, 99) };
}
function rowsOf(e) {
  return (STATS[e.gameMode] || []).map(key => {
    let v = e[key];
    if (key === 'kda') v = (e.k || e.d || e.a) ? [e.k, e.d, e.a].map(x => x || '0').join(' / ') : '';
    if (key === 'score' && v) v = Number(v).toLocaleString('en-US');
    return v ? { key, label: LABELS[key], value: v } : null;
  }).filter(Boolean);
}

/* The Match Board's game n: its own mode/map when they fit this mode's rules, else the rulebook's order with no map. */
function boardGame(mode, n) {
  const rules = RULES[mode], g = (matchState.get().games || [])[n - 1] || {};
  const gameMode = rules.maps[g.mode] && (mode === '5v5' || g.mode === rules.order[n - 1]) ? g.mode : rules.order[n - 1];
  return { gameMode, map: g.map && (mode === '5v5' || rules.maps[gameMode].includes(g.map)) ? g.map : '' };
}
function view() {
  const mode = mapMvp.currentMode();
  if (!isMp(mode)) return { mp: false };
  const ms = matchState.get(), id = matchId(), st = ofMode(readAll(), mode);
  const len = Math.min(Math.max(parseInt(String(ms.series || 'BO3').replace(/\D/g, ''), 10) || 3, 1), 5);
  const games = [];
  for (let n = 1; n <= len; n++) games.push(Object.assign({ n }, { board: boardGame(mode, n), saved: st.games[id + '#' + n] || null }));
  const pick = mapMvp.read(), on = forPick(mode, { team: pick.team, name: pick.player });
  return { mp: true, mode, solo: mode === 'MP1V1', modeLabel: pick.modeLabel, match: id, sides: sides(), current: Math.min(parseInt(ms.game, 10) || 1, len),
    games, modes: RULES[mode].maps, stats: STATS, pick: { team: pick.team, player: pick.player }, onScene: on ? on.game : null };
}
function err(status, message) { return Object.assign(new Error(message), { status }); }
/* b: { mode, match, n, entry, use } — entry null clears the game; use = also make it the Map MVP */
function save(b) {
  const mode = mapMvp.currentMode();
  if (!isMp(mode)) throw err(409, 'MVP stats are for MP 5v5 and MP 1v1 only.');
  if (!matchId()) throw err(409, 'Pick both sides on the Match Board first.');
  if (b.mode !== mode || b.match !== matchId()) throw err(409, 'The match changed on the Match Board. Nothing was saved.');
  const n = parseInt(b.n, 10);
  if (!(n >= 1 && n <= 5)) throw err(400, 'Unknown game.');
  const all = readAll(), st = ofMode(all, mode), key = b.match + '#' + n;
  const active = !!st.active && st.active.match === b.match && st.active.n === n;
  if (!b.entry) { delete st.games[key]; if (active) st.active = null; }
  else {
    const e = cleanEntry(mode, n, b.entry);
    if ((b.use || active) && !e.player) throw err(400, 'Pick the player first.');
    st.games[key] = e;
    if (b.use) st.active = { match: b.match, n };
    if (b.use || active) mapMvp.write({ team: e.team, player: e.player, mode });
  }
  all[mode] = st;
  fs.writeFileSync(file(), JSON.stringify(all, null, 2));
}
/* take the stats off the scene (the MVP pick itself stays) */
function clearActive(mode) {
  if (!isMp(mode)) return;
  const all = readAll();
  if (!all[mode] || !all[mode].active) return;
  all[mode].active = null;
  fs.writeFileSync(file(), JSON.stringify(all, null, 2));
}
function forPick(mode, picked) {
  if (!isMp(mode) || !picked) return null;
  const st = ofMode(readAll(), mode), a = st.active;
  if (!a || a.match !== matchId()) return null;
  const e = st.games[a.match + '#' + a.n];
  if (!e || e.player !== picked.name || e.team !== picked.team) return null;
  return { game: a.n, gameMode: e.gameMode, map: e.map, rows: rowsOf(e) };
}
module.exports = { view, save, clearActive, forPick };
