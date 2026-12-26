// lib/mapMvp.js — the Map MVP pick (Dynamic tab), shared by the Map MVP scene (routes/devapi.js) and the LED Finals MVP
// (routes/led.js). Community Gladiators keeps ONE PICK PER GAME MODE in projects/<id>/map_mvp.json
// ({ '5v5': { team, player }, MP1V1, BR, BRSOLO }) and always uses the Match Board's current mode; every other
// project keeps the single pick in map_mvp_selection.json.
const fs = require('fs');
const path = require('path');
const projects = require('./projects');

const LEGACY_FILE = path.join(__dirname, '..', 'map_mvp_selection.json');
const MODES = { '5v5': 'MP 5v5', MP1V1: 'MP 1v1', BR: 'BR Squad', BRSOLO: 'BR Solo' };
const isCG = () => projects.getActiveProject() === 'community-gladiators';
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { return {}; } };
const clean = d => ({ team: String((d && d.team) || '').trim(), player: String((d && d.player) || '').trim() });

/* the Match Board's mode, or null when the project has no modes */
function currentMode() {
  if (!isCG()) return null;
  const m = String(require('./matchState').get().mode || '').toUpperCase();
  return m === 'MP1V1' || m === 'BR' || m === 'BRSOLO' ? m : '5v5';
}
const file = () => projects.getProjectScopedFilePath('map_mvp.json');

function read() {
  const mode = currentMode();
  if (!mode) return clean(readJson(LEGACY_FILE));
  return Object.assign(clean(readJson(file())[mode]), { mode, modeLabel: MODES[mode] });
}
/* b.mode = the mode the picker was showing, so a pick can't land on another mode if the mode changed a moment ago */
function write(b) {
  const sel = clean(b), cur = currentMode();
  if (!cur) { fs.writeFileSync(LEGACY_FILE, JSON.stringify(sel)); return sel; }
  const mode = Object.prototype.hasOwnProperty.call(MODES, b && b.mode) ? b.mode : cur;
  const all = readJson(file());
  all[mode] = sel;
  fs.writeFileSync(file(), JSON.stringify(all, null, 2));
  return Object.assign(sel, { mode, modeLabel: MODES[mode] });
}
/* Which tally tab feeds the BR player list: BR Solo always reads the solo finals tab; BR Squad reads the live tab,
   never the solo one. undefined = the normal live tab. */
function tallyTab(liveTab) {
  const mode = currentMode();
  if (mode === 'BRSOLO') return 'Solo BR Grand Finals';
  if (mode === 'BR' && /solo/i.test(liveTab || '')) return 'Group BR Finals';
  return undefined;
}
module.exports = { read, write, currentMode, tallyTab };
