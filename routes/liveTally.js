// routes/liveTally.js — the hand-entered tally (html/tally-live.html) and the tally source switch (Settings).
// Everything is in lib/liveTally.js. Open to anyone with the link, like the rest of /tally/*.
// Changes go out on the shared /overlay/events stream as `tallylive`:
//   { type:'map', rev, tab, map, view }   one map changed      { type:'source', source }   Settings switched it
//   { type:'pages', rev }   maps or pages changed: read /tally/live again
const express = require('express');
const router = express.Router();
const externalTally = require('../lib/externalTally');
const liveTally = require('../lib/liveTally');
const tallyState = require('../lib/tallyState');
const tallyExport = require('../lib/tallyExport');

const answer = fn => async (req, res) => {
  res.set({ 'Cache-Control': 'no-store' });
  try { res.json(Object.assign({ ok: true }, await fn(req.body || {}))); }
  catch (e) {
    if (!e.status) console.warn('[liveTally]', e);
    res.status(e.status || 500).json({ ok: false, error: e.status ? e.message : 'Server error.' });
  }
};

router.get('/tally/live', answer(() => {
  const data = externalTally.getSheet(), book = externalTally.getBook();
  return {
    boot: liveTally.boot, rev: liveTally.rev(), source: liveTally.getSource(), onAir: tallyState.get().liveTallyTab,
    sheetError: data.error, tabs: liveTally.view(book, data),
  };
}));
router.post('/tally/live/edit', answer(b => liveTally.edit(externalTally.getBook(), externalTally.getSheet(), b.tab, b.map, b.team, b.patch)));
router.post('/tally/live/map', answer(b => liveTally.mapAction(externalTally.getBook(), externalTally.getSheet(), b.tab, b.map, b.action)));
// Number of maps / map names of any page, and match pages made here: { tab?, count, names, name?, teams? } (no tab = new page)
router.post('/tally/live/page', answer(b => {
  const onAir = tallyState.get().liveTallyTab, r = liveTally.setPage(externalTally.getBook(), externalTally.getSheet(), b.tab || null, b);
  if (b.tab && b.tab === onAir && r.tab !== onAir) tallyState.setLiveTallyTab(r.tab);   // renamed while on air
  return r;
}));
router.post('/tally/live/page/delete', answer(b => {
  if (b.tab === tallyState.get().liveTallyTab) throw Object.assign(new Error('This page is on air. Put another one on air first.'), { status: 409 });
  return liveTally.deletePage(externalTally.getBook(), b.tab);
}));
router.get('/tally/source', answer(() => ({ source: liveTally.getSource() })));
router.post('/tally/source', answer(b => ({ source: liveTally.setSource(b.source) })));
// Export to Sheet: { url, stages?:[names], force? } -> { tabs:[{ name, action, gid }], url } or { ok:false, conflict:[tab names] }
router.get('/tally/export', answer(() => tallyExport.info()));
router.post('/tally/export', answer(b => tallyExport.run(b.url, Array.isArray(b.stages) ? b.stages : null, b.force === true)));

module.exports = router;
