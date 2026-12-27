// routes/casterCenter.js — links that show / hide the two caster scenes (Bitfocus Companion, vMix, dashboard copy buttons):
//   GET /overlay/caster_center_1 | _2 | _3   one caster in the middle (caster slot on the Match Board)
//   GET /overlay/caster_center_hide
//   GET /overlay/caster_duo                  two casters, also when Caster Center is on air
//   GET /overlay/caster_center/show?caster=1 and /overlay/caster_center/hide   (first version, still works)
// Both scenes share caster_headliner's show/hide; the match state's casterCenter picks the layout (see CASTER CENTER in
// Fullscreen.html). Must be mounted BEFORE routes/overlay.js, whose /overlay/:slot takes any name.
// A main server started before this file existed answers the one-word links with that :slot route, which only announces
// 'show' {slot} on /overlay/events. follow() lets Tools/ign-editor-server.js hear that and do the work.
const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const MAIN = process.env.MINESKI_URL || 'http://127.0.0.1:' + require('../lib/config').PORT;

function password() { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8')).dashboard_password || ''; } catch { return ''; } }
async function main(url, body) {
  const r = await fetch(MAIN + url, Object.assign({ signal: AbortSignal.timeout(5000) },
    body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}));
  if (!r.ok) throw new Error('The main server answered ' + r.status);
  return r.json();
}
const setSlot = n => main('/match/state', Object.assign({ casterCenter: n }, password() ? { token: password() } : {}));

const ACTIONS = {
  async center(n) {
    const names = ((await main('/match/state')).casters || []).map(s => String(s || '').trim()).map(s => (/^none$/i.test(s) ? '' : s));
    n = n || names.findIndex(Boolean) + 1;
    if (!(n >= 1 && n <= 3) || !names[n - 1]) throw Object.assign(new Error('No caster in that slot on the Match Board.'), { status: 400 });
    await setSlot(n);
    await main('/overlay/caster_headliner/show');
    return { ok: true, action: 'show', caster: names[n - 1] };
  },
  async duo() {
    await setSlot(0);
    await main('/overlay/caster_headliner/show');
    return { ok: true, action: 'show' };
  },
  /* only takes down a caster scene: a late Hide never removes another scene that is already up */
  async hide() {
    if ((await main('/overlay/fullscreen-scene')).activeFeature === 'casterheadliner') await main('/overlay/caster_headliner/hide');
    await setSlot(0);
    return { ok: true, action: 'hide' };
  },
};
let queue = Promise.resolve(); /* one at a time, in the order pressed */
function run(name, n) {
  const job = queue.then(() => ACTIONS[name](n));
  queue = job.catch(() => {});
  return job;
}
const answer = (name, n) => (req, res) => {
  res.set('Cache-Control', 'no-store');
  run(name, n || parseInt(req.query.caster, 10) || 0).then(r => res.json(r), e => res.status(e.status || 502).json({ ok: false, error: e.message }));
};
/* one-word link -> action; used by the routes and by follow() */
const SLOTS = { caster_center_1: ['center', 1], caster_center_2: ['center', 2], caster_center_3: ['center', 3], caster_center_hide: ['hide'], caster_duo: ['duo'] };

router.get('/api/caster-center', (req, res) => res.set('Cache-Control', 'no-store').json({ ok: true }));
router.get('/overlay/caster_center/show', answer('center'));
router.get('/overlay/caster_center/hide', answer('hide'));
Object.keys(SLOTS).forEach(k => router.get('/overlay/' + k, answer(SLOTS[k][0], SLOTS[k][1])));

/* Helper only: listen to the main server's announcements, reconnecting for as long as the helper runs. */
router.follow = async function follow() {
  for (;;) {
    try {
      const r = await fetch(MAIN + '/overlay/events');
      if (!r.ok) throw new Error('events ' + r.status);
      console.log('Caster links: connected to the main server.');
      let buf = '';
      const text = new TextDecoder();
      for await (const chunk of r.body) {
        buf += text.decode(chunk, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop();
        for (const p of parts) {
          const m = /^event: show\ndata: (.*)$/m.exec(p);
          let slot = '';
          try { slot = m ? JSON.parse(m[1]).slot : ''; } catch {}
          if (!Object.hasOwn(SLOTS, slot)) continue;
          run(...SLOTS[slot]).then(() => console.log('Caster link: ' + slot), e => console.log('Caster link ' + slot + ' failed: ' + e.message));
        }
      }
    } catch (e) { /* main server down or restarting */ }
    await new Promise(r => setTimeout(r, 2000));
  }
};
module.exports = router;
