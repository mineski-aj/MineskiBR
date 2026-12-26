// Runs ONLY the Edit IGN tab's API and the Caster Center links on port 3001, for a main server that was started before they existed and cannot be
// restarted yet:  node Tools/ign-editor-server.js
// After the main server's next restart this is not needed anymore (the tab uses the main server first). This computer only.
const express = require('express');
const PORT = Number(process.env.IGN_PORT) || 3001;
const MAIN = Number(process.env.PORT) || 3000;
const app = express();
app.use((req, res, next) => {
  const origin = req.headers.origin || '';
  let ok = false;
  try { const u = new URL(origin); ok = u.port === String(MAIN) && u.protocol === 'http:'; } catch {}
  if (origin && !ok) return res.status(403).end();
  if (ok) res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true', Vary: 'Origin' });
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
app.use(express.json());
app.use(require('../routes/ignEditor'));
app.use(require('../routes/casterCenter'));
app.listen(PORT, '127.0.0.1', () => console.log('Edit IGN + Caster Center links helper is running. Keep this open until the main server is restarted.'));
