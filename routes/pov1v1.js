// routes/pov1v1.js — MP 1v1 player card on ingame.html (Community Gladiators): the photo of the player being watched and
// his side. Links for Bitfocus Companion / vMix / the dashboard's Control tab (plain GET):
//   /overlay/pov1v1/show | hide
//   /overlay/pov1v1/switch               the other player (photo + side change together)
//   /overlay/pov1v1/player1 | player2    that player straight away (1 = left on the score plate)
//   /overlay/pov1v1/swap_sides           attacker <-> defender, or blue <-> red
//   /overlay/pov1v1/state                what the card shows now
// The words follow the CURRENT game's mode on the Match Board: Search & Destroy / Control = ATTACKER / DEFENDER, any other
// mode = BLUE SIDE / RED SIDE. Player 1 starts every game as attacker / blue; swap_sides only counts for that game.
// SSE: 'ingame_event' { action: 'pov1v1', ...state } (existing event name, so no shared-worker bump).
// Must be mounted BEFORE routes/overlay.js, whose /overlay/:slot patterns take any name.
const express = require('express');
const router = express.Router();
const state = require('../lib/state');
const projects = require('../lib/projects');
const matchState = require('../lib/matchState');
const { soloPhoto } = require('./champion');

const pov = state.pov1v1 = state.pov1v1 || { shown: false, player: 1, swappedFor: '' };
const ATTACK_DEFEND = /search|destroy|s\s*[n&]\s*d|control/i;

function current() {
  const ms = matchState.get() || {};
  const enabled = projects.getActiveProject() === 'community-gladiators' && String(ms.mode || '').toUpperCase() === 'MP1V1';
  if (!enabled) return { enabled: false, shown: false };
  const game = Math.max(parseInt(ms.game, 10) || 1, 1), g = (ms.games || [])[game - 1] || {};
  const names = [ms.home, ms.away].map(t => String((t && (t.name || t.teamId)) || '').trim());
  const key = JSON.stringify([names, game, g.mode || '']);
  const swapped = pov.swappedFor === key, first = (pov.player === 1) !== swapped;
  const attack = ATTACK_DEFEND.test(g.mode || '');
  const side = attack ? (first ? 'attacker' : 'defender') : (first ? 'blue' : 'red');
  const name = names[pov.player - 1], ph = name ? soloPhoto(name)[0] : null;
  return {
    enabled: true, shown: pov.shown, player: pov.player, name, game, mode: String(g.mode || ''), map: String(g.map || ''),
    side, label: attack ? side.toUpperCase() : side.toUpperCase() + ' SIDE', swapped, key,
    photo: ph ? (ph.src || ph.url || ph) : '',
  };
}

const ACTIONS = {
  show() { pov.shown = true; },
  hide() { pov.shown = false; },
  switch() { pov.player = pov.player === 1 ? 2 : 1; },
  player1() { pov.player = 1; },
  player2() { pov.player = 2; },
  swap_sides(c) { pov.swappedFor = c.swapped ? '' : c.key; },
};

router.get('/overlay/pov1v1/state', (req, res) => res.set('Cache-Control', 'no-store').json(current()));
Object.keys(ACTIONS).forEach(a => router.get('/overlay/pov1v1/' + a, (req, res) => {
  res.set('Cache-Control', 'no-store');
  const c = current();
  if (!c.enabled && a !== 'hide') return res.status(409).json({ ok: false, error: 'Set the game mode to MP 1v1 first.' });
  ACTIONS[a](c);
  const now = current(), line = 'event: ingame_event\ndata: ' + JSON.stringify(Object.assign({ action: 'pov1v1' }, now)) + '\n\n';
  state.overlayClients.forEach(cl => { try { cl.write(line); } catch {} });
  res.json(Object.assign({ ok: true, action: a }, now));
}));

module.exports = router;
