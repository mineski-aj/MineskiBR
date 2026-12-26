// routes/casterCenter.js — links that show / hide the Caster Center scene (one caster in the middle):
//   GET /overlay/caster_center/show?caster=1   (1-3 = caster slot on the Match Board; left out = the first caster)
//   GET /overlay/caster_center/hide
// The scene shares caster_headliner's show/hide; the match state's casterCenter picks the layout (see CASTER CENTER in
// Fullscreen.html). Goes over HTTP so it also works from Tools/ign-editor-server.js, next to a main server that was
// started before this file existed.
const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const MAIN = process.env.MINESKI_URL || 'http://127.0.0.1:' + require('../lib/config').PORT;

function password() { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8')).dashboard_password || ''; } catch { return ''; } }
async function main(url, body) {
  const r = await fetch(MAIN + url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  if (!r.ok) throw new Error('The main server answered ' + r.status);
  return r.json();
}
const setSlot = n => main('/match/state', Object.assign({ casterCenter: n }, password() ? { token: password() } : {}));

router.get('/api/caster-center', (req, res) => res.set('Cache-Control', 'no-store').json({ ok: true }));
router.get(['/overlay/caster_center/show', '/overlay/caster_center/hide'], async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const action = req.path.split('/').pop();
  try {
    if (action === 'show') {
      const names = ((await main('/match/state')).casters || []).map(n => String(n || '').trim()).map(n => (/^none$/i.test(n) ? '' : n));
      const n = req.query.caster ? parseInt(req.query.caster, 10) : names.findIndex(Boolean) + 1;
      if (!(n >= 1 && n <= 3) || !names[n - 1]) return res.status(400).json({ ok: false, error: 'No caster in that slot on the Match Board.' });
      await setSlot(n);
      await main('/overlay/caster_headliner/show');
      return res.json({ ok: true, action, caster: names[n - 1] });
    }
    /* only takes down a caster scene: a late Hide never removes another scene that is already up */
    if ((await main('/overlay/fullscreen-scene')).activeFeature === 'casterheadliner') await main('/overlay/caster_headliner/hide');
    await setSlot(0);
    res.json({ ok: true, action });
  } catch (e) { res.status(502).json({ ok: false, error: e.message }); }
});
module.exports = router;
