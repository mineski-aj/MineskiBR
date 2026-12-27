// lib/cgStageSync.js — Community Gladiators BR: the Match Board Stage (what headers and overlays
// print) and the chosen tally sheet always name the same group. Whichever was picked last wins.
const matchState = require('./matchState');
const tallyState = require('./tallyState');
const projects   = require('./projects');

function applies() {
  return projects.getActiveProject() === 'community-gladiators' && /^BR(SOLO)?$/.test(matchState.get().mode || '');
}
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
  if (/^grand finals - solo br$/i.test(s)) return 'Solo BR Grand Finals';
  if (/^grand finals - group br$/i.test(s)) return 'Group BR Finals';
  return null;
}
function stageFollowsTab() {
  if (!applies()) return;
  const stage = stageForTab(tallyState.get().liveTallyTab);
  if (stage && stage !== matchState.get().stage) matchState.set({ stage: stage });
}
function tabFollowsStage() {
  if (!applies()) return;
  const tab = tabForStage(matchState.get().stage);
  if (tab && tab !== tallyState.get().liveTallyTab) tallyState.setLiveTallyTab(tab);
}
/* The Group Match letter on the current map's row ('' when none). */
function currentRowGroup(ms) {
  const row = (ms.todayMaps || [])[parseInt(ms.match, 10) - 1] || {};
  const group = String(row.groupMatch || '').trim().toUpperCase();
  return /^[A-D]$/.test(group) ? group : '';
}
/* Taken before a Match Board save, compared after it. */
function snapshot() {
  const ms = matchState.get();
  return { match: parseInt(ms.match, 10), stage: ms.stage, mode: ms.mode, group: currentRowGroup(ms) };
}
/* After a Match Board save. In the BR group stage, a new map number (or a new group on the current
   map's row) moves to that group; a Stage picked by hand selects its tally sheet. */
function afterMatchSave(previous) {
  if (!applies()) return;
  const ms = matchState.get();
  const group = currentRowGroup(ms);
  if (/^groupstage/i.test(ms.stage || '') && (parseInt(ms.match, 10) !== previous.match || group !== previous.group)) {
    if (group) {
      tallyState.setLiveTallyTab('Group ' + group);
      matchState.set({ stage: 'Groupstage - ' + group });
      return;
    }
  }
  if (ms.stage !== previous.stage) tabFollowsStage();
  else if (ms.mode !== previous.mode) stageFollowsTab();
}
module.exports = { stageFollowsTab, tabFollowsStage, snapshot, afterMatchSave };
