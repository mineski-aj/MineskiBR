// Team H2H scene — which two teams are being compared. Picked from the
// dashboard's Control tab, persisted to team_h2h.json so a restart (or a
// freshly loaded OBS source) comes up on the same matchup.
// Shape: { a: "<squad name>", b: "<squad name>" }; Community Gladiators' BR Solo keeps its own pair under "solo".
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'team_h2h.json');

const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (e) { return {}; } };
const isSolo = () => require('./mapMvp').currentMode() === 'BRSOLO';

function get() {
  try {
    const all = read(), d = isSolo() ? all.solo || {} : all;
    return { a: String(d.a || ''), b: String(d.b || '') };
  } catch (e) { return { a: '', b: '' }; }
}

function set(sel) {
  const out = { a: String((sel && sel.a) || ''), b: String((sel && sel.b) || '') };
  const all = read(), main = { a: String(all.a || ''), b: String(all.b || '') };
  const next = isSolo() ? Object.assign(main, { solo: out }) : all.solo ? Object.assign({}, out, { solo: all.solo }) : out;
  fs.writeFileSync(FILE, JSON.stringify(next));
  return out;
}

module.exports = { get, set };
