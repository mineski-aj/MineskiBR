// routes/bracket.js — 8-team single-elimination bracket (Fullscreen.html "Bracket" scene).
// Saved per project (projects/<id>/bracket.json). Edited in html/bracket-editor.html.
// Winners advance automatically: Round 1, Semi-Finals and 3rd place are Bo3 (2 wins), Finals Bo5 (3).
// MP only: one bracket per MP mode ('5v5' and 'MP1V1'), picked with ?mode=. Semi-final losers play for 3rd.
const express = require('express');
const fs      = require('fs');
const router  = express.Router();
const state   = require('../lib/state');
const { getProjectScopedFilePath } = require('../lib/projects');

const FILE = 'bracket.json';
const DEFAULT_TITLES = { '5v5': 'MP TEAM', MP1V1: 'MP 1V1' };
const DEFAULT_LABELS = ['QUARTER FINALS (BO3)', 'SEMI-FINALS (BO3)', 'FINALS (BO5)', 'BATTLE FOR 3RD (BO3)'];
const ROUNDS = { r1: { count: 4, wins: 2 }, sf: { count: 2, wins: 2 }, f: { count: 1, wins: 3 }, third: { count: 1, wins: 2 } };
const modeOf = q => String(q || '').toUpperCase() === 'MP1V1' ? 'MP1V1' : '5v5';

const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
function cleanSide(s) {
  const n = parseInt(s && s.score, 10);
  return { team: str(s && s.team, 60), tag: str(s && s.tag, 20), score: Number.isFinite(n) && n >= 0 && n <= 9 ? n : '' };
}
function clean(raw, mode) {
  raw = raw || {};
  const out = {
    title: str(raw.title, 40) || DEFAULT_TITLES[mode],
    labels: DEFAULT_LABELS.map((d, i) => str(raw.labels && raw.labels[i], 40) || d),
  };
  Object.keys(ROUNDS).forEach(r => {
    out[r] = [];
    for (let i = 0; i < ROUNDS[r].count; i++) {
      const m = (raw[r] && raw[r][i]) || {};
      out[r].push({ a: cleanSide(m.a), b: cleanSide(m.b) });
    }
  });
  return out;
}
function readFile() {
  try { return JSON.parse(fs.readFileSync(getProjectScopedFilePath(FILE), 'utf8')) || {}; }
  catch { return {}; }
}
const read = mode => clean(readFile()[mode], mode);
function winner(match, wins) {
  const a = Number(match.a.score) || 0, b = Number(match.b.score) || 0;
  if (a >= wins && a > b) return match.a;
  if (b >= wins && b > a) return match.b;
  return null;
}
/* A typed team in a later round overrides the auto-advanced one. */
function resolve(data) {
  const out = JSON.parse(JSON.stringify(data));
  [['sf', 'r1'], ['f', 'sf']].forEach(([round, prev]) => {
    out[round].forEach((m, i) => {
      ['a', 'b'].forEach((side, j) => {
        if (m[side].team) return;
        const w = winner(out[prev][i * 2 + j], ROUNDS[prev].wins);
        if (w) { m[side].team = w.team; m[side].tag = w.tag; }
      });
    });
  });
  out.sf.forEach((m, i) => {
    const side = out.third[0][i ? 'b' : 'a'];
    if (side.team) return;
    const w = winner(m, ROUNDS.sf.wins);
    const l = w && (w === m.a ? m.b : m.a);
    if (l && l.team) { side.team = l.team; side.tag = l.tag; }
  });
  return out;
}

router.get('/api/bracket', (req, res) => {
  const saved = read(modeOf(req.query.mode));
  res.set({ 'Cache-Control': 'no-store' }).json({ saved, resolved: resolve(saved) });
});

router.post('/api/bracket', (req, res) => {
  const mode = modeOf(req.query.mode);
  const saved = clean(req.body, mode);
  const all = readFile();
  all[mode] = saved;
  try { fs.writeFileSync(getProjectScopedFilePath(FILE), JSON.stringify(all, null, 2)); }
  catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  state.overlayClients.forEach(c => { try { c.write('event: bracket\ndata: {"action":"update"}\n\n'); } catch {} });
  res.json({ ok: true, saved, resolved: resolve(saved) });
});

['show', 'hide'].forEach(action => {
  router.get('/overlay/bracket/' + action, (req, res) => {
    state.fullscreenScene.activeFeature = action === 'show' ? 'bracket' : null;
    state.overlayClients.forEach(c => { try { c.write('event: bracket\ndata: {"action":"' + action + '"}\n\n'); } catch {} });
    res.set({ 'Cache-Control': 'no-store' }).json({ ok: true, action });
  });
});

module.exports = router;
