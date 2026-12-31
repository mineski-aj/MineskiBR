// server.js — Express app entry point
const express = require('express');
const path    = require('path');

const { PORT } = require('./lib/config');

const app = express();
app.use(express.json());

// CORS
app.use((req, res, next) => {
  console.log('[REQ]', req.method, req.url);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  next();
});

// Match state — inline so no router indirection
const fs         = require('fs');
const matchState = require('./lib/matchState');
const teamLineups = require('./lib/teamLineups');
const projects   = require('./lib/projects');
const stageSync  = require('./lib/cgStageSync');
stageSync.stageFollowsTab(); // at startup: the mode and the chosen tally sheet decide the Stage and Today's Maps

function getMatchPassword() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')).dashboard_password || ''; }
  catch (e) { return ''; }
}

app.get('/match/state', function (req, res) {
  console.log('[match] GET /match/state');
  res.json(matchState.get());
});

app.get('/match/events', function (req, res) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  matchState.addClient(res);
  req.on('close', function () { matchState.removeClient(res); });
});

app.post('/match/auth', function (req, res) {
  console.log('[match] POST /match/auth body:', req.body);
  var token = (req.body || {}).token;
  if (getMatchPassword() && token !== getMatchPassword()) return res.status(401).json({ ok: false });
  res.json({ ok: true });
});

app.post('/match/state', function (req, res) {
  var body  = req.body || {};
  var token = body.token;
  if (getMatchPassword() && token !== getMatchPassword()) return res.status(401).json({ error: 'Unauthorized' });
  delete body.token;
  const previous = stageSync.snapshot();
  matchState.set(stageSync.prepare(body));
  stageSync.afterMatchSave(previous);
  res.json({ ok: true, state: matchState.get() });
});

// Waiting Screen TVC / Waiting Lobby countdown — server-authoritative so it
// keeps running (or stays paused) across overlay refreshes and reconnects.
app.post('/match/timer', function (req, res) {
  var body  = req.body || {};
  var token = body.token;
  if (getMatchPassword() && token !== getMatchPassword()) return res.status(401).json({ error: 'Unauthorized' });
  if      (body.action === 'start') matchState.startTimer();
  else if (body.action === 'pause') matchState.pauseTimer();
  else if (body.action === 'set')   matchState.setTimerRemaining(body.seconds);
  else return res.status(400).json({ error: 'Unknown action' });
  res.json({ ok: true, state: matchState.get() });
});

// Last-used per-team role assignment (bench swaps) — restored the next time
// that team is picked instead of resetting to mainroster.json's role-sorted
// default. Public read (the dashboard needs it right after picking a team),
// same dashboard password as match state for the write.
app.get('/match/team-lineups', function (req, res) {
  res.json(teamLineups.getAll());
});

app.post('/match/team-lineups', function (req, res) {
  var body  = req.body || {};
  var token = body.token;
  if (getMatchPassword() && token !== getMatchPassword()) return res.status(401).json({ error: 'Unauthorized' });
  teamLineups.set(body.teamId, body.lineup);
  res.json({ ok: true });
});

// Sponsor logos — project-scoped (see lib/projects.js / routes/devapi.js),
// so this has to intercept ahead of the generic static mount below instead
// of just letting it fall through to the literal repo-root sponsors/
// folder. Keeps every existing consumer's `/sponsors/<file>` URL
// (/api/sponsors' playlist, sponsors-dashboard.html's logoUrl()) working
// unchanged — only which folder it resolves to changes, per active project.
// White (for black backgrounds) variants live in <sponsors dir>/white/ with
// the same filename; Fullscreen.html's sponsor boxes request these. Falls
// back to the normal logo when a logo has no white version.
app.get('/sponsors/white/:filename', function (req, res, next) {
  var dir = projects.getProjectScopedFilePath('sponsors');
  var name = path.basename(req.params.filename);
  res.sendFile(path.join(dir, 'white', name), { maxAge: '1h' }, function (err) {
    if (!err) return;
    res.sendFile(path.join(dir, name), { maxAge: '1h' }, function (err2) { if (err2) next(); });
  });
});

app.get('/sponsors/:filename', function (req, res, next) {
  var dir = projects.getProjectScopedFilePath('sponsors');
  var filePath = path.join(dir, path.basename(req.params.filename));
  res.sendFile(filePath, { maxAge: '1d' }, function (err) { if (err) next(); });
});

// Windows can't have ':' (or other reserved characters) in a file name, so logo files are stored with those characters
// removed — e.g. the roster's "NRX 4:13" lives at logos/NRX 413.png. Overlays still ask for /logos/<exact team name>.png.
// Player photos (/photos, /hires) follow the same rule.
app.use(['/logos', '/photos', '/hires'], function (req, res, next) {
  try {
    var decoded = decodeURIComponent(req.url.split('?')[0]);
    var safe = decoded.replace(/[<>:"|?*]/g, '');
    if (safe !== decoded) req.url = encodeURI(safe) + (req.url.indexOf('?') > -1 ? req.url.slice(req.url.indexOf('?')) : '');
  } catch (e) {}
  next();
});

// BR Solo: a player is his own squad on the tally sheet, so every page asks for /photos/<pose>/<IGN>/<IGN>.png. Those photos
// live in photos/<pose>/SOLO/<IGN>.png.
app.use('/photos', function (req, res, next) {
  try {
    var q = req.url.indexOf('?') > -1 ? req.url.slice(req.url.indexOf('?')) : '';
    var part = decodeURIComponent(req.url.split('?')[0]).split('/');   // ['', pose, squad, file]
    if (part.length === 4 && part[3] === part[2] + '.png' && part.indexOf('..') === -1 && !/\\/.test(part.join(''))
        && !fs.existsSync(path.join(__dirname, 'photos', part[1], part[2], part[3]))
        && fs.existsSync(path.join(__dirname, 'photos', part[1], 'SOLO', part[3]))) {
      req.url = '/' + encodeURIComponent(part[1]) + '/SOLO/' + encodeURIComponent(part[3]) + q;
    }
  } catch (e) {}
  next();
});

app.use(function (req, res, next) { if (req.url.startsWith('/projects/')) req.url = projects.ownFileUrl(req.url); next(); });

// Static assets — HTML files served fresh, other assets cached for 1 day
app.use(express.static(path.join(__dirname), {
  maxAge: '1d',
  index: false,
  setHeaders: function(res, filePath) {
    const p = filePath.split(path.sep).join('/'); // normalize Windows backslashes for the checks below
    if (p.endsWith('.html') || p.endsWith('.css') || p.includes('/html/js/') || p.endsWith('mainroster.json') || p.includes('/logos/') || p.includes('/photos/TALENTS/') || p.includes('/assets/draft/webm/')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (p.includes('/projects/')) {
      res.setHeader('Cache-Control', 'no-cache'); // the same address is another file after switching projects: ask each time (304)
    }
  }
}));

// Routes
app.use(require('./routes/feed'));
app.use(require('./routes/casterCenter')); // before overlay: its /overlay/:slot takes any name
app.use(require('./routes/pov1v1')); // before overlay too
app.use(require('./routes/overlay'));
app.use(require('./routes/bracket'));
app.use(require('./routes/champion'));
app.use(require('./routes/mvpStats'));
app.use(require('./routes/ignEditor'));
app.use(require('./routes/led'));
app.use(require('./routes/fights'));
app.use(require('./routes/positions'));
app.use(require('./routes/postgame'));
app.use(require('./routes/proxy'));
app.use(require('./routes/dashboard'));
app.use(require('./routes/overlayStyles'));
app.use(require('./routes/projects'));
app.use(require('./routes/devapi'));
app.use(require('./routes/matchboard'));
// Fused in from the standalone CODMTally app — the BR tournament live-
// scoring console (Tally dashboard tab, html/tally-console.html /
// html/tally-score.html). See routes/tally.js's own header comment.
app.use(require('./routes/tally'));
app.use(require('./routes/externalTally'));
app.use(require('./routes/liveTally'));
app.use(require('./routes/tallyApi'));
app.use(require('./routes/playoffs'));
app.use(require('./routes/inTheZone'));
app.use(require('./routes/eliminated'));
app.use(require('./routes/ssAnimator'));

// Debug: log unmatched routes
app.use(function (req, res, next) {
  console.log('[404]', req.method, req.url);
  next();
});

// Start pollers (kicks off setInterval loops + initial polls)
require('./lib/pollers');

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log("================================================");
  console.log(`  MineskiBR running on :${PORT}`);
  console.log(`  Dashboard  → http://localhost:${PORT}/`);
  console.log(`  Feed       → http://localhost:${PORT}/feed`);
  console.log(`  Camp Feed  → http://localhost:${PORT}/feed/order`);
  console.log(`  Postgame   → http://localhost:${PORT}/postgame`);
  console.log(`  League     → http://localhost:${PORT}/stats/league`);
  console.log(`  Overlay    → GET  http://localhost:${PORT}/overlay/slot1  (show)`);
  console.log(`             → GET  http://localhost:${PORT}/overlay/hide   (hide)`);
  console.log(`  Fights OL  → GET  http://localhost:${PORT}/overlay/fights/show`);
  console.log(`             → GET  http://localhost:${PORT}/overlay/fights/hide`);
  console.log(`  Positions  → GET  http://localhost:${PORT}/positions`);
  console.log(`  Fights     → GET  http://localhost:${PORT}/fights`);
  console.log(`             →      ?last=N  for last N fights`);
  console.log(`             →      ?camp=1&seat=2&from=0&to=600`);
  console.log(`             →      camp 1|2  seat 1-5  from/to in seconds`);
  console.log(`  LED Side   → GET  http://localhost:${PORT}/led/home  (HOME)`);
  console.log(`             → GET  http://localhost:${PORT}/led/swap  (SWAP/AWAY)`);
  console.log(`  LED Health → GET  http://localhost:${PORT}/led/healthshow`);
  console.log(`             → GET  http://localhost:${PORT}/led/healthhide`);
  console.log(`  LED WinPct → GET  http://localhost:${PORT}/led/winshow`);
  console.log(`             → GET  http://localhost:${PORT}/led/winhide`);
  console.log(`  LED Fight  → GET  http://localhost:${PORT}/led/fightshow`);
  console.log(`             → GET  http://localhost:${PORT}/led/fighthide`);
  console.log(`  LED Draft  → GET  http://localhost:${PORT}/led/draftpredshow`);
  console.log(`             → GET  http://localhost:${PORT}/led/draftpredhide`);
  console.log(`  Match      → GET  http://localhost:${PORT}/match/state`);
  console.log(`             → POST http://localhost:${PORT}/match/state  (auth)`);
  console.log(`             → GET  http://localhost:${PORT}/match/events  (SSE)`);
  console.log(`  Timer      → POST http://localhost:${PORT}/match/timer  { action: start|pause|set, seconds }`);
  console.log(`  Lineups    → GET  http://localhost:${PORT}/match/team-lineups`);
  console.log(`             → POST http://localhost:${PORT}/match/team-lineups  (auth)`);
  console.log(`  Sponsors   → GET  http://localhost:${PORT}/api/sponsors`);
  console.log(`             → GET  http://localhost:${PORT}/api/sponsors-config`);
  console.log(`             → POST http://localhost:${PORT}/api/sponsors-config  (auth)`);
  console.log(`  Game API   → GET  http://localhost:${PORT}/api/game-url`);
  console.log(`             → POST http://localhost:${PORT}/api/game-url  { url }`)
  console.log(`  Tally      → GET  http://localhost:${PORT}/tally/state`);
  console.log(`             → GET  http://localhost:${PORT}/tally/events  (SSE)`);
  console.log(`             → POST http://localhost:${PORT}/tally/action`);
  console.log(`             → GET  http://localhost:${PORT}/tally/external`);
  console.log(`             → GET  http://localhost:${PORT}/api/tally-roster`);
  console.log(`             → GET  http://localhost:${PORT}/api/groupstage-qualifiers`);
  console.log(`  SS Animator→ WS   ws://localhost:${PORT}/ss-animator/ws`);
  console.log(`             → GET  http://localhost:${PORT}/ss-animator/ss1/1`);
  console.log(`             → GET  http://localhost:${PORT}/api/atem-ip`);
  console.log("================================================");
});

// SS Animator (ATEM SuperSource bridge) — attaches its WebSocket upgrade
// handler to this same http.Server and connects to the last-saved ATEM IP.
require('./lib/ssAnimatorBridge').attach(server);
