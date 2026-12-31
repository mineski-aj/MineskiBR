// routes/devapi.js — GET /api/sub-info/
const express = require('express');
const router  = express.Router();
const fs      = require('fs');
const path    = require('path');
const state   = require('../lib/state');
const projects = require('../lib/projects');
const { getApiMode, setApiMode, readUrlForMode, writeUrlForMode } = require('../lib/apiMode');
const seatArrangement = require('../lib/seatArrangement');

// LIVE/DEBUG API mode — Settings page's "dangerous debug button". Every
// per-API URL setting below stores BOTH a live and a debug value; this
// flips which one every reader (these routes, lib/pollers.js, lib/hrmPoller.js)
// resolves to. See lib/apiMode.js.
router.get('/api/api-mode', (req, res) => {
  res.json({ mode: getApiMode() });
});

router.post('/api/api-mode', (req, res) => {
  const mode = setApiMode((req.body || {}).mode);
  res.json({ ok: true, mode });
});

router.get('/api/sub-info', (req, res) => {
  const samplePath = path.join(__dirname, '..', 'sub-info_sample.json');
  try {
    const data = fs.readFileSync(samplePath, "utf8");
    res.setHeader("Content-Type", "application/json");
    res.send(data);
  } catch (e) {
    res.status(500).json({ error: "sub-info_sample.json not found" });
  }
});

// Also handle trailing slash variant
router.get('/api/sub-info/', (req, res) => {
  const samplePath = path.join(__dirname, '..', 'sub-info_sample.json');
  try {
    const data = fs.readFileSync(samplePath, "utf8");
    res.setHeader("Content-Type", "application/json");
    res.send(data);
  } catch (e) {
    res.status(500).json({ error: "sub-info_sample.json not found" });
  }
});

// Sponsor logos + categorization — each project has its own logo folder and
// categorization (grouping, per-category loop duration, display order),
// resolved fresh on every call via lib/projects.js (same "same file shape
// everywhere, just a different copy per active project" pattern as
// overlay_styles.json — never cache these paths,
// the active project can change between any two calls). Falls back to the
// repo-root copies when no project is active. The actual logo files at
// whatever this resolves to are served by server.js's dedicated
// `/sponsors/:filename` route (needed because, unlike project asset
// uploads, sponsor logo URLs must stay `/sponsors/<file>` for every
// existing consumer — /api/sponsors' playlist, sponsors-dashboard.html —
// rather than embedding the project id in the URL).
function sponsorsDir()        { return projects.getProjectScopedFilePath('sponsors'); }
function sponsorsConfigFile() { return projects.getProjectScopedFilePath('sponsors_config.json'); }
const CONFIG_FILE          = path.join(__dirname, '..', 'config.json');

function getDashboardPassword() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')).dashboard_password || '';
  } catch (e) {
    return '';
  }
}

function readSponsorFiles() {
  try {
    return fs.readdirSync(sponsorsDir()).filter(f => /\.(png|jpg|jpeg|gif|webp|svg)$/i.test(f));
  } catch (e) {
    return [];
  }
}

function readSponsorsConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(sponsorsConfigFile(), 'utf8'));
    if (data && Array.isArray(data.categories)) {
      return { categories: data.categories, hiddenInIngame: Array.isArray(data.hiddenInIngame) ? data.hiddenInIngame : [] };
    }
  } catch (e) {}
  return { categories: [], hiddenInIngame: [] };
}

// Public — overlays read this for the ordered, timed play list
// (category order → each category's logo order, dur in ms). The always-on
// ingame scoreboard overlay (overlay-scoreboard.js) passes ?ingame=1 to
// additionally drop any logo toggled "hide in in-game loop" on the
// dashboard's Sponsors tab — every other loop (Waiting Lobby, Waiting
// Screen TVC, Today's/Tomorrow's Schedule, Draft, Credit Reel) still
// shows it, only this call filters it out.
router.get('/api/sponsors', (req, res) => {
  const files  = new Set(readSponsorFiles());
  const config = readSponsorsConfig();
  const hidden = req.query.ingame ? new Set(config.hiddenInIngame) : null;
  const sponsors = [];
  config.categories.forEach(cat => {
    const dur = Math.max(0.5, Number(cat.duration) || 3) * 1000;
    (cat.logos || []).forEach(f => {
      if (!files.has(f)) return;
      if (hidden && hidden.has(f)) return;
      sponsors.push({ src: '/sponsors/' + encodeURIComponent(f), dur, category: cat.name });
    });
  });
  res.set('Cache-Control', 'no-store').json(sponsors);
});

// Dashboard Sponsors tab — categorization + every available logo file
// (so the UI can show unassigned logos alongside categorized ones).
router.get('/api/sponsors-config', (req, res) => {
  const config = readSponsorsConfig();
  res.set('Cache-Control', 'no-store').json({
    categories: config.categories,
    hiddenInIngame: config.hiddenInIngame,
    availableFiles: readSponsorFiles(),
  });
});

router.post('/api/sponsors-config', (req, res) => {
  const body  = req.body || {};
  const token = body.token;
  if (getDashboardPassword() && (!token || token !== getDashboardPassword())) return res.status(401).json({ error: 'Unauthorized' });
  const data = body.data;
  if (!data || !Array.isArray(data.categories)) {
    return res.status(400).json({ error: 'Payload must include a categories array' });
  }
  const hiddenInIngame = Array.isArray(data.hiddenInIngame) ? data.hiddenInIngame.filter(f => typeof f === 'string') : [];
  try {
    fs.writeFileSync(sponsorsConfigFile(), JSON.stringify({ categories: data.categories, hiddenInIngame }, null, 2));
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Could not write sponsors_config.json' });
  }
});

// Credit Reel content — plain text, edited from the dashboard's Edit tab
// (or by hand-editing this file / pasting into the textarea) and rendered
// by Fullscreen.html's crParseText(). GET to read, POST { text } to update.
const CREDITS_TEXT_FILE = path.join(__dirname, '..', 'credits_reel.txt');

router.get('/api/credits-text', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').type('text/plain').send(fs.readFileSync(CREDITS_TEXT_FILE, 'utf8'));
  } catch (e) {
    res.set('Cache-Control', 'no-store').type('text/plain').send('');
  }
});

router.post('/api/credits-text', (req, res) => {
  const text = (req.body || {}).text || '';
  fs.writeFileSync(CREDITS_TEXT_FILE, text);
  res.json({ ok: true });
});

// Credit Reel scroll speed, in px/sec — GET to read, POST { speed } to update
const CREDITS_SPEED_FILE = path.join(__dirname, '..', 'credits_speed.json');

router.get('/api/credits-speed', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(JSON.parse(fs.readFileSync(CREDITS_SPEED_FILE, 'utf8')));
  } catch (e) {
    res.set('Cache-Control', 'no-store').json({ speed: 90 });
  }
});

router.post('/api/credits-speed', (req, res) => {
  const speed = Math.max(10, Math.min(1000, Number((req.body || {}).speed) || 90));
  fs.writeFileSync(CREDITS_SPEED_FILE, JSON.stringify({ speed }));
  res.json({ ok: true, speed });
});

// Waiting Screen TVC — seconds each page (scoreboard or maps) stays on
// screen before cascading to the next one — GET to read, POST { seconds }
// to update. Fullscreen.html fetches this fresh on every standings poll
// while the scene is showing (see wtvcFetchData), same as credits_speed.
const WTVC_PAGE_SPEED_FILE = path.join(__dirname, '..', 'wtvc_page_speed.json');

router.get('/api/wtvc-page-speed', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(JSON.parse(fs.readFileSync(WTVC_PAGE_SPEED_FILE, 'utf8')));
  } catch (e) {
    res.set('Cache-Control', 'no-store').json({ seconds: 5 });
  }
});

router.post('/api/wtvc-page-speed', (req, res) => {
  const seconds = Math.max(1, Math.min(60, Number((req.body || {}).seconds) || 5));
  fs.writeFileSync(WTVC_PAGE_SPEED_FILE, JSON.stringify({ seconds }));
  res.json({ ok: true, seconds });
});

// Global sponsor box / sponsor loop kill switch — GET to read, POST
// { enabled } to update. Covers every sponsor box across every overlay
// (Waiting Lobby's, Today's/Tomorrow's Schedule's, Middle Board's,
// Consolidated Post 2's, Credit Reel's sponsor items, ingame.html's own
// loop, and the shared Rank Header sponsor box) — every one of them is
// tagged `data-sponsorbox` in its markup specifically so this one switch
// can find and hide/stop all of them, present and future, without
// needing to know about each one individually. See CLAUDE.md's "Sponsor
// boxes — a tagged, globally killable family" section.
const SPONSOR_BOXES_ENABLED_FILE = path.join(__dirname, '..', 'sponsor_boxes_enabled.json');

router.get('/api/sponsor-boxes-enabled', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(JSON.parse(fs.readFileSync(SPONSOR_BOXES_ENABLED_FILE, 'utf8')));
  } catch (e) {
    res.set('Cache-Control', 'no-store').json({ enabled: true });
  }
});

router.post('/api/sponsor-boxes-enabled', (req, res) => {
  const enabled = (req.body || {}).enabled !== false;
  fs.writeFileSync(SPONSOR_BOXES_ENABLED_FILE, JSON.stringify({ enabled }));
  state.overlayClients.forEach(c => { try { c.write(`event: sponsorboxes\ndata: ${JSON.stringify({ enabled })}\n\n`); } catch {} });
  res.json({ ok: true, enabled });
});

// MVP Scene player pick — GET to read, POST { roleid } to update. The
// caster picks who's MVP from the dashboard's MVP player-select dropdown
// (built from /api/gamedata-proxy's current seat list), storing a roleid
// (globally unique per seat, unlike name) rather than the MVP scene
// pulling from a separate MVP-designated API. Fullscreen.html's
// showMvpScene looks this roleid up in that same live feed.
const MVP_SELECTION_FILE = path.join(__dirname, '..', 'mvp_selection.json');

router.get('/api/mvp-selection', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(JSON.parse(fs.readFileSync(MVP_SELECTION_FILE, 'utf8')));
  } catch (e) {
    res.set('Cache-Control', 'no-store').json({ roleid: null });
  }
});

router.post('/api/mvp-selection', (req, res) => {
  const raw = (req.body || {}).roleid;
  const roleid = (raw === null || raw === undefined || raw === '') ? null : Number(raw);
  fs.writeFileSync(MVP_SELECTION_FILE, JSON.stringify({ roleid }));
  res.json({ ok: true, roleid });
});

// Dynamic Comments — the tally sheet's "Dynamic Comments" tab (Name /
// Comments / Platform, header in row 1). The Dynamic tab's picker lists
// them (/api/dynamic-comments) and the caster's pick is stored whole
// ({ name, comment, platform }) so it survives the sheet being edited.
const DYNAMIC_COMMENT_SELECTION_FILE = path.join(__dirname, '..', 'dynamic_comment_selection.json');

router.get('/api/dynamic-comments', (req, res) => {
  const t = require('../lib/externalTally').get();
  // Columns are found by their header text (Name / Comments / Platform), not
  // position — the tab can have a leading row-number column.
  const all = t.commentRows || [];
  const header = (all[0] || []).map(function (h) { return String(h == null ? '' : h).trim().toLowerCase(); });
  const col = function (re, fallback) { const i = header.findIndex(function (h) { return re.test(h); }); return i === -1 ? fallback : i; };
  const nameCol = col(/^name$/, 0), commentCol = col(/^comments?$/, 1), platformCol = col(/^platform$/, 2);
  const cell = function (r, i) { return String(r[i] == null ? '' : r[i]).trim(); };
  const comments = [];
  all.slice(1).forEach(function (r) {
    const name = cell(r, nameCol), comment = cell(r, commentCol), platform = cell(r, platformCol);
    if (comment) comments.push({ name, comment, platform });
  });
  res.set('Cache-Control', 'no-store').json({ comments, found: !!t.commentRows, error: t.error || null });
});

router.get('/api/dynamic-comment-selection', (req, res) => {
  let sel = { name: '', comment: '', platform: '' };
  try { sel = Object.assign(sel, JSON.parse(fs.readFileSync(DYNAMIC_COMMENT_SELECTION_FILE, 'utf8'))); } catch (e) {}
  res.set('Cache-Control', 'no-store').json(sel);
});

router.post('/api/dynamic-comment-selection', (req, res) => {
  const b = req.body || {};
  const sel = { name: String(b.name || '').trim(), comment: String(b.comment || '').trim(), platform: String(b.platform || '').trim() };
  fs.writeFileSync(DYNAMIC_COMMENT_SELECTION_FILE, JSON.stringify(sel));
  // Tell any on-air comment tag to animate to the new pick (LowerThirds.html
  // ignores this unless the tag is currently showing).
  const msg = 'event: lowerthird\ndata: ' + JSON.stringify(Object.assign({ action: 'update', type: 'comment' }, sel)) + '\n\n';
  state.overlayClients.forEach(c => { try { c.write(msg); } catch {} });
  res.json({ ok: true, ...sel });
});

// Map MVP (Fullscreen.html's mapmvp scene) — the caster picks the player
// from the Dynamic tab's picker, which lists every player on the live tally
// sheet's current map (/api/map-mvp-players). The pick is stored as
// { team, player } (names, since the tally sheet has no ids) and resolved
// against the same live data on every read, so the kills / kill
// participation shown always match the sheet right now.
// Community Gladiators keeps one pick per game mode — see lib/mapMvp.js.
const mapMvp = require('../lib/mapMvp');

router.get('/api/map-mvp-selection', (req, res) => {
  res.set('Cache-Control', 'no-store').json(mapMvp.read());
});

router.post('/api/map-mvp-selection', (req, res) => {
  /* a pick made here carries no stats: the MVP Stats tab puts them on together with the player */
  try { const sel = mapMvp.write(req.body || {}); require('../lib/mvpStats').clearActive(sel.mode); res.json({ ok: true, ...sel }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Community Gladiators MP modes (5v5 / 1v1) have no tally stats: the players
// are the Match Board's two sides. null in BR, or outside that project.
function mpMvpFeed() {
  if (projects.getActiveKind() !== 'community-gladiators') return null;
  const ms = require('../lib/matchState').get();
  const mode = String(ms.mode || '5v5').toUpperCase();
  if (mode === 'BR' || mode === 'BRSOLO') return null;
  const solo = mode === 'MP1V1';
  const teams = [ms.home, ms.away].filter(t => t && (t.name || t.teamId)).map(t => ({
    name: t.name || t.teamId,
    logoKey: t.teamId || t.name,
    region: t.region || '',
    players: (t.lineup || []).map(p => p && p.ign).filter(Boolean).map(ign => ({ name: ign })),
  }));
  return { mp: true, solo, sheet: solo ? 'MP 1v1' : 'MP 5v5', map: null, teams };
}

// Picker feed: live sheet / map number + every team's players with kills.
router.get('/api/map-mvp-players', (req, res) => {
  res.set('Cache-Control', 'no-store').json(mpMvpFeed() || require('../lib/tallyRoster').getMapPlayerKills());
});

// Overlay feed: the picked player resolved against the live map data.
// kp = the player's kills as a whole-number % of their team's kills on
// this map. player is null when nothing is picked or the pick isn't on
// the current sheet/map anymore.
router.get('/api/map-mvp', (req, res) => {
  const sel = mapMvp.read();
  const mp = mpMvpFeed();
  if (mp) {
    const t = mp.teams.find(x => x.name === sel.team && x.players.some(p => p.name === sel.player));
    const picked = t ? { name: sel.player, team: t.name, logoKey: t.logoKey, photoFolder: mp.solo ? 'SOLO' : t.name, solo: mp.solo } : null;
    return res.set('Cache-Control', 'no-store').json({ mp: true, player: picked, stats: require('../lib/mvpStats').forPick(mapMvp.currentMode(), picked) });
  }
  const live = require('../lib/tallyRoster').getMapPlayerKills();
  let player = null;
  const team = live.teams.find(t => t.name === sel.team);
  const p = team && team.players.find(x => x.name === sel.player);
  if (team && p) {
    player = {
      name: p.name, team: team.name, region: team.region, solo: mapMvp.currentMode() === 'BRSOLO',
      kills: p.kills, teamKills: team.kills,
      kp: team.kills > 0 ? Math.round((p.kills / team.kills) * 100) : 0,
    };
  }
  res.set('Cache-Control', 'no-store').json({ sheet: live.sheet, map: live.map, player });
});

// Credit Reel font sizes, in px — GET to read, POST { headingSize, bodySize } to update
const CREDITS_STYLE_FILE = path.join(__dirname, '..', 'credits_style.json');

router.get('/api/credits-style', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(JSON.parse(fs.readFileSync(CREDITS_STYLE_FILE, 'utf8')));
  } catch (e) {
    res.set('Cache-Control', 'no-store').json({ headingSize: 40, bodySize: 24 });
  }
});

router.post('/api/credits-style', (req, res) => {
  const headingSize = Math.max(8, Math.min(200, Number((req.body || {}).headingSize) || 40));
  const bodySize     = Math.max(8, Math.min(200, Number((req.body || {}).bodySize) || 24));
  fs.writeFileSync(CREDITS_STYLE_FILE, JSON.stringify({ headingSize, bodySize }));
  res.json({ ok: true, headingSize, bodySize });
});

// Dashboard Control tab — which Fullscreen features the user has archived
// (moved out of the main "Features" list into the collapsible "Archived"
// section, purely to declutter the panel for a show that doesn't need
// them — the routes/scenes themselves stay fully intact either way).
// Project-scoped like overlay_styles.json — each project gets its own
// archived set, root file is the no-project-active default. Keyed by the
// same feature-key every other Fullscreen toggle uses (feat.show.split('/')[2]).
const FULLSCREEN_ARCHIVED_FILE = 'fullscreen_archived_features.json';

router.get('/api/fullscreen-archived-features', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(JSON.parse(fs.readFileSync(projects.getProjectScopedFilePath(FULLSCREEN_ARCHIVED_FILE), 'utf8')));
  } catch (e) {
    res.set('Cache-Control', 'no-store').json({ keys: [] });
  }
});

router.post('/api/fullscreen-archived-features', (req, res) => {
  const keys = Array.isArray((req.body || {}).keys) ? req.body.keys.filter((k) => typeof k === 'string') : [];
  fs.writeFileSync(projects.getProjectScopedFilePath(FULLSCREEN_ARCHIVED_FILE), JSON.stringify({ keys }));
  res.json({ ok: true, keys });
});

// Dashboard Control tab — user-made folders for organizing the Fullscreen
// feature list: [{ id, name, open, keys: [featureKey, ...] }]. Same
// feature-key and project-scoping rules as the archived set above, so the
// layout travels with the project folder / repo when moving to another PC.
const FULLSCREEN_FOLDERS_FILE = 'fullscreen_folders.json';

router.get('/api/fullscreen-folders', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(JSON.parse(fs.readFileSync(projects.getProjectScopedFilePath(FULLSCREEN_FOLDERS_FILE), 'utf8')));
  } catch (e) {
    res.set('Cache-Control', 'no-store').json({ folders: [] });
  }
});

router.post('/api/fullscreen-folders', (req, res) => {
  const raw = Array.isArray((req.body || {}).folders) ? req.body.folders : [];
  const seen = new Set();
  const folders = raw.filter((f) => f && typeof f.id === 'string').map((f) => ({
    id: f.id.slice(0, 64),
    name: String(f.name || 'New Folder').slice(0, 60),
    open: f.open !== false,
    // a feature lives in at most one folder
    keys: (Array.isArray(f.keys) ? f.keys : []).filter((k) => typeof k === 'string' && !seen.has(k) && seen.add(k)),
  }));
  // FAVORITES: permanent pseudo-folder — an ordered key list that may overlap a folder's keys.
  const favorites = [...new Set((Array.isArray(req.body.favorites) ? req.body.favorites : []).filter((k) => typeof k === 'string'))];
  const favoritesOpen = req.body.favoritesOpen !== false;
  fs.writeFileSync(projects.getProjectScopedFilePath(FULLSCREEN_FOLDERS_FILE), JSON.stringify({ folders, favorites, favoritesOpen }, null, 2));
  res.json({ ok: true, folders, favorites, favoritesOpen });
});

// Game API base URL — GET to read, POST { url } to update
const GAME_URL_FILE = path.join(__dirname, '..', 'game_api_url.json');

router.get('/api/game-url', (req, res) => {
  res.json({ url: readUrlForMode(GAME_URL_FILE, '') });
});

router.post('/api/game-url', (req, res) => {
  const url = ((req.body || {}).url || '').trim().replace(/\/$/, '');
  writeUrlForMode(GAME_URL_FILE, url);
  res.json({ ok: true, url });
});

// Player photo manifest — returns available filenames per pose for client-side lookup
const PHOTOS_DIR = path.join(__dirname, '..', 'photos');

router.get('/api/photo-manifest', (req, res) => {
  try {
    const poses = ['VICTORY', 'DEFEAT'];
    const manifest = {};
    for (const pose of poses) {
      const dir = path.join(PHOTOS_DIR, pose);
      try {
        manifest[pose] = fs.readdirSync(dir).filter(f => /\.png$/i.test(f));
      } catch { manifest[pose] = []; }
    }
    res.set('Cache-Control', 'no-store').json(manifest);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Dynamic content — GET to read, POST { ph_ticker, ph_headline } to update.
// EN and Universal (match_headline) fields were removed by request — PH
// only now.
const DYNAMIC_FILE = path.join(__dirname, '..', 'dynamic_content.json');
const DYNAMIC_DEFAULTS = { ph_ticker: '', ph_headline: '' };

router.get('/api/dynamic-content', (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(JSON.parse(fs.readFileSync(DYNAMIC_FILE, 'utf8')));
  } catch {
    res.set('Cache-Control', 'no-store').json(DYNAMIC_DEFAULTS);
  }
});

router.post('/api/dynamic-content', (req, res) => {
  const b = req.body || {};
  const data = {
    ph_ticker:   String(b.ph_ticker   || ''),
    ph_headline: String(b.ph_headline || ''),
    ch_mode:     ['BR', 'MP'].includes(b.ch_mode) ? b.ch_mode : 'AUTO',
  };
  fs.writeFileSync(DYNAMIC_FILE, JSON.stringify(data, null, 2));
  res.set('Cache-Control', 'no-store').json({ ok: true, data });
});

// Caster social handles (Casters + Headliner scene, Community Gladiators) — remembered PER CASTER NAME (lower-cased) in
// projects/<id>/caster_handles.json, edited in the Dynamic tab. A caster without one gets "@" + their name.
// GET -> { enabled, handles: { "pica": "@pica.codm" } }; POST { handles: { "PICA": "pica.codm" } } merges, '' removes.
const handleKey = n => String(n || '').trim().toLowerCase();
const handlesFile = () => projects.getProjectScopedFilePath('caster_handles.json');
function readHandles() {
  try { return JSON.parse(fs.readFileSync(handlesFile(), 'utf8')) || {}; } catch { return {}; }
}
router.get('/api/caster-handles', (req, res) => {
  const enabled = projects.getActiveKind() === 'community-gladiators';
  res.set('Cache-Control', 'no-store').json({ enabled, handles: enabled ? readHandles() : {} });
});
router.post('/api/caster-handles', (req, res) => {
  if (projects.getActiveKind() !== 'community-gladiators') return res.status(409).json({ ok: false, error: 'not available in this project' });
  const all = readHandles();
  Object.entries((req.body && req.body.handles) || {}).forEach(([name, value]) => {
    const key = handleKey(name), h = String(value || '').trim().replace(/^@+\s*/, '').slice(0, 60);
    if (!key || key === 'none' || key === '__proto__') return;
    if (h) all[key] = '@' + h; else delete all[key];
  });
  try { fs.writeFileSync(handlesFile(), JSON.stringify(all, null, 2)); res.json({ ok: true, handles: all }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// vMix Data Sources needs the JSON root to be an array of row objects (it
// binds title fields to columns of a table) — a bare object like the
// editor's own /api/dynamic-content is treated as an invalid/unreadable
// feed. Same underlying file, just wrapped in a one-row array for vMix.
router.get('/api/dynamic-content/vmix', (req, res) => {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(DYNAMIC_FILE, 'utf8'));
  } catch {
    data = DYNAMIC_DEFAULTS;
  }
  res.set('Cache-Control', 'no-store').json([data]);
});

// Server-side proxy — serves the game API payload lib/pollers.js already
// polls every second (state.lastGameData), so every Fullscreen.html board reads
// an in-memory cache instead of each one triggering its own live round-trip
// to the upstream game API. Falls back to a direct fetch only if the poller
// hasn't landed a payload yet (e.g. right at server startup).
//
// ?fresh=1 skips state.lastGameData and always does a live fetch to the
// upstream game API right then — for boards that need the API's current
// value at the exact moment they read it (Player Board, Post Emblems, Post
// Items, Post Stats) rather than whatever the once-a-second poll last
// caught. Still goes through this server, not the browser, so it works the
// same everywhere the cached path already works (no new CORS/reachability
// requirements on whatever machine renders Fullscreen.html).
//
// ?raw=1 skips the dashboard's saved seat arrangement (see
// lib/seatArrangement.js) and returns seat_1..5 exactly as the upstream
// sends them — used by the Arrangement tab's own live preview, which
// needs a stable, un-rearranged baseline to drag from regardless of
// whatever's currently applied. Combinable with ?fresh=1.
router.get('/api/gamedata-proxy', async (req, res) => {
  const raw = req.query.raw === '1';
  if (state.lastGameData && req.query.fresh !== '1') {
    return res.set('Cache-Control', 'no-store').json(raw ? state.lastGameDataRaw : state.lastGameData);
  }
  if (!state.apiEnabled.game) return res.status(503).json({ error: 'Game API disabled' });
  try {
    const gameUrl = readUrlForMode(GAME_URL_FILE, '').trim();
    if (!gameUrl) return res.status(404).json({ error: 'no game URL configured' });
    // Same reasoning as /api/postinfo-proxy / /api/hexagon-data below —
    // an unreachable upstream would otherwise hang this request (and every
    // caller waiting on it — including the dashboard's own MVP player
    // picker) indefinitely, piling up hung browser connections to this
    // server's own host until the ~6-per-host cap is exhausted and
    // everything else on the dashboard queues forever. Fail fast instead.
    const r = await fetch(gameUrl, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return res.status(502).json({ error: `upstream ${r.status}` });
    const data = await r.json();
    res.set('Cache-Control', 'no-store').json(raw ? data : seatArrangement.applyArrangement(data, seatArrangement.readArrangement()));
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Post-Info API base URL — GET to read, POST { url } to update. Separate
// feed from the main Game API: the live sub-info feed has no orange/purple
// jungle-buff counts, but this one does, in camp_list[].enemy_area_get
// (an array of per-time-window deltas — sum them for a running total, see
// Fullscreen.html's fetchCmbData/fetchMiddleBoardData).
const POST_INFO_URL_FILE    = path.join(__dirname, '..', 'post_info_api_url.json');
const POST_INFO_URL_DEFAULT = 'http://10.88.120.60:5001/api/post-info/';

router.get('/api/post-info-url', (req, res) => {
  res.json({ url: readUrlForMode(POST_INFO_URL_FILE, POST_INFO_URL_DEFAULT) });
});

router.post('/api/post-info-url', (req, res) => {
  const url = ((req.body || {}).url || '').trim();
  writeUrlForMode(POST_INFO_URL_FILE, url);
  res.json({ ok: true, url });
});

// Server-side proxy — serves the post-info payload lib/pollers.js polls
// (state.lastPostInfoData), same caching pattern as /api/gamedata-proxy.
// ?raw=1 — see /api/gamedata-proxy's own comment; same deal here.
router.get('/api/postinfo-proxy', async (req, res) => {
  const raw = req.query.raw === '1';
  if (state.lastPostInfoData) {
    return res.set('Cache-Control', 'no-store').json(raw ? state.lastPostInfoDataRaw : state.lastPostInfoData);
  }
  if (!state.apiEnabled.postinfo) return res.status(503).json({ error: 'Post-Info API disabled' });
  try {
    const url = readUrlForMode(POST_INFO_URL_FILE, POST_INFO_URL_DEFAULT).trim();
    if (!url) return res.status(404).json({ error: 'no post-info URL configured' });
    // Same reasoning as /api/hexagon-data below — an unreachable upstream
    // (e.g. the game-client PC off the network) would otherwise hang this
    // request indefinitely. Fullscreen.html's middleboard polls this every 3s
    // whenever visible, uncached, with no dedup across tabs, so a hung
    // upstream here piles up hung connections fast once a few overlay tabs
    // are open — fail fast instead.
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return res.status(502).json({ error: `upstream ${r.status}` });
    const data = await r.json();
    res.set('Cache-Control', 'no-store').json(raw ? data : seatArrangement.applyArrangement(data, seatArrangement.readArrangement()));
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Dashboard "Arrangement" tab — lets the user reorder seat_1..seat_5 per
// camp for both /api/gamedata-proxy and /api/postinfo-proxy, without
// restarting any overlay. GET returns the saved arrangement (always a
// valid { camp1, camp2 } permutation pair — see lib/seatArrangement.js).
// POST validates + saves it, THEN re-derives state.lastGameData/
// lastPostInfoData from the untouched Raw copies right away (instead of
// waiting for the next 1s poll tick) and broadcasts it over SSE so
// ingame.html's masterPoll (which reads the upstream Game API directly,
// not through this proxy — see overlay-core.js's getPlayer()) picks up
// the same change live, no reload needed either.
router.get('/api/seat-arrangement', (req, res) => {
  res.set('Cache-Control', 'no-store').json(seatArrangement.readArrangement());
});

router.post('/api/seat-arrangement', (req, res) => {
  const body = req.body || {};
  const token = body.token || req.headers['x-dashboard-token'];
  if (getDashboardPassword() && (!token || token !== getDashboardPassword())) return res.status(401).json({ error: 'Unauthorized' });
  if (!seatArrangement.isValidPerm(body.camp1) || !seatArrangement.isValidPerm(body.camp2)) {
    return res.status(400).json({ error: 'camp1/camp2 must each be a permutation of [1,2,3,4,5]' });
  }
  const before = seatArrangement.readArrangement();
  const changed = JSON.stringify(before) !== JSON.stringify({ camp1: body.camp1, camp2: body.camp2 });
  const saved = seatArrangement.writeArrangement(body);
  if (state.lastGameDataRaw) state.lastGameData = seatArrangement.applyArrangement(state.lastGameDataRaw, saved);
  if (state.lastPostInfoDataRaw) state.lastPostInfoData = seatArrangement.applyArrangement(state.lastPostInfoDataRaw, saved);
  // Only broadcast (and thus only make ingame.html reset its Level 15/Item/
  // Trinity/Swap baselines — see resetReactiveBaselines() in
  // overlay-core.js) when the arrangement actually changed. Re-saving the
  // same order shouldn't cost every open ingame.html tab a ~1s "blind"
  // window for no reason.
  if (changed) {
    state.overlayClients.forEach((c) => { try { c.write(`event: seat_arrangement\ndata: ${JSON.stringify(saved)}\n\n`); } catch (e) {} });
  }
  res.json({ ok: true, ...saved });
});

// HRM Server (heartrate ingestion) base URL — GET to read, POST { url } to update
const HRM_URL_FILE    = path.join(__dirname, '..', 'hrm_api_url.json');
const HRM_URL_DEFAULT = 'http://<HRM-SERVER-IP>:5055';

router.get('/api/hrm-url', (req, res) => {
  res.json({ url: readUrlForMode(HRM_URL_FILE, HRM_URL_DEFAULT) });
});

router.post('/api/hrm-url', (req, res) => {
  const url = ((req.body || {}).url || '').trim().replace(/\/$/, '');
  writeUrlForMode(HRM_URL_FILE, url);
  res.json({ ok: true, url });
});

// Team Head to Head (Team Hexagon) API base URL — GET to read, POST { url } to update
const HEXAGON_URL_FILE    = path.join(__dirname, '..', 'hexagon_api_url.json');
const HEXAGON_URL_DEFAULT = 'https://theapi.dpdns.org/api/teamh2h/';

router.get('/api/hexagon-url', (req, res) => {
  res.json({ url: readUrlForMode(HEXAGON_URL_FILE, HEXAGON_URL_DEFAULT) });
});

router.post('/api/hexagon-url', (req, res) => {
  const url = ((req.body || {}).url || '').trim();
  writeUrlForMode(HEXAGON_URL_FILE, url);
  res.json({ ok: true, url });
});

// Server-side proxy — fetches the Team Head to Head API and returns JSON, avoids browser CORS issues
router.get('/api/hexagon-data', async (req, res) => {
  if (!state.apiEnabled.hexagon) return res.status(503).json({ error: 'Team Head to Head API disabled' });
  try {
    const url = readUrlForMode(HEXAGON_URL_FILE, HEXAGON_URL_DEFAULT).trim();
    // Fail fast instead of hanging indefinitely on an unreachable upstream.
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return res.status(502).json({ error: `upstream ${r.status}` });
    const data = await r.json();
    res.set('Cache-Control', 'no-store').json(data);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// MVP Highlights (game-mvp/view) API base URL — GET to read, POST { url } to update
const HIGHLIGHTS_URL_FILE    = path.join(__dirname, '..', 'highlights_api_url.json');
const HIGHLIGHTS_URL_DEFAULT = 'https://theapi.dpdns.org/api/game-mvp/view/';

router.get('/api/highlights-url', (req, res) => {
  res.json({ url: readUrlForMode(HIGHLIGHTS_URL_FILE, HIGHLIGHTS_URL_DEFAULT) });
});

router.post('/api/highlights-url', (req, res) => {
  const url = ((req.body || {}).url || '').trim();
  writeUrlForMode(HIGHLIGHTS_URL_FILE, url);
  res.json({ ok: true, url });
});

// Server-side proxy — fetches the MVP Highlights API and returns JSON, avoids browser CORS issues
router.get('/api/highlights-data', async (req, res) => {
  if (!state.apiEnabled.highlights) return res.status(503).json({ error: 'MVP Highlights API disabled' });
  try {
    const url = readUrlForMode(HIGHLIGHTS_URL_FILE, HIGHLIGHTS_URL_DEFAULT).trim();
    // Fail fast instead of hanging indefinitely on an unreachable upstream.
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return res.status(502).json({ error: `upstream ${r.status}` });
    const data = await r.json();
    res.set('Cache-Control', 'no-store').json(data);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// This computer's addresses on the network, for the vMix / Companion links on the dashboard's Settings page
router.get('/api/server-address', (req, res) => {
  const ips = [];
  Object.entries(require('os').networkInterfaces()).forEach(([name, list]) => {
    if (/vethernet|virtualbox|vmware|loopback|tailscale|hamachi|zerotier|wsl/i.test(name)) return;
    (list || []).forEach(a => { if (!a.internal && (a.family === 'IPv4' || a.family === 4) && !/^169\.254\./.test(a.address)) ips.push(a.address); });
  });
  res.set('Cache-Control', 'no-store').json({ ips });
});

module.exports = router;
