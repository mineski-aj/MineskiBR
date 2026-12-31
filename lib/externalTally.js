// lib/externalTally.js — read-only mirror of an externally-maintained
// Google Sheet, via the real Sheets API v4 (service-account auth), for the
// experimental "Tally" tab. This is intentionally separate from
// lib/tallyState.js's collaborative groups/teams/matches model — it's a
// live view of someone else's spreadsheet, not data this app owns or
// writes to.
//
// Switched from parsing the published "publish to web" XLSX export to the
// real API: that public export is served through a CDN that can lag or
// serve inconsistent snapshots for a while after an edit (a whole saga of
// flapping/stale-read bugs came from that), whereas the API reads straight
// from Sheets' live backend — no propagation delay, no CDN inconsistency.
//
// Polls on a timer (not per-request) so N browsers with the Tally tab open
// don't turn into N x as many requests to Google. The source sheet is
// changeable at runtime from Settings (setSourceUrl) and persisted to
// tally_sheet_config.json so it survives a restart.
const fs = require('fs');
const path = require('path');
const { getAccessToken } = require('./googleSheetsAuth');
const liveTally = require('./liveTally');
const rosterLayer = require('./rosterLayer');

const CONFIG_FILE = path.join(__dirname, '..', 'tally_sheet_config.json');
const DEFAULT_SPREADSHEET_ID = '1SL9GAC15zpUgPVLiTPvGGfTYnvI4u_h_DsKs7q_jyNU';
// Google allows 60 reads a minute: one values read every 1.5s (40) + the tab names every 30s (2) = 42.
const POLL_MS = 1500, TITLES_MS = 30000, QUOTA_WAIT_MS = 10000;

let spreadsheetId = DEFAULT_SPREADSHEET_ID;
let sourceUrl = 'https://docs.google.com/spreadsheets/d/' + DEFAULT_SPREADSHEET_ID + '/edit';

if (fs.existsSync(CONFIG_FILE)) {
  try {
    const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (saved && saved.spreadsheetId) {
      spreadsheetId = saved.spreadsheetId;
      sourceUrl = saved.sourceUrl || sourceUrl;
    }
  } catch (e) {
    console.warn('[externalTally] Could not parse tally_sheet_config.json, using default sheet');
  }
}

let cache = { sheets: [], rosterRows: null, commentRows: null, fetchedAt: null, error: null, sourceUrl: sourceUrl };
const recalled = liveTally.recallSquads(spreadsheetId); // only while Tally (Experimental) is the source
if (recalled) cache = { sheets: recalled.sheets, rosterRows: recalled.rosterRows, commentRows: recalled.commentRows, fetchedAt: recalled.at, error: null, sourceUrl: sourceUrl };
let fetchInFlight = false;
let titleCache = { id: null, at: 0, titles: [] }; // tab names, so a poll is one request instead of two
let waitUntil = 0; // over the quota (429): pause instead of hammering

function isEmptyCell(v) { return v === '' || v === null || v === undefined; }

function trimTrailingEmptyRows(rows) {
  let end = rows.length;
  while (end > 0 && rows[end - 1].every(isEmptyCell)) end--;
  return rows.slice(0, end);
}

// The Sheets API omits trailing empty cells in a row instead of padding
// them out — restore each row to the sheet's full column count so column
// indices line up the same way the rest of this file (and the client)
// expect, matching how the previous XLSX-based reader behaved.
function padRows(rows, width) {
  return rows.map(function (row) {
    return row.length >= width ? row : row.concat(Array(width - row.length).fill(''));
  });
}

// This tally format always starts with a "Squad" / "Members IGN" header
// followed by one 5-column block (P/K/TKP/PS/spacer) per map. Detecting by
// that content signature — not by sheet name — means a newly added sheet
// (e.g. a "Group Stage D" for a bigger bracket) shows up automatically with
// no code change, while unrelated helper tabs in the same workbook (room
// slot assignments, a standings scratchpad, anything not in this format)
// are silently skipped instead of rendering as a garbled table.
function isTallySheet(rows) {
  const header = rows[0] || [];
  return String(header[0] || '').trim().toLowerCase() === 'squad';
}

// The 'Squad' cell got wiped on a live Group tab once and the whole group vanished. An empty first cell followed by
// 'Region' and 'Members IGN' is still this format: put the word back, so the column positions stay right too.
function restoreSquadHeader(rows) {
  const header = rows[0] || [];
  const text = function (v) { return String(v == null ? '' : v).trim().toLowerCase(); };
  if (!text(header[0]) && text(header[1]) === 'region' && text(header[2]) === 'members ign') header[0] = 'Squad';
}

// Row 0 has a label only in the first column of each block (e.g. "Map 3
// TPP") with the rest of that block's columns left blank (a real merged
// cell, read back this way by the API too) — this collapses those runs
// back into {label, span} groups so the client can render a single
// <th colspan> per block instead of the raw blank-padded row.
function buildHeaderGroups(row) {
  const groups = [];
  for (let i = 0; i < row.length; i++) {
    if (isEmptyCell(row[i])) continue;
    let span = 1;
    while (i + span < row.length && isEmptyCell(row[i + span])) span++;
    groups.push({ label: String(row[i]), span });
    i += span - 1;
  }
  return groups;
}

// Group-stage/Playoffs/Grand Finals tabs have a map-name dropdown cell right
// after each "Map N" header, so row 0 reads [Map 1][<name>][Map 2][<name>]...
// — the name comes back from buildHeaderGroups as the group right after a
// "Map N" group. Qualifier tabs have no dropdown (Map 1 is followed by the
// "Total..." group), so those get name: null. Returns
// [{ map, name, startCol }] where startCol is the block's first column.
function buildMapNames(headerGroups) {
  const out = [];
  let offset = 0;
  for (let i = 0; i < headerGroups.length; i++) {
    const g = headerGroups[i];
    // Playoffs also has split lobbies labelled "Map 2.1" / "Map 2.2" — same
    // block shape, so they count as maps too (their names add up per name).
    const m = /^Map (\d+(?:\.\d+)?)$/.exec(g.label);
    if (m) {
      const next = headerGroups[i + 1];
      const hasName = next && g.span === 1 && !/^Map \d+(?:\.\d+)?$/.test(next.label) && !/^Total/.test(next.label);
      out.push({ map: parseFloat(m[1]), name: hasName ? String(next.label).trim() : null, startCol: offset });
    }
    offset += g.span;
  }
  return out;
}

// A1-notation range that's JUST a sheet title (no "!A1:B2" suffix) is
// supposed to mean "the whole sheet" — but if the title itself happens to
// also be valid A1 cell/range syntax (a tab literally named "Q1", "A1",
// "B2", etc. — exactly what a "Qualifiers" tab often gets shortened to),
// the Sheets API resolves the ambiguity in favor of the CELL reading
// instead: 'Q1'!Q1, a single cell, which then 400s as out of grid bounds
// for a sheet with no column Q. Single-quoting the title removes the
// ambiguity (it's always valid A1 syntax for "reference this sheet by
// name," title-looks-like-a-cell or not) — doubling any embedded quote is
// the standard A1 escape for a literal quote inside a quoted sheet name.
function quoteSheetName(name) {
  return "'" + String(name).replace(/'/g, "''") + "'";
}

// Accepts either a full Google Sheets URL (any of its usual forms) or a
// bare spreadsheet ID pasted directly.
function extractSpreadsheetId(input) {
  const trimmed = (input || '').trim();
  const m = trimmed.match(/\/d\/([a-zA-Z0-9-_]+)/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9-_]+$/.test(trimmed)) return trimmed;
  return null;
}

async function sheetsApiGet(url) {
  const token = await getAccessToken();
  const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) {
    const body = await res.text();
    let message = body;
    try { message = JSON.parse(body).error.message; } catch (e) { /* not JSON, use raw body as-is */ }
    throw new Error('HTTP ' + res.status + ': ' + message);
  }
  return res.json();
}

// Does the actual fetch-metadata + batchGet-values + parse work for a given
// spreadsheet id. Deliberately has no knowledge of `fetchInFlight` or the
// module-level `cache`/`spreadsheetId` — both the scheduled poller AND
// setSourceUrl's validation call this directly, so validating a NEW id can
// never be silently skipped just because a background poll of the OLD id
// happens to be in flight at that moment (that was a real bug: it let a
// bogus id through as "ok" once, because the skip returned undefined and
// the caller mistook untouched leftover state for a successful validation).
async function fetchSheetsData(id) {
  const apiBase = 'https://sheets.googleapis.com/v4/spreadsheets/' + id;
  let titles = titleCache.titles;
  if (titleCache.id !== id || Date.now() - titleCache.at > TITLES_MS) {
    const meta = await sheetsApiGet(apiBase + '?fields=' + encodeURIComponent('sheets.properties.title'));
    titles = (meta.sheets || []).map(function (s) { return s.properties.title; });
    titleCache = { id: id, at: Date.now(), titles: titles };
  }
  if (titles.length === 0) return { sheets: [], rosterRows: null, commentRows: null };

  const rangesQuery = titles.map(function (t) { return 'ranges=' + encodeURIComponent(quoteSheetName(t)); }).join('&');
  const values = await sheetsApiGet(
    apiBase + '/values:batchGet?' + rangesQuery + '&valueRenderOption=UNFORMATTED_VALUE'
  );

  const sheets = [];
  let rosterRows = null;
  let commentRows = null;
  (values.valueRanges || []).forEach(function (vr, i) {
    const raw = vr.values || [];
    // The "Roster" tab (any casing) is a different-purpose sheet — a
    // team-to-group listing, not a per-map kill tally — so it's captured
    // separately here (raw, unpadded/untrimmed) instead of going through
    // isTallySheet()'s "Squad" header check, which it would fail anyway.
    if (String(titles[i] || '').trim().toLowerCase() === 'roster') {
      rosterRows = raw;
      return;
    }
    // "Dynamic Comments" — Name / Comments / Platform rows for the Dynamic
    // tab's comment picker. Raw rows, header included; routes/devapi.js
    // parses them. Not a tally sheet, so it's captured before isTallySheet().
    if (String(titles[i] || '').trim().toLowerCase() === 'dynamic comments') {
      commentRows = raw;
      return;
    }
    restoreSquadHeader(raw);
    if (!isTallySheet(raw)) return;
    const width = raw.reduce(function (max, r) { return Math.max(max, r.length); }, 0);
    const rows = trimTrailingEmptyRows(padRows(raw, width));
    const headerGroups = buildHeaderGroups(rows[0] || []);
    sheets.push({
      name: titles[i],
      headerGroups: headerGroups,
      mapNames: buildMapNames(headerGroups),
      subHeader: rows[1] || [],
      dataRows: rows.slice(2),
    });
  });
  return { sheets: sheets, rosterRows: rosterRows, commentRows: commentRows };
}

async function fetchAndParse() {
  if (fetchInFlight || Date.now() < waitUntil) return;
  fetchInFlight = true;
  try {
    const result = await fetchSheetsData(spreadsheetId);
    cache = { sheets: result.sheets, rosterRows: result.rosterRows, commentRows: result.commentRows, fetchedAt: Date.now(), error: null, sourceUrl: sourceUrl };
    if (liveTally.getSource() === 'live') liveTally.rememberSquads(spreadsheetId, result);
  } catch (e) {
    titleCache.at = 0; // a renamed / deleted tab makes the values read fail: ask for the names again next time
    if (/^HTTP 429/.test(String(e && e.message))) waitUntil = Date.now() + QUOTA_WAIT_MS;
    // Keep serving the last good snapshot through a transient fetch/parse
    // failure — only the error flag changes, so the client can show a
    // "stale, last updated at..." banner instead of the table going blank.
    cache = { sheets: cache.sheets, rosterRows: cache.rosterRows, commentRows: cache.commentRows, fetchedAt: cache.fetchedAt, error: String((e && e.message) || e), sourceUrl: sourceUrl };
  } finally {
    fetchInFlight = false;
  }
}

// A project can restrict which Tally sheet tabs exist for it with
// projects/<id>/tally_tabs.json ({ tabs: [names] }) — e.g. Community
// Gladiators only ever uses its group/BR-finals tabs. No file = all tabs.
function allowedTabs() {
  try {
    const id = require('./projects').getActiveProject();
    if (!id) return null;
    const f = path.join(__dirname, '..', 'projects', id, 'tally_tabs.json');
    if (!fs.existsSync(f)) return null;
    const list = JSON.parse(fs.readFileSync(f, 'utf8')).tabs;
    return Array.isArray(list) ? list.map(function (n) { return String(n).trim().toLowerCase(); }) : null;
  } catch (e) { return null; }
}
// projects/<id>/mp5v5_extra_teams.json ({ only: [names], teams: [{ name, tag, region, players }] }) — "only" is the
// final list of MP 5v5 teams (any other team on the sheet is left out); "teams" are the ones that play but are
// not on the sheet's Roster tab. They are added under the "MP 5v5 Team" table here, so every list that reads the roster
// (Match Board, Bracket, Champion) gets them. A team that is on the sheet too is skipped: the sheet wins.
// "renames" ({ team: { oldIGN: newIGN } }) swaps a player's changed IGN for that team only, while the sheet has the old one.
function withExtraTeams(rows) {
  try {
    if (!rows || !rows.length) return rows;
    const id = require('./projects').getActiveProject();
    if (!id) return rows;
    const f = path.join(__dirname, '..', 'projects', id, 'mp5v5_extra_teams.json');
    if (!fs.existsSync(f)) return rows;
    const text = function (v) { return String(v == null ? '' : v).trim(); };
    const hdr = rows[0].map(text), col = hdr.findIndex(function (h) { return /^mp\s*5v5/i.test(h); });
    if (col < 0) return rows;
    let end = col + 1; // the table runs right until a blank or "#" header
    while (end < hdr.length && hdr[end] && hdr[end] !== '#') end++;
    const width = end - col, key = function (n) { return text(n).toLowerCase(); };
    const cfg = JSON.parse(fs.readFileSync(f, 'utf8'));
    let list = rows.slice(1).filter(function (r) { return text(r[col]); }).map(function (r) {
      return Array.from({ length: width }, function (_, k) { return r[col + k] == null ? '' : r[col + k]; });
    });
    const renames = {};
    Object.keys(cfg.renames || {}).forEach(function (t) { renames[key(t)] = cfg.renames[t]; });
    list.forEach(function (r) {
      const map = renames[key(r[0])];
      if (map) for (let k = 1; k < r.length; k++) if (Object.prototype.hasOwnProperty.call(map, text(r[k]))) r[k] = map[text(r[k])];
    });
    (cfg.teams || []).forEach(function (t) {
      if (!text(t.name) || list.some(function (r) { return key(r[0]) === key(t.name); })) return;
      const players = (t.players || []).slice();
      list.push(hdr.slice(col, end).map(function (h, k) {
        return k === 0 ? t.name : /^clan\s*tag$/i.test(h) ? t.tag || '' : /^region$/i.test(h) ? t.region || ''
          : /^(player\s*\d+|substitute)$/i.test(h) ? players.shift() || '' : '';
      }));
    });
    const only = (cfg.only || []).map(key);
    if (only.length) {
      list = list.filter(function (r) { return only.indexOf(key(r[0])) !== -1; })
        .sort(function (x, y) { return only.indexOf(key(x[0])) - only.indexOf(key(y[0])); });
    }
    const out = rows.map(function (r) { return r.slice(); });
    for (let i = 1; i <= list.length || i < out.length; i++) {
      if (!out[i]) out.push([]);
      const row = out[i], src = list[i - 1];
      if (!src && row.length <= col) continue;
      while (row.length < col) row.push('');
      for (let k = 0; k < width; k++) row[col + k] = src ? src[k] : '';
    }
    return out;
  } catch (e) { return rows; }
}
// The Google Sheet with the Roster tab's changes on it (lib/rosterLayer.js), but not the hand-entered scores. Only html/tally-live.html's routes need this; everything else uses get().
function getSheet() {
  const allow = allowedTabs();
  const sheets = !allow ? cache.sheets : cache.sheets.filter(function (sh) { return allow.indexOf(String(sh.name).trim().toLowerCase()) !== -1; });
  return Object.assign({}, cache, {
    rosterRows: rosterLayer.applyRoster(withExtraTeams(cache.rosterRows)),
    sheets: rosterLayer.applySheets(sheets, liveTally.rev(), function (tab, names) { return liveTally.hasKills(spreadsheetId, tab, names); }),
    rosterKey: rosterLayer.changes().key,
  });
}

// What every overlay reads: the sheet, or the same sheet carrying the hand-entered scores when Settings' Tally Source is
// Tally (Experimental) — see lib/liveTally.js.
function get() {
  const data = getSheet();
  if (liveTally.getSource() !== 'live') return data;
  return Object.assign({}, data, { sheets: liveTally.sheetsWithScores(spreadsheetId, data) });
}

// Switches the source sheet at runtime (Settings tab) and persists the
// choice. Validates with its OWN independent fetch (fetchSheetsData, not
// the guarded fetchAndParse) before committing anything — if that fails
// (bad ID, not shared with the service account, wrong API enabled, etc.),
// nothing about the current working sheet is touched at all.
async function setSourceUrl(rawInput) {
  const id = extractSpreadsheetId(rawInput);
  if (!id) return { ok: false, error: "Couldn't find a spreadsheet ID in that URL." };

  let result;
  try {
    result = await fetchSheetsData(id);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }

  spreadsheetId = id;
  sourceUrl = (rawInput || '').trim();
  cache = { sheets: result.sheets, rosterRows: result.rosterRows, commentRows: result.commentRows, fetchedAt: Date.now(), error: null, sourceUrl: sourceUrl };

  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ spreadsheetId: spreadsheetId, sourceUrl: sourceUrl }, null, 2));
  } catch (e) {
    console.warn('[externalTally] Could not write tally_sheet_config.json');
  }
  return { ok: true };
}

fetchAndParse();
setInterval(fetchAndParse, POLL_MS);

// Is this IGN written anywhere on the Google Sheet (or in mp5v5_extra_teams.json), before the Roster tab's changes?
function onSheet(name) {
  const n = String(name).trim().normalize('NFC'), hit = function (rows) { return (rows || []).some(function (r) { return r.some(function (v) { return typeof v === 'string' && v.trim().normalize('NFC') === n; }); }); };
  return hit(withExtraTeams(cache.rosterRows)) || cache.sheets.some(function (s) { return hit(s.dataRows); });
}

module.exports = { onSheet, get, getSheet, getBook: function () { return spreadsheetId; }, setSourceUrl };
