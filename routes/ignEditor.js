// routes/ignEditor.js — dashboard "Roster" tab (html/roster.html). Logic: lib/ignEditor.js.
const express = require('express');
const router = express.Router();
const roster = require('../lib/ignEditor');

const fail = (res, e) => res.status(e.status || 500).json({ ok: false, error: e.message });
const answer = async (res, work) => {
  try {
    const result = await work();
    res.json({ ok: true, result, view: await roster.view().catch(() => null) });
  } catch (e) { fail(res, e); }
};
router.get('/api/ign', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json(await roster.view()); } catch (e) { fail(res, e); }
});
// { mode, team, from, to } renames a player; { action: addPlayer | removePlayer | editTeam | addTeam | deleteTeam, mode, team, ... }
router.post('/api/ign', (req, res) => answer(res, () => roster.change(req.body)));
// ?mode=&team= with the PNG as the body (the page converts any picture to PNG)
router.post('/api/ign/logo', express.raw({ type: 'image/png', limit: '20mb' }), (req, res) => answer(res, () => roster.setLogo(req.query, req.body)));
module.exports = router;
