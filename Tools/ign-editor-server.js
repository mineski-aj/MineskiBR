// Runs ONLY the Edit IGN tab's API and the Caster Center links on port 3001, for a main server that was started before they existed and cannot be
// restarted yet:  node Tools/ign-editor-server.js
// After the main server's next restart this is not needed anymore (the tab uses the main server first).
// Other computers can only use the Caster Center links (same as the main server's scene links); Edit IGN stays on this computer.
const express = require('express');
const PORT = Number(process.env.IGN_PORT) || 3001;
const MAIN = Number(process.env.PORT) || 3000;
const app = express();
/* this computer only: loopback, or its own network address (a dashboard opened as http://10.x.x.x:3000 on this computer) */
const bare = a => String(a || '').replace(/^::ffff:/, '');
const isLocal = a => /^(127\.0\.0\.1|::1)$/.test(bare(a)) || Object.values(require('os').networkInterfaces()).flat().some(n => n.address === bare(a));
const SHARED = ['/api/caster-center', '/overlay/caster_center/show', '/overlay/caster_center/hide'];
app.use((req, res, next) => (isLocal(req.socket.remoteAddress) || (req.method === 'GET' && SHARED.includes(req.path)) ? next() : res.status(403).end()));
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
const casterCenter = require('../routes/casterCenter');
app.use(casterCenter);
casterCenter.follow(); // makes the port 3000 caster links work on a main server that does not have them yet
app.listen(PORT, '0.0.0.0', () => console.log('Edit IGN + Caster Center links helper is running. Keep this open until the main server is restarted.'));
