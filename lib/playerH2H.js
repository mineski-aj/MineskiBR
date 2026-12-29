// Player H2H scene — which two players are being compared. Picked from the
// dashboard's Control tab, persisted to player_h2h.json so a restart (or a
// freshly loaded OBS source) comes up on the same matchup.
// Shape: { a: { team, name }, b: { team, name } }; Community Gladiators' BR Solo keeps its own pair under "solo".
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'player_h2h.json');
const EMPTY = { a: { team: '', name: '' }, b: { team: '', name: '' } };

function clean(p) { return { team: String((p && p.team) || ''), name: String((p && p.name) || '') }; }

const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (e) { return {}; } };
const isSolo = () => require('./mapMvp').currentMode() === 'BRSOLO';

function get() {
  try {
    const all = read(), d = isSolo() ? all.solo || {} : all;
    return { a: clean(d.a), b: clean(d.b) };
  } catch (e) { return EMPTY; }
}

function set(sel) {
  const out = { a: clean(sel && sel.a), b: clean(sel && sel.b) };
  const all = read(), main = { a: clean(all.a), b: clean(all.b) };
  const next = isSolo() ? Object.assign(main, { solo: out }) : all.solo ? Object.assign({}, out, { solo: all.solo }) : out;
  fs.writeFileSync(FILE, JSON.stringify(next));
  return out;
}

module.exports = { get, set };
