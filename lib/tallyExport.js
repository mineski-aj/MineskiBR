// lib/tallyExport.js — "Export to Sheet" on the dashboard's Tally (Experimental) tab: writes what the tally page shows into a
// Google Sheet the user provides (usually an empty one), one tab per stage.
//   - A tab with the stage's name (any casing) is updated in place; otherwise it is created.
//   - The layout is the tally sheets' own (Squad / Region / Members IGN, then P K TKP PS per map, then totals), with TKP, PS
//     and totals as formulas, so the exported file keeps calculating when edited and can be read by lib/externalTally.js.
//   - Cells are merged like the original: per squad everything but Members IGN and K; on a solo stage each player is a 5-row
//     block with every column merged.
//   - Everything goes in ONE batchUpdate, which Google applies completely or not at all.
//   - Never writes to the sheet the overlays read (Settings' source sheet).
const fs = require('fs');
const path = require('path');
const { getAccessToken, serviceEmail } = require('./googleSheetsAuth');
const externalTally = require('./externalTally');
const liveTally = require('./liveTally');

const FILE = path.join(__dirname, '..', 'tally_export.json');
const API = 'https://sheets.googleapis.com/v4/spreadsheets/';
const WRITE = 'https://www.googleapis.com/auth/spreadsheets';
const SOLO_ROWS = 5;
const LEAD_COLS = 3, MAP_COLS = 5;                     // Squad, Region, Members IGN / P K TKP PS + blank

const text = v => String(v == null ? '' : v).trim();
const key = v => text(v).toLowerCase();
const fail = (status, message) => Object.assign(new Error(message), { status });
let saved = { url: '', at: null };
try { saved = Object.assign(saved, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) {}

function sheetId(input) {
  const m = /\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(input) || /^([\w-]{20,})$/.exec(input);
  return m ? m[1] : null;
}
function colName(i) { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; }

async function google(url, body) {
  let res;
  try {
    const token = await getAccessToken(WRITE);
    res = await fetch(url, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  } catch (e) { throw fail(502, 'Could not reach Google. Nothing was exported.'); }
  if (res.ok) return res.json();
  let message = '';
  try { message = (await res.json()).error.message; } catch (e) {}
  if (/protected/i.test(message)) throw fail(403, 'A tab in that sheet has protected cells. Let ' + serviceEmail() + ' edit them, or remove the protection.');
  if (res.status === 403) throw fail(403, 'No permission to edit that sheet. Share it as Editor with ' + serviceEmail() + '.');
  if (res.status === 404) throw fail(404, 'That sheet was not found. Check the link.');
  if (/not supported for this document/i.test(message)) throw fail(400, 'That link is an Excel file. In Google Sheets choose File, Save as Google Sheets, and use the new link.');
  if (res.status === 429) throw fail(429, 'Google is busy. Wait a minute and export again.');
  throw fail(502, 'Google refused the export: ' + (message || 'HTTP ' + res.status));
}

/* One stage as rows of cells. Values are typed (string / number / formula), so an IGN like "=x" or "007" stays text. */
function buildRows(stage) {
  const S = v => (text(v) ? { userEnteredValue: { stringValue: String(v) } } : {}), N = v => (v ? { userEnteredValue: { numberValue: v } } : {});
  const F = v => ({ userEnteredValue: { formulaValue: v } }), blank = {};
  const at = i => LEAD_COLS + i * MAP_COLS, total = at(stage.maps.length);
  const head = [S('Squad'), S('Region'), S('Members IGN')], sub = [blank, blank, blank], rows = [head, sub];
  stage.maps.forEach(m => { head.push(S('Map ' + m.key), S(m.name), blank, blank, blank); sub.push(S('P'), S('K'), S('TKP'), S('PS'), blank); });
  head.push(S('Total\nKill Points'), S('Total\nScores')); sub.push(blank, blank);
  const blocks = [], merges = [], merge = (r0, r1, c0, c1) => { if (r1 - r0 > 1 || c1 - c0 > 1) merges.push([r0, r1, c0, c1]); };
  [0, 1, 2, total, total + 1].forEach(c => merge(0, 2, c, c + 1));
  stage.maps.forEach((m, mi) => merge(0, 1, at(mi) + 1, at(mi) + 4));
  const solo = stage.teams.every(t => t.players.length <= 1);
  stage.teams.forEach(t => {
    const igns = t.players.length ? t.players.slice() : [''];
    while (solo && igns.length < SOLO_ROWS) igns.push('');
    const first = rows.length + 1, last = first + igns.length - 1;
    blocks.push([first - 1, last]);
    const cols1 = [0, 1, total, total + 1].concat(solo ? [2] : [], ...stage.maps.map((m, mi) => (solo ? [0, 1, 2, 3] : [0, 2, 3]).map(o => at(mi) + o)));
    cols1.forEach(c => merge(first - 1, last, c, c + 1));
    igns.forEach((ign, i) => {
      const row = i ? [blank, blank, S(ign)] : [S(t.name), S(t.region), S(ign)];
      stage.maps.forEach((m, mi) => {
        const r = stage.scores[m.key].teams[t.name] || { p: null, k: {} }, P = colName(at(mi)) + first, K = colName(at(mi) + 1);
        const sum = 'SUM(' + K + first + ':' + K + last + ')';
        row.push(i ? blank : N(r.p), N(r.k[ign]), i ? blank : F('=IF(' + sum + '=0,"",' + sum + ')'),
          i ? blank : F('=IF(' + P + '="","",IF(' + P + '<=8,CHOOSE(' + P + ',10,6,5,4,3,2,1,1),0))'), blank);
      });
      const cols = off => stage.maps.map((m, mi) => colName(at(mi) + off) + first).join(',');
      if (i) row.push(blank, blank); else row.push(F('=SUM(' + cols(2) + ')'), F('=SUM(' + cols(2) + ',' + cols(3) + ')'));
      rows.push(row);
    });
  });
  return { rows, width: total + 2, merges, blocks, solo };
}

/* The original tally sheet's look, applied on every export: white, black lines, Proxima Nova, big totals, and thin columns
   between the maps that are black in the header. Read from the sheet itself; one request per column keeps the call small. */
function styleRequests(id, stage, built, clearTo, wide) {
  const { width, blocks, solo } = built, height = built.rows.length, out = [], ROW = 21, BODY = solo ? 11 : ROW;
  const range = (r0, r1, c0, c1) => ({ sheetId: id, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
  const line = { style: 'SOLID', color: {} }, black = {}, white = { red: 1, green: 1, blue: 1 };
  const look = (rg, size, o) => {
    o = o || {};
    const borders = {}; (o.sides || ['top', 'bottom', 'left', 'right']).forEach(k => { borders[k] = line; });
    out.push({ repeatCell: { range: rg, fields: 'userEnteredFormat', cell: { userEnteredFormat: {
      backgroundColor: o.fill || white, borders, horizontalAlignment: 'CENTER', verticalAlignment: o.low ? 'BOTTOM' : 'MIDDLE',
      textFormat: { fontFamily: o.font || 'Proxima Nova', fontSize: size, bold: !!o.bold },
    } } } });
  };
  const px = (dimension, a, b, size) => { if (b > a) out.push({ updateDimensionProperties: { range: { sheetId: id, dimension, startIndex: a, endIndex: b }, properties: { pixelSize: size }, fields: 'pixelSize' } }); };
  out.push({ repeatCell: { range: range(0, clearTo, 0, wide), cell: {}, fields: 'userEnteredFormat' } });   // what an earlier export left
  const total = width - 2;
  // header
  look(range(0, 2, 0, 1), 12, { bold: true }); look(range(0, 2, 1, 2), 12, { low: true }); look(range(0, 2, 2, total), 10, { low: true });
  look(range(0, 2, total, total + 1), 11, { bold: true }); look(range(0, 2, total + 1, width), 14, { bold: true });
  // body, column by column
  if (height > 2) {
    const body = (c, size, o) => look(range(2, height, c, c + 1), size, o), side = ['left', 'right'];
    body(0, 11, { bold: true }); body(1, 18, { bold: true }); body(2, 11, { bold: true, low: true });
    stage.maps.forEach((m, i) => {
      const c = LEAD_COLS + i * MAP_COLS;
      body(c, 11); body(c + 1, 11, solo ? null : { sides: side }); body(c + 2, 11); body(c + 3, 11, { font: 'Inconsolata' }); body(c + 4, 11, { sides: side });
    });
    body(total, 24); body(total + 1, 36);
  }
  blocks.forEach(([r0, r1], i) => {
    out.push({ updateBorders: { range: range(r0, r1, 0, width), top: line, bottom: line } });
    const h = (r1 - r0) * BODY;                          // a squad with few players has no room for the big numbers
    if (h < 55) { look(range(r0, r1, total, total + 1), h < 40 ? 12 : 24); look(range(r0, r1, total + 1, width), h < 40 ? 12 : 24); }
    if (h < 30 || stage.teams[i].region.length > 4) look(range(r0, r1, 1, 2), 11, { bold: true });
  });
  px('ROWS', 0, 2, ROW); px('ROWS', 2, height, BODY); px('ROWS', height, clearTo, ROW);
  px('COLUMNS', 0, 1, 250); px('COLUMNS', 1, 2, 157); px('COLUMNS', 2, 3, 150); px('COLUMNS', LEAD_COLS, total, 50); px('COLUMNS', total, width, 100);
  stage.maps.forEach((m, i) => {
    const c = LEAD_COLS + i * MAP_COLS + 4;
    px('COLUMNS', c, c + 1, 5); look(range(0, 2, c, c + 1), 10, { fill: black, low: true });
  });
  return out;
}

let busy = false;
/* names: stages to export (none = all). force: also overwrite a same-named tab that isn't in the tally layout. */
async function run(input, names, force) {
  const url = text(input), id = sheetId(url), book = externalTally.getBook();
  if (!id) throw fail(400, 'Paste the link of a Google Sheet.');
  if (id === book) throw fail(400, 'That is the sheet the overlays read squads from. Use a different sheet for the export.');
  const all = liveTally.view(book, externalTally.getSheet());
  if (!all.length) throw fail(503, 'The squads are not loaded yet. Try again in a moment.');
  const stages = names && names.length ? all.filter(s => names.indexOf(s.name) !== -1) : all;
  if (!stages.length || (names && stages.length < names.length)) throw fail(400, 'That stage is no longer on the source sheet.');
  if (busy) throw fail(409, 'An export is already running.');
  busy = true;
  try {
    const meta = await google(API + id + '?fields=' + encodeURIComponent('sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)),merges)'));
    const tabs = (meta.sheets || []).map(s => s.properties), found = stages.map(s => tabs.find(p => key(p.title) === key(s.name)) || null);
    const old = found.filter(Boolean);
    const values = !old.length ? [] : (await google(API + id + '/values:batchGet?' + old.map(p => 'ranges=' + encodeURIComponent("'" + p.title.replace(/'/g, "''") + "'")).join('&'))).valueRanges || [];
    const rowsOf = p => (values[old.indexOf(p)] || {}).values || [];
    const filled = rows => rows.some(r => r.some(c => text(c)));
    const foreign = old.filter(p => filled(rowsOf(p)) && key((rowsOf(p)[0] || [])[0]) !== 'squad').map(p => p.title);
    if (foreign.length && !force) return { ok: false, conflict: foreign };

    const used = new Set(tabs.map(p => p.sheetId)), requests = [];
    let nextId = 1000;
    const done = stages.map((stage, i) => {
      const built = buildRows(stage), { rows, width, merges } = built;
      let tab = found[i], clearTo = rows.length, wide = width;
      if (tab) {
        // blank out what an earlier, longer or wider export left behind; anything right of the totals is left alone
        const was = rowsOf(tab), end = (was[0] || []).findIndex(c => /^total\s*scores$/i.test(text(c)));
        wide = Math.max(width, end + 1);
        was.forEach((r, ri) => { if (r.slice(0, wide).some(c => text(c))) clearTo = Math.max(clearTo, ri + 1); });
        const merged = (meta.sheets.find(s => s.properties.sheetId === tab.sheetId) || {}).merges || [];
        merged.slice().sort((a, b) => (a.startRowIndex || 0) - (b.startRowIndex || 0)).forEach(m => { if ((m.startRowIndex || 0) < clearTo && (m.startColumnIndex || 0) < wide) clearTo = Math.max(clearTo, m.endRowIndex); });
        const g = tab.gridProperties || {};
        [['ROWS', clearTo - (g.rowCount || 0)], ['COLUMNS', wide - (g.columnCount || 0)]].forEach(([dimension, length]) => {
          if (length > 0) requests.push({ appendDimension: { sheetId: tab.sheetId, dimension, length } });
        });
        // Google refuses to unmerge part of a merge, so each one touching our area is undone as a whole; a merge may not cross
        // the frozen edge either, so that is put where the layout expects it.
        merged.filter(m => (m.startRowIndex || 0) < clearTo && (m.startColumnIndex || 0) < wide).forEach(m => requests.push({ unmergeCells: { range: Object.assign({}, m, { sheetId: tab.sheetId }) } }));
        requests.push({ updateSheetProperties: { properties: { sheetId: tab.sheetId, gridProperties: { frozenRowCount: 2, frozenColumnCount: LEAD_COLS } }, fields: 'gridProperties(frozenRowCount,frozenColumnCount)' } });
      } else {
        while (used.has(nextId)) nextId++;
        used.add(nextId); tab = { sheetId: nextId, title: stage.name };
        requests.push({ addSheet: { properties: { sheetId: nextId, title: stage.name, gridProperties: { rowCount: rows.length + 5, columnCount: width + 2, frozenRowCount: 2, frozenColumnCount: LEAD_COLS } } } });
      }
      const cells = Array.from({ length: clearTo }, (_, r) => ({ values: Array.from({ length: wide }, (_, c) => (rows[r] || [])[c] || {}) }));
      requests.push({ updateCells: { start: { sheetId: tab.sheetId, rowIndex: 0, columnIndex: 0 }, rows: cells, fields: 'userEnteredValue' } });
      const area = (r0, r1, c0, c1) => ({ sheetId: tab.sheetId, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
      requests.push(...styleRequests(tab.sheetId, stage, built, clearTo, wide));
      merges.forEach(m => requests.push({ mergeCells: { range: area(...m), mergeType: 'MERGE_ALL' } }));
      return { name: tab.title, action: found[i] ? 'updated' : 'created', gid: tab.sheetId };
    });
    await google(API + id + ':batchUpdate', { requests });
    saved = { url: 'https://docs.google.com/spreadsheets/d/' + id + '/edit', at: Date.now() };
    try { fs.writeFileSync(FILE, JSON.stringify(saved, null, 2)); } catch (e) { console.warn('[tallyExport] Could not write tally_export.json'); }
    return { ok: true, url: saved.url, at: saved.at, tabs: done };
  } finally { busy = false; }
}
function info() {
  return { url: saved.url, at: saved.at, account: serviceEmail(), stages: liveTally.view(externalTally.getBook(), externalTally.getSheet()).map(s => s.name) };
}
module.exports = { run, info };
