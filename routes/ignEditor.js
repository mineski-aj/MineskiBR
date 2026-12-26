// routes/ignEditor.js — dashboard "Edit IGN" tab (html/ign-editor.html). Logic: lib/ignEditor.js.
const express = require('express');
const router = express.Router();
const ign = require('../lib/ignEditor');

const fail = (res, e) => res.status(e.status || 500).json({ ok: false, error: e.message });
router.get('/api/ign', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json(await ign.view()); } catch (e) { fail(res, e); }
});
router.post('/api/ign', async (req, res) => {
  try {
    const result = await ign.rename(req.body);
    res.json({ ok: true, result, view: await ign.view().catch(() => null) });
  } catch (e) { fail(res, e); }
});
module.exports = router;
