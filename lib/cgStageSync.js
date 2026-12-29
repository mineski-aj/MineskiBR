// lib/cgStageSync.js — Community Gladiators: everything that follows the game mode.
// The Match Board Stage (what headers and overlays print) and the live tally tab always name the same thing, and the
// mode decides which ones are possible:
//   BRSOLO  -> tab "Solo BR Grand Finals", stage "Grand Finals - Solo BR", always.
//   BR      -> a squad tab (Group A-D or "Group BR Finals"), never the solo one. Coming back from another mode picks the
//              last squad tab again.
//   5v5 / MP1V1 -> their own fixed stage; the tally tab is not used.
// Today's Maps, the map count and the current map number are kept once per competition (BRGROUPS / BRFINALS / BRSOLO) in
// matchState.brSync, so a mode switch brings back that competition's own list. A list that does not exist yet is made
// from the tally sheet's map names, once; after that it is only edited by hand.
const matchState = require('./matchState');
const tallyState = require('./tallyState');
const projects   = require('./projects');

const SOLO_TAB = 'Solo BR Grand Finals', FINALS_TAB = 'Group BR Finals';
const GROUP_TABS = ['Group A', 'Group B', 'Group C', 'Group D'];
const MP_STAGE = { '5v5': '5v5 MP Finals', MP1V1: '1v1 MP Finals' };   // same names as html/match-dashboard.html
const MAPS_MAX = 12;
const isSolo = v => /solo/i.test(v || '');

function modeOf(ms) {
  const m = String((ms && ms.mode) || '').toUpperCase();
  return m === 'BR' || m === 'BRSOLO' || m === 'MP1V1' ? m : '5v5';
}
const isCG = () => projects.getActiveProject() === 'community-gladiators';
const isBr = mode => mode === 'BR' || mode === 'BRSOLO';
const applies = () => isCG() && isBr(modeOf(matchState.get()));

function stageForTab(tab) {
  const t = String(tab || '').trim();
  const m = /^group\s+([a-d])$/i.exec(t);
  if (m) return 'Groupstage - ' + m[1].toUpperCase();
  if (/^solo\s+br\s+grand\s+finals$/i.test(t)) return 'Grand Finals - Solo BR';
  if (/^group\s+br\s+finals$/i.test(t)) return 'Grand Finals - Group BR';
  return null;
}
function tabForStage(stage) {
  const s = String(stage || '').trim();
  const m = /^groupstage\s*-\s*([a-d])$/i.exec(s);
  if (m) return 'Group ' + m[1].toUpperCase();
  if (/^grand finals - solo br$/i.test(s)) return SOLO_TAB;
  if (/^grand finals - group br$/i.test(s)) return FINALS_TAB;
  return null;
}
/* The tab this mode may use: the wanted one when it fits, else the right one. */
function tabForMode(mode, tab) {
  if (mode === 'BRSOLO') return SOLO_TAB;
  if (tab && !isSolo(tab)) return tab;
  const last = (matchState.get().brSync || {}).tab;
  return last && !isSolo(last) ? last : FINALS_TAB;
}
function setTab(tab) { if (tab && tab !== tallyState.get().liveTallyTab) tallyState.setLiveTallyTab(tab); }

/* ── one map list per competition ── */
function mapsKey(mode, stage) {
  if (mode === 'BRSOLO') return 'BRSOLO';
  if (mode === 'BR') return /^groupstage/i.test(stage || '') ? 'BRGROUPS' : 'BRFINALS';
  return '';
}
const groupOf = row => { const g = String((row && row.groupMatch) || '').trim().toUpperCase(); return /^[A-D]$/.test(g) ? g : ''; };
function sheetRows(tab, group) {
  const sheet = require('./externalTally').get().sheets.find(s => String(s.name).trim().toLowerCase() === tab.toLowerCase());
  const names = ((sheet && sheet.mapNames) || []).map(m => m.name);
  if (!names.length || names.some(n => !n)) return null;
  return names.map(n => ({ time: '', mapName: n, groupMatch: group, winner: '' }));
}
/* null = the sheet is not loaded yet */
function freshMaps(key) {
  let rows = [];
  if (key === 'BRGROUPS') {
    for (const tab of GROUP_TABS) { const r = sheetRows(tab, tab.slice(-1)); if (!r) return null; rows = rows.concat(r); }
  } else rows = sheetRows(key === 'BRSOLO' ? SOLO_TAB : FINALS_TAB, '');
  if (!rows) return null;
  rows = rows.slice(0, MAPS_MAX);
  return { todayMaps: rows, todayMapsCount: rows.length, match: 1 };
}
/* What has to change in the match state so the map list belongs to mode + stage ({} = nothing). prevKey = the list that is
   loaded now, used only while brSync does not say it yet. */
let pending = false;
function mapsPatch(ms, mode, stage, prevKey) {
  const key = mapsKey(mode, stage);
  if (!key) return {};
  const sync = Object.assign({ tab: '', mapsKey: '', maps: {} }, ms.brSync);
  /* first run: rows with a group letter are the group stage's list */
  const cur = sync.mapsKey || ((ms.todayMaps || []).some(groupOf) ? 'BRGROUPS' : prevKey || key);
  if (cur === key) { pending = false; return sync.mapsKey ? {} : { brSync: Object.assign({}, sync, { mapsKey: key }) }; }
  const next = (sync.maps || {})[key] || freshMaps(key);
  if (!next) { pending = true; return {}; }
  pending = false;
  const maps = Object.assign({}, sync.maps);
  maps[cur] = { todayMaps: ms.todayMaps, todayMapsCount: ms.todayMapsCount, match: ms.match };
  let match = Math.min(Math.max(parseInt(next.match, 10) || 1, 1), next.todayMaps.length || 1);
  if (key === 'BRGROUPS') {   // the current map must be one of the stage's own group
    const g = String(stage).slice(-1).toUpperCase();
    const first = next.todayMaps.findIndex(r => groupOf(r) === g);
    if (first !== -1 && groupOf(next.todayMaps[match - 1]) !== g) match = first + 1;
  }
  return {
    todayMaps: next.todayMaps, todayMapsCount: next.todayMapsCount, match: match,
    map: (next.todayMaps[match - 1] || {}).mapName || ms.map,
    brSync: Object.assign({}, sync, { mapsKey: key, maps: maps }),
  };
}
function syncMaps() {
  const ms = matchState.get(), patch = mapsPatch(ms, modeOf(ms), ms.stage);
  if (Object.keys(patch).length) matchState.set(patch);
}

/* The chosen tab decides the Stage (a tab picked in the Tally console, and at startup). */
function stageFollowsTab() {
  if (!applies()) return;
  const mode = modeOf(matchState.get()), tab = tabForMode(mode, tallyState.get().liveTallyTab), stage = stageForTab(tab);
  if (stage && stage !== matchState.get().stage) matchState.set({ stage: stage });
  setTab(tab);
  syncMaps();
}
/* A tab picked by hand: the mode's own tab when the picked one belongs to the other BR mode. */
function pickTab(tab) {
  tallyState.setLiveTallyTab(applies() ? tabForMode(modeOf(matchState.get()), tab) : tab);
  stageFollowsTab();
}

/* Before a Match Board save. A new mode brings its stage, map list and map number in the SAME save, so no page ever sees
   the new mode with the old stage. */
function prepare(body) {
  if (!isCG() || !body || body.mode === undefined) return body;
  const ms = matchState.get(), from = modeOf(ms), to = modeOf(body);
  if (from === to) return body;
  const live = tallyState.get().liveTallyTab;
  const sync = Object.assign({ tab: '', mapsKey: '', maps: {} }, ms.brSync);
  if (from === 'BR' && live && !isSolo(live)) sync.tab = live;   // where to come back to
  if (!isBr(to)) return Object.assign({}, body, { stage: MP_STAGE[to], brSync: sync });
  const stage = stageForTab(to === 'BRSOLO' ? SOLO_TAB : live && !isSolo(live) ? live : sync.tab || FINALS_TAB) || ms.stage;
  return Object.assign({}, body, { stage: stage, brSync: sync }, mapsPatch(Object.assign({}, ms, { brSync: sync }), to, stage, mapsKey(from, ms.stage)));
}
/* The Group Match letter on the current map's row ('' when none). */
function currentRowGroup(ms) { return groupOf((ms.todayMaps || [])[parseInt(ms.match, 10) - 1]); }
/* Taken before a Match Board save, compared after it. */
function snapshot() {
  const ms = matchState.get();
  return { match: parseInt(ms.match, 10), stage: ms.stage, mode: modeOf(ms), group: currentRowGroup(ms) };
}
/* After a Match Board save. In the BR group stage, a new map number (or a new group on the current
   map's row) moves to that group; a Stage picked by hand selects its tally sheet. */
function afterMatchSave(previous) {
  if (!applies()) return;
  const ms = matchState.get(), mode = modeOf(ms);
  if (mode !== previous.mode || mode === 'BRSOLO') {
    setTab(tabForMode(mode, tallyState.get().liveTallyTab));
    stageFollowsTab();
    return;
  }
  const group = currentRowGroup(ms);
  if (/^groupstage/i.test(ms.stage || '') && /^groupstage/i.test(previous.stage || '') && (parseInt(ms.match, 10) !== previous.match || group !== previous.group)) {
    if (group) {
      tallyState.setLiveTallyTab('Group ' + group);
      matchState.set({ stage: 'Groupstage - ' + group });
      return;
    }
  }
  if (ms.stage !== previous.stage) {
    const tab = tabForStage(ms.stage);
    if (isSolo(tab)) { stageFollowsTab(); return; }   // the solo final belongs to BR Solo mode
    setTab(tab);
  }
  syncMaps();
}
/* At startup the sheet is not loaded yet: the map list is filled in as soon as it is. */
setInterval(() => { if (pending) { if (applies()) syncMaps(); else pending = false; } }, 2000).unref();

module.exports = { stageFollowsTab, pickTab, prepare, snapshot, afterMatchSave };
