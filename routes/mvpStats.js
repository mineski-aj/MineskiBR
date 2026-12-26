// routes/mvpStats.js — dashboard "MVP Stats" tab (html/mvp-stats.html). Logic and storage: lib/mvpStats.js.
// The Map MVP scene gets the stats through /api/map-mvp (routes/devapi.js) and polls it, so saves show up live.
const express = require('express');
const router = express.Router();
const mvpStats = require('../lib/mvpStats');
const mapMvp = require('../lib/mapMvp');

router.get('/api/mvp-stats', (req, res) => res.set('Cache-Control', 'no-store').json(mvpStats.view()));
router.post('/api/mvp-stats', (req, res) => {
  try { mvpStats.save(req.body || {}); res.json({ ok: true, view: mvpStats.view() }); }
  catch (e) { res.status(e.status || 500).json({ ok: false, error: e.message }); }
});
router.post('/api/mvp-stats/off', (req, res) => {
  try { mvpStats.clearActive(mapMvp.currentMode()); res.json({ ok: true, view: mvpStats.view() }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
module.exports = router;
