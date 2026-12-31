// lib/tallyRoster.js — derives the whole-tournament roster (teams, players,
// kills, and the score breakdown) from lib/externalTally.js's parsed
// sheets. A squad appearing in more than one sheet (advanced from a Group
// Stage into Grand Finals, etc.) is merged into one entry — same rule the
// Roster page already used, now centralized here so both the page and the
// /api/roster JSON endpoint compute it exactly the same way.
const externalTally = require('./externalTally');
const tallyState    = require('./tallyState');
const matchState    = require('./matchState');
const elimsMap      = require('./elimsMap');
const playoffs      = require('./playoffs');
const projects      = require('./projects');

function findColumnsByLabel(subHeader, label) {
  const cols = [];
  (subHeader || []).forEach(function (v, i) { if (String(v).trim() === label) cols.push(i); });
  return cols;
}

// The column where a header-group with this exact label starts — that's
// where its real value lives on a team's leader row (a "Total Scores"
// 2-column group's second cell is just leftover legend text, not data).
function findGroupStartColumn(headerGroups, label) {
  let offset = 0;
  for (let i = 0; i < headerGroups.length; i++) {
    if (headerGroups[i].label === label) return offset;
    offset += headerGroups[i].span;
  }
  return null;
}

// A Qualifiers sheet (a "Qualifier N" tab) always has exactly one "Map N"
// header group — the tab itself IS the map, so there's nothing to
// disambiguate and matchState's global match/day counter doesn't mean
// anything on that kind of tab. A Groupstage/Playoffs/Grand Finals sheet
// is the opposite: ONE tab covers a whole best-of-N series, with a
// separate "Map 1", "Map 2", ... header group per map actually played —
// there, `targetMap` (matchState's `match` field, the Match Board's "Map
// N" picker) is exactly which one of those groups to read. Pass it when
// the caller has one; if it's missing, or doesn't match anything on this
// sheet (a Qualifiers tab, or a Groupstage sheet that hasn't reached that
// map yet), this falls back to whichever "Map N" group appears first —
// the old behavior, still correct for the one-map-per-tab case. Used by
// getLiveSheetStandings (ingame scoreboard's currentMapKills) and
// getCurrentMapStandings (Map Ranking / Slot Teams) below.
function findMapGroupStartColumn(headerGroups, targetMap) {
  const targetLabel = targetMap ? ('Map ' + targetMap) : null;
  let offset = 0;
  let firstMapOffset = null;
  for (let i = 0; i < headerGroups.length; i++) {
    if (/^Map \d+$/.test(headerGroups[i].label)) {
      if (firstMapOffset === null) firstMapOffset = offset;
      if (targetLabel && headerGroups[i].label === targetLabel) return offset;
    }
    offset += headerGroups[i].span;
  }
  return firstMapOffset;
}

function round2(n) { return Math.round(n * 100) / 100; }

// What the Match Board's current "Map N" means on a given tally sheet:
// { map, startCol, allowed }. map = label to report (a number, or "2.1" in
// Playoffs); startCol = first column of that map's P/K/TKP/PS block (null =
// not on this sheet); allowed = Set of lower-cased squad names that are
// featured on this map, or null for every squad.
// Stage = Playoffs is different from every other stage: `match` is an
// index into the sheet's map blocks IN SHEET ORDER (Map 1, 2.1, 2.2, 3,
// ...), and a `.1`/`.2` block only features its lobby's squads — see
// lib/playoffs.js. Any other stage keeps the old number-based lookup.
function resolveCurrentMap(sheet) {
  const ms = matchState.get() || {};
  if (String(ms.stage || '').trim().toLowerCase() === 'playoffs') {
    const blocks = playoffs.mapBlocks(sheet.headerGroups);
    const block = blocks[(parseInt(ms.match, 10) || 1) - 1] || null;
    return { map: block ? block.label : null, startCol: block ? block.startCol : null, allowed: playoffs.lobbyTeamSet(block) };
  }
  const n = getSheetMapNumber();
  return { map: n, startCol: findMapGroupStartColumn(sheet.headerGroups, n), allowed: null };
}
function isAllowedSquad(allowed, squadName) {
  return !allowed || allowed.has(String(squadName).trim().toLowerCase());
}

// Broadcast map number (Match Board's "Map N", 1-6 — two maps per crossover
// matchup: 1-2 = first matchup, 3-4 = second, 5-6 = third) -> the "Map N"
// column on that matchup's own tally sheet. Hardcoded for Groupstage:
//   Day 1: broadcast maps 1-6 each play their matchup's Map 1 / Map 2
//          (odd -> Map 1, even -> Map 2).
//   Day 2: same matchups replay as Map 3 / Map 4 (odd -> Map 3, even -> Map 4).
// Any other stage (Playoffs, Grand Finals...) keeps the raw number.
function getSheetMapNumber() {
  const ms = matchState.get() || {};
  const match = ms.match;
  if (!/^groupstage/i.test(String(ms.stage || '').trim())) return match;
  const n = parseInt(match, 10);
  if (!(n >= 1)) return match;
  // Community Gladiators: each group has its own tab with Map 1..N, while the
  // Match Board numbers maps straight through all groups (A = 1-3, B = 4-6...).
  // The sheet map is this row's position within its own group.
  if (projects.getActiveKind() === 'community-gladiators') {
    const rows = ms.todayMaps || [];
    const group = String((rows[n - 1] || {}).groupMatch || '').trim();
    if (!group) return n;
    return rows.slice(0, n).filter(function (r) { return String(r.groupMatch || '').trim() === group; }).length;
  }
  const day2 = parseInt(ms.day, 10) === 2;
  return ((n - 1) % 2) + 1 + (day2 ? 2 : 0);
}

// The "Roster" tab is laid out as repeating 3-column blocks — [GroupLetter,
// TeamName, PlayerName] — one block per group, side by side (no blank
// spacer columns between them, unlike the map-tally sheets). The group
// letter is written only once, in the very first data row of its block;
// every squad listed anywhere below in that same 3-column block belongs to
// that same group. This became necessary once the group-stage sheets
// stopped being one-per-group (they're now crossover matchups like
// "A + B", "C + D") — sheet name alone no longer tells you a team's group,
// so this tab is the authoritative source instead.
// Returns a Map of teamName -> group letter.
function parseTeamGroups(rosterRows) {
  const teamToGroup = new Map();
  if (!rosterRows || !rosterRows.length) return teamToGroup;

  const totalCols = rosterRows.reduce(function (max, r) { return Math.max(max, r.length); }, 0);
  const blockCount = Math.floor(totalCols / 3);
  if (soloMode()) return teamToGroup;   // the solo final has no groups

  for (let b = 0; b < blockCount; b++) {
    const letterCol = b * 3, teamCol = b * 3 + 1;
    const letter = String((rosterRows[0] || [])[letterCol] || '').trim();
    if (!letter) continue;

    rosterRows.forEach(function (row) {
      const teamName = String(row[teamCol] == null ? '' : row[teamCol]).trim();
      if (teamName) teamToGroup.set(teamName, letter);
    });
  }
  return teamToGroup;
}

// Country code per team from the Roster tab — same 3-column blocks as
// parseTeamGroups, but in each block's MIDDLE column a team's name sits on
// one row with its country code (PH, MY, ...) directly underneath it.
// This is the source for stats that need a player's country (e.g. the
// Eliminations/Map overlay's flag); the individual tally sheets keep their
// own Region cell and aggregateTeamsFromSheets still reads that. Returns a
// Map of teamName -> country code.
// Every country/region code the overlays show goes through here: the sheet says "TW",
// the broadcast wants "TWHK" (Taiwan / Hong Kong share one slot). Add other overrides here.
const COUNTRY_CODE_OVERRIDES = { TW: 'TWHK' };
function fixCountryCode(code) {
  const c = String(code == null ? '' : code).trim();
  const up = c.toUpperCase();
  return COUNTRY_CODE_OVERRIDES[up] || (c ? up : '');
}
function parseTeamCountries(rosterRows) {
  const teamToCountry = new Map();
  if (!rosterRows || !rosterRows.length) return teamToCountry;
  const totalCols = rosterRows.reduce(function (max, r) { return Math.max(max, r.length); }, 0);
  const cell = function (r, c) { return String((rosterRows[r] || [])[c] == null ? '' : rosterRows[r][c]).trim(); };
  for (let b = 0; b * 3 < totalCols; b++) {
    const col = b * 3 + 1;
    for (let r = 0; r < rosterRows.length - 1; r++) {
      const name = cell(r, col), code = cell(r + 1, col);
      if (name && /^[A-Za-z]{2,4}$/.test(code)) { teamToCountry.set(name, fixCountryCode(code)); r++; }
    }
  }
  // A squad added on the Roster tab without a group is only in the "BR Squad" table.
  const hdr = (rosterRows[0] || []).map(function (h) { return String(h == null ? '' : h).trim(); });
  const sq = hdr.findIndex(function (h) { return /^br\s*squad/i.test(h); }), rg = sq < 0 ? -1 : hdr.findIndex(function (h, i) { return i > sq && /^region$/i.test(h); });
  if (rg > 0) for (let r = 1; r < rosterRows.length; r++) if (cell(r, sq) && cell(r, rg) && !teamToCountry.has(cell(r, sq))) teamToCountry.set(cell(r, sq), fixCountryCode(cell(r, rg)));
  return teamToCountry;
}

// Merges teams across whichever `sheets` are passed in — the full roster
// passes every tally sheet; getGroupStageQualifiers() passes only the
// group-stage ones. Same merge-by-name, sum-across-sheets rule either way.
function aggregateTeamsFromSheets(sheets, teamToGroup) {
  const byTeam = new Map(); // squad name -> { name, appearances:Set, players:Map(name->kills), totalScore, killPoints }

  sheets.forEach(function (sheet) {
    const killCols = findColumnsByLabel(sheet.subHeader, 'K');
    // One 'P' (placement) column per Map N group on the sheet — a team's
    // GW (# of maps they placed 1st on) is counted off the leader row's
    // value in EACH of these, not just the first map.
    const placeCols = findColumnsByLabel(sheet.subHeader, 'P');
    const totalKillPointsCol = findGroupStartColumn(sheet.headerGroups, 'Total\nKill Points');
    const totalScoreCol = findGroupStartColumn(sheet.headerGroups, 'Total\nScores');
    // Squad/Members IGN used to always be columns A/B, but a Region column
    // inserted at B shifted Members IGN to C on every tally sheet — look
    // these up by their own header label (same as the Total columns above)
    // instead of a fixed index, so a future column insertion doesn't
    // silently break kill attribution again. Falls back to the old fixed
    // positions only if a sheet is somehow missing those exact headers.
    const squadCol  = findGroupStartColumn(sheet.headerGroups, 'Squad');
    const regionCol = findGroupStartColumn(sheet.headerGroups, 'Region');
    const playerCol = findGroupStartColumn(sheet.headerGroups, 'Members IGN');
    const squadColIdx  = squadCol  !== null ? squadCol  : 0;
    const playerColIdx = playerCol !== null ? playerCol : 1;

    let current = null;
    sheet.dataRows.forEach(function (row) {
      const squadName = String(row[squadColIdx] == null ? '' : row[squadColIdx]).trim();
      const playerName = String(row[playerColIdx] == null ? '' : row[playerColIdx]).trim();
      if (squadName) {
        current = byTeam.get(squadName);
  if (!current) {
          current = { name: squadName, region: '', appearances: new Set(), players: new Map(), totalScore: 0, killPoints: 0, wins: 0, mapsPlayed: 0 };
          byTeam.set(squadName, current);
        }
        current.appearances.add(sheet.name);
        if (!current.region && regionCol !== null && row[regionCol] != null) {
          const region = fixCountryCode(row[regionCol]);
          if (region) current.region = region;
        }
        // These "Total ..." values only live on a team's leader row — they
        // already represent that WHOLE sheet's total for the team, so we
        // add each sheet's leader-row value once per sheet the team appears in.
        if (totalKillPointsCol !== null && typeof row[totalKillPointsCol] === 'number') current.killPoints += row[totalKillPointsCol];
        if (totalScoreCol !== null && typeof row[totalScoreCol] === 'number') current.totalScore += row[totalScoreCol];
        // A map counts as played for this team when its P (placement) cell
        // on the leader row holds a number — a blank K means 0 kills, not
        // "didn't play", so K can't be used for this.
        current.mapsPlayed += placeCols.reduce(function (sum, c) { return sum + (typeof row[c] === 'number' ? 1 : 0); }, 0);
        current.wins += placeCols.reduce(function (sum, c) { return sum + (row[c] === 1 || row[c] === '1' ? 1 : 0); }, 0);
      }
      if (!current || !playerName) return;
      const kills = killCols.reduce(function (sum, c) { return sum + (typeof row[c] === 'number' ? row[c] : 0); }, 0);
      current.players.set(playerName, (current.players.get(playerName) || 0) + kills);
    });
  });

  return Array.from(byTeam.values()).map(function (t) {
    const players = Array.from(t.players.entries()).map(function (entry) { return { name: entry[0], kills: entry[1] }; });
    const totalKills = players.reduce(function (sum, p) { return sum + p.kills; }, 0);
    const killPoints = round2(t.killPoints);
    const totalScore = round2(t.totalScore);
    const placementPoints = round2(totalScore - killPoints);
    return {
      name: t.name,
      region: t.region || '',
      group: teamToGroup.get(t.name) || null,
      totalKills: totalKills,
      killPoints: killPoints,
      placementPoints: placementPoints,
      totalScore: totalScore,
      wins: t.wins || 0,
      mapsPlayed: t.mapsPlayed || 0,
      appearances: Array.from(t.appearances),
      players: players,
    };
  });
}

// Keeps only the given squads' rows from a sheet (a team's leader row PLUS
// its player sub-rows, which have no Squad value of their own — same
// leader-row-then-blank-rows grouping aggregateTeamsFromSheets itself
// walks) — everything else on file/keeps the sheet's own headerGroups/
// subHeader untouched, since only dataRows determines who counts.
function filterSheetToTeams(sheet, keepNames) {
  const squadCol = findGroupStartColumn(sheet.headerGroups, 'Squad');
  const squadColIdx = squadCol !== null ? squadCol : 0;
  const keep = new Set(keepNames);
  let currentKeep = false;
  const dataRows = sheet.dataRows.filter(function (row) {
    const squadName = String(row[squadColIdx] == null ? '' : row[squadColIdx]).trim();
    if (squadName) currentKeep = keep.has(squadName);
    return currentKeep;
  });
  return Object.assign({}, sheet, { dataRows: dataRows });
}

// This one Qualifier sheet's own rank 1 and rank 2 team names — same
// scoring/tiebreak rule as getQualifiedTeamsStandings below, just names
// only (no rank/qualifier-number wrapper needed here).
function getQualifierTopTeamNames(sheet, teamToGroup) {
  const teams = aggregateTeamsFromSheets([sheet], teamToGroup);
  teams.sort(function (a, b) { return b.totalScore - a.totalScore || (b.wins || 0) - (a.wins || 0) || b.killPoints - a.killPoints || a.name.localeCompare(b.name); });
  return teams.slice(0, 2).map(function (t) { return t.name; });
}

// The full-tournament roster — every squad found anywhere, merged across
// sheets — EXCEPT a Qualifier sheet only contributes its own rank 1/2
// team (the two who actually advanced); every team that didn't place top
// 2 on its Qualifier is dropped from this view entirely, on that sheet
// only, so a team eliminated in Qualifiers doesn't inflate the
// full-tournament roster with a match it didn't advance from. Every
// other sheet (Groupstage crossover tabs, Playoffs, Grand Finals) still
// counts every team in it, unchanged — this restriction is Qualifiers-
// only, matched by exact tab name so it can't accidentally catch a
// differently-named sheet.
const QUALIFIER_SHEET_NAME_RE = /^Qualifier \d+$/;
// The "Showmatch" tab is an exhibition: its own stage on the Match Board
// (see getEffectiveLiveTallyTab), but it must NEVER count toward any
// tournament-wide number — its squads ("Showmatch 1" ...) aren't real
// tournament teams and its players are the same people already counted on
// their real squads. Excluded from the roster, the all-sheets stats scope
// and every "group stage" aggregate (isGroupStageSheet below).
const SHOWMATCH_SHEET_RE = /^show\s*match$/i;
// Community Gladiators: BR Solo and BR Squad are two competitions on one spreadsheet. In BR Solo mode only the solo tab
// counts for rosters, rankings and head to heads; in every other mode it never does. Other projects: no change.
const SOLO_SHEET_RE = /^solo\s+br/i;
const soloMode = function () { return require('./mapMvp').currentMode() === 'BRSOLO'; };
function modeSheets(sheets) {
  if (projects.getActiveKind() !== 'community-gladiators') return sheets;
  const solo = soloMode();
  return sheets.filter(function (s) { return SOLO_SHEET_RE.test(String(s.name).trim()) === solo; });
}
function buildRoster() {
  const data = externalTally.get();
  const teamToGroup = parseTeamGroups(data.rosterRows);
  const sheets = modeSheets(data.sheets).filter(function (s) { return !SHOWMATCH_SHEET_RE.test(String(s.name).trim()); }).map(function (sheet) {
    if (!QUALIFIER_SHEET_NAME_RE.test(sheet.name) || !sheetHasData(sheet)) return sheet;
    return filterSheetToTeams(sheet, getQualifierTopTeamNames(sheet, teamToGroup));
  });
  const teams = aggregateTeamsFromSheets(sheets, teamToGroup);
  return { teams: teams, fetchedAt: data.fetchedAt, error: data.error };
}

// The 6 possible 2-group crossover matchups for a 4-group (A–D) Groupstage
// — used by the Roster page's "Group Total" filter. An explicit allow-list
// (not "every sheet except the ones I know aren't this", the way
// NON_GROUP_STAGE_SHEETS below works) — a typo'd or since-renamed sheet
// should silently NOT count here rather than silently DO count, since
// this list is also the only thing standing between this view and
// accidentally including Qualifiers/Playoffs/Grand Finals data.
const GROUP_CROSSOVER_SHEETS = ['A + B', 'C + D', 'A + C', 'B + D', 'A + D', 'B + C'];

// Team totals summed ONLY across whichever of the 6 group-crossover
// sheets above actually exist right now — same merge-across-sheets shape
// aggregateTeamsFromSheets always returns, just scoped to those sheets
// instead of the whole tournament.
function getGroupTotalRoster() {
  const data = externalTally.get();
  const teamToGroup = parseTeamGroups(data.rosterRows);
  const sheets = data.sheets.filter(function (s) { return GROUP_CROSSOVER_SHEETS.indexOf(s.name) !== -1; });
  const teams = aggregateTeamsFromSheets(sheets, teamToGroup);
  teams.sort(function (a, b) { return b.totalScore - a.totalScore || (b.wins || 0) - (a.wins || 0) || b.killPoints - a.killPoints || a.name.localeCompare(b.name); });
  return { teams: teams, sourceSheets: sheets.map(function (s) { return s.name; }), fetchedAt: data.fetchedAt, error: data.error };
}

// Team totals from EXACTLY ONE named sheet — used by the Roster page's
// "Playoffs Teams" / "Grand Finals Teams" filters. These used to just
// filter the full-tournament `teams` list down to whoever's `appearances`
// included that sheet name, but that team's displayed stats were still
// their CUMULATIVE total across every sheet they'd ever appeared in
// (Qualifiers + Groupstage + this one all summed together), not their
// Playoffs/Grand Finals performance alone — same bug Group Total had
// before it got its own scoped aggregation (see getGroupTotalRoster
// above), just for a single sheet instead of 6.
function getSingleSheetRoster(sheetName) {
  const data = externalTally.get();
  const teamToGroup = parseTeamGroups(data.rosterRows);
  const sheet = data.sheets.find(function (s) { return s.name === sheetName; });
  const teams = aggregateTeamsFromSheets(sheet ? [sheet] : [], teamToGroup);
  teams.sort(function (a, b) { return b.totalScore - a.totalScore || (b.wins || 0) - (a.wins || 0) || b.killPoints - a.killPoints || a.name.localeCompare(b.name); });
  return { teams: teams, fetchedAt: data.fetchedAt, error: data.error };
}

// Stats tab: per-team + per-player numbers scoped to one stage. 'overall'
// is Groupstage + Playoffs + Grand Finals — Qualifiers are deliberately
// never included (explicit allow-list of sheets, same reasoning as
// GROUP_CROSSOVER_SHEETS). Teams are merged by name across the scoped
// sheets, same as everywhere else. Each player gets their team's
// mapsPlayed as their own (the sheet has no per-player participation
// signal — a blank K is 0 kills).
// Community Gladiators has one tab per group plus "Group BR Finals". A tab that isn't in the sheet is
// simply not found, so both tournaments' names can sit in the same lists.
const CG_GROUP_SHEETS = ['Group A', 'Group B', 'Group C', 'Group D'];
const STATS_SCOPES = {
  groupstage: GROUP_CROSSOVER_SHEETS.concat(CG_GROUP_SHEETS),
  playoffs: ['Playoffs'],
  grandfinals: ['Grand Finals', 'Group BR Finals'],
  overall: GROUP_CROSSOVER_SHEETS.concat(CG_GROUP_SHEETS, ['Playoffs', 'Grand Finals', 'Group BR Finals']),
};
// Per-map-NAME kills for one sheet, keyed off the dropdown value in each
// "Map N" header (sheet.mapNames, lib/externalTally.js). A map block's
// columns are P, K, TKP, PS starting at startCol. A map only counts as
// played for a team when its leader-row P cell is a number (blank K = 0
// kills). Returns Map(teamName -> { maps: {mapName: played}, kills:
// {mapName: n}, players: Map(playerName -> {mapName: kills}) }).
function perMapNameStats(sheet) {
  const out = new Map();
  const named = (sheet.mapNames || []).filter(function (m) { return m.name; });
  if (!named.length) return out;
  const squadCol = findGroupStartColumn(sheet.headerGroups, 'Squad');
  const playerCol = findGroupStartColumn(sheet.headerGroups, 'Members IGN');
  const squadIdx = squadCol !== null ? squadCol : 0;
  const playerIdx = playerCol !== null ? playerCol : 1;
  let cur = null;
  sheet.dataRows.forEach(function (row) {
    const squad = String(row[squadIdx] == null ? '' : row[squadIdx]).trim();
    const player = String(row[playerIdx] == null ? '' : row[playerIdx]).trim();
    if (squad) {
      cur = out.get(squad);
      if (!cur) { cur = { played: {}, kills: {}, wins: {}, players: new Map() }; out.set(squad, cur); }
      named.forEach(function (m) {
        if (typeof row[m.startCol] === 'number') cur.played[m.name] = (cur.played[m.name] || 0) + 1;
        // P (placement) = 1 on the team's leader row is a win ("zowned").
        if (row[m.startCol] === 1 || row[m.startCol] === '1') cur.wins[m.name] = (cur.wins[m.name] || 0) + 1;
      });
    }
    if (!cur) return;
    if (!player) return;
    const pk = cur.players.get(player) || {};
    named.forEach(function (m) {
      const k = typeof row[m.startCol + 1] === 'number' ? row[m.startCol + 1] : 0;
      pk[m.name] = (pk[m.name] || 0) + k;
      cur.kills[m.name] = (cur.kills[m.name] || 0) + k;
    });
    cur.players.set(player, pk);
  });
  return out;
}

function getStats(scope) {
  // 'all' = every tally sheet, Qualifiers included (not in STATS_SCOPES —
  // it has no allow-list). Used by the Total Elim Leaders overlay.
  const key = (scope === 'all' || scope === 'qualifiers' || STATS_SCOPES[scope]) ? scope : 'overall';
  const data = externalTally.get();
  const teamToGroup = parseTeamGroups(data.rosterRows);
  // 'qualifiers' = the Qualifier 1..N tabs only (Qualifier Elim Leaders).
  const sheets = soloMode() && key !== 'groupstage' && key !== 'qualifiers' && key !== 'playoffs' ? modeSheets(data.sheets)   // BR Solo has one tab only
    : key === 'all' ? modeSheets(data.sheets).filter(function (s) { return !SHOWMATCH_SHEET_RE.test(String(s.name).trim()); })
    : key === 'qualifiers' ? data.sheets.filter(function (s) { return QUALIFIER_SHEET_NAME_RE.test(s.name); })
    : data.sheets.filter(function (s) { return STATS_SCOPES[key].indexOf(s.name) !== -1; });
  // Merge per-map-name stats across the scoped sheets, by team then player.
  const perMap = new Map();
  sheets.forEach(function (sheet) {
    perMapNameStats(sheet).forEach(function (v, team) {
      let m = perMap.get(team);
      if (!m) { m = { played: {}, kills: {}, wins: {}, players: new Map() }; perMap.set(team, m); }
      Object.keys(v.wins).forEach(function (n) { m.wins[n] = (m.wins[n] || 0) + v.wins[n]; });
      Object.keys(v.played).forEach(function (n) { m.played[n] = (m.played[n] || 0) + v.played[n]; });
      Object.keys(v.kills).forEach(function (n) { m.kills[n] = (m.kills[n] || 0) + v.kills[n]; });
      v.players.forEach(function (pk, pname) {
        const e = m.players.get(pname) || {};
        Object.keys(pk).forEach(function (n) { e[n] = (e[n] || 0) + pk[n]; });
        m.players.set(pname, e);
      });
    });
  });
  const mapNameSet = new Set();
  const teams = aggregateTeamsFromSheets(sheets, teamToGroup).map(function (t) {
    const m = perMap.get(t.name) || { played: {}, kills: {}, wins: {}, players: new Map() };
    Object.keys(m.played).forEach(function (n) { mapNameSet.add(n); });
    return Object.assign({}, t, {
      byMap: Object.keys(m.played).reduce(function (acc, n) { acc[n] = { played: m.played[n], kills: m.kills[n] || 0, wins: m.wins[n] || 0 }; return acc; }, {}),
      players: t.players.map(function (p) {
        const pk = m.players.get(p.name) || {};
        return {
          name: p.name, kills: p.kills, mapsPlayed: t.mapsPlayed,
          // Player's kills on each map NAME their team played; "played"
          // is the team's count (no per-player participation in the sheet).
          byMap: Object.keys(m.played).reduce(function (acc, n) { acc[n] = { played: m.played[n], kills: pk[n] || 0 }; return acc; }, {}),
        };
      }),
    });
  });
  return { scope: key, mapNames: Array.from(mapNameSet).sort(), sourceSheets: sheets.map(function (s) { return s.name; }), teams: teams, fetchedAt: data.fetchedAt, error: data.error };
}

// Top players by kills on ONE map (picked by name — the sheet's per-map
// dropdown value, compared via elimsMap.mapKey so "Rebirth" matches
// "Rebirth Island"). Scope is Overall (Groupstage + Playoffs + Grand
// Finals, no Qualifiers). Ranked by kills on that map, then kills/map,
// then name. Powers the Eliminations/Map overlay (/api/eliminations-map).
function getTopPlayersOnMap(mapName, limit) {
  const want = elimsMap.mapKey(mapName);
  const stats = getStats('overall');
  const teamToCountry = parseTeamCountries(externalTally.get().rosterRows);
  const rows = [];
  stats.teams.forEach(function (t) {
    t.players.forEach(function (p) {
      Object.keys(p.byMap).forEach(function (n) {
        if (elimsMap.mapKey(n) !== want) return;
        const b = p.byMap[n];
        if (b.played > 0) rows.push({ name: p.name, team: t.name, country: teamToCountry.get(t.name) || t.region || '', kills: b.kills, maps: b.played, perMap: b.kills / b.played });
      });
    });
  });
  rows.sort(function (a, b) { return b.kills - a.kills || b.perMap - a.perMap || a.name.localeCompare(b.name); });
  return { map: mapName, players: rows.slice(0, limit || 5), fetchedAt: stats.fetchedAt, error: stats.error };
}

// Top teams by TOTAL POINTS (Overall scope: Groupstage + Playoffs + Grand
// Finals, no Qualifiers), each with how their points split between kill
// points (eliminations) and placement points. Ties: kill points, then name.
// Powers Team Point Percent (/api/team-point-percent).
function getTopTeamsByPoints(limit) {
  const stats = getStats('overall');
  const rows = stats.teams.map(function (t) {
    return { team: t.name, totalScore: t.totalScore, wins: t.wins || 0, killPoints: t.killPoints, placementPoints: t.placementPoints };
  }).filter(function (t) { return t.totalScore > 0; });
  rows.sort(function (a, b) { return b.totalScore - a.totalScore || (b.wins || 0) - (a.wins || 0) || b.killPoints - a.killPoints || a.team.localeCompare(b.team); });
  return { teams: rows.slice(0, limit || 5), fetchedAt: stats.fetchedAt, error: stats.error };
}

// Top players by TOTAL kills (Overall scope: Groupstage + Playoffs + Grand
// Finals, no Qualifiers — same scope as Team Point Percent) with each
// player's share of THEIR OWN TEAM's total kills (sum of the team's players'
// kills, so the % can never exceed 100). Ranked by kills, then fewer maps
// played, then name. Powers Point Contribution (/api/point-contribution).
function getTopPlayersContribution(limit) {
  const stats = getStats('overall');
  const rows = [];
  stats.teams.forEach(function (t) {
    const teamKills = t.players.reduce(function (sum, p) { return sum + (p.kills || 0); }, 0);
    t.players.forEach(function (p) {
      if (p.kills > 0) rows.push({ name: p.name, team: t.name, kills: p.kills, teamKills: teamKills, pct: teamKills > 0 ? p.kills / teamKills * 100 : 0, maps: p.mapsPlayed });
    });
  });
  rows.sort(function (a, b) { return b.kills - a.kills || (a.maps || 1e9) - (b.maps || 1e9) || a.name.localeCompare(b.name); });
  return { players: rows.slice(0, limit || 5), fetchedAt: stats.fetchedAt, error: stats.error };
}

// Top TEAMS by total kills in a scope ('all' = every tally sheet incl.
// Qualifiers, 'groupstage' = the 6 crossover tabs). Ranked by kills, then
// fewer maps played, then name. Rows carry the Roster-tab country and the
// team's group letter. Powers Total Team Elims (/api/total-team-elims),
// Group Team Elims (/api/group-team-elims) and, with scope 'qualifiers'
// (the Qualifier 1..N tabs only), Qualifier Team Elims (/api/qual-team-elims).
function getTopTeamsTotalKills(limit, scope) {
  const stats = getStats(scope || 'all');
  const teamToCountry = parseTeamCountries(externalTally.get().rosterRows);
  const rows = stats.teams.filter(function (t) { return t.totalKills > 0; }).map(function (t) {
    return { team: t.name, country: teamToCountry.get(t.name) || t.region || '', group: t.group || '', kills: t.totalKills, maps: t.mapsPlayed };
  });
  rows.sort(function (a, b) { return b.kills - a.kills || (a.maps || 1e9) - (b.maps || 1e9) || a.team.localeCompare(b.team); });
  return { teams: rows.slice(0, limit || 5), fetchedAt: stats.fetchedAt, error: stats.error };
}

// Top TEAMS by kills on ONE map (same map matching/scope as
// getTopPlayersOnMap: Overall, no Qualifiers). Ranked by kills on that map,
// then kills/map, then name. Powers Team Map Elims (/api/team-map-elims).
// Teams ranked by win rate on ONE map (wins = 1st-place finishes on that
// map name, rate = wins / maps played there). Teams with no wins are left
// out, so the list can be shorter than `limit`. Powers Zowned Rate.
function getTopTeamsWinRateOnMap(mapName, limit) {
  const want = elimsMap.mapKey(mapName);
  const stats = getStats('overall');
  const teamToCountry = parseTeamCountries(externalTally.get().rosterRows);
  const acc = new Map();
  stats.teams.forEach(function (t) {
    Object.keys(t.byMap).forEach(function (n) {
      if (elimsMap.mapKey(n) !== want) return;
      const b = t.byMap[n];
      const e = acc.get(t.name) || { team: t.name, country: teamToCountry.get(t.name) || t.region || '', wins: 0, maps: 0 };
      e.wins += b.wins || 0; e.maps += b.played || 0;
      acc.set(t.name, e);
    });
  });
  const rows = Array.from(acc.values()).filter(function (r) { return r.maps > 0 && r.wins > 0; }).map(function (r) {
    return Object.assign(r, { rate: r.wins / r.maps });
  });
  rows.sort(function (a, b) { return b.rate - a.rate || b.wins - a.wins || a.maps - b.maps || a.team.localeCompare(b.team); });
  return { map: mapName, teams: rows.slice(0, limit || 5), fetchedAt: stats.fetchedAt, error: stats.error };
}
// Average map placement for the Grand Finals teams (the squads listed on
// the 'Grand Finals' tab), across EVERY tally tab's maps (Qualifiers,
// Groupstage, Playoffs, Grand Finals — only Showmatch is skipped). Reads the P (placement) cell on
// the team's leader row of EVERY "Map N" block (named or not, split lobbies
// "Map 2.1" included); blank / 0 / non-numeric cells are skipped, so a map
// with no value never drags the average. Teams with no valued map are left
// out. Sorted best (lowest) average first, then more maps, then name.
// Powers Average Placement (/api/average-placement).
function getAveragePlacement(limit) {
  const data = externalTally.get();
  const teamToCountry = parseTeamCountries(data.rosterRows);
  const sheetOf = function (name) { return data.sheets.filter(function (s) { return s.name === name; })[0]; };
  const squadsOf = function (sheet) {
    const out = [];
    if (!sheet) return out;
    const col = findGroupStartColumn(sheet.headerGroups, 'Squad');
    const idx = col !== null ? col : 0;
    sheet.dataRows.forEach(function (row) {
      const sq = String(row[idx] == null ? '' : row[idx]).trim();
      if (sq && out.indexOf(sq) === -1) out.push(sq);
    });
    return out;
  };
  const finalists = squadsOf(sheetOf('Grand Finals') || sheetOf('Group BR Finals'));
  const acc = new Map();
  data.sheets.filter(function (s) { return !SHOWMATCH_SHEET_RE.test(String(s.name).trim()); }).forEach(function (sheet) {
    const col = findGroupStartColumn(sheet.headerGroups, 'Squad');
    const idx = col !== null ? col : 0;
    const starts = [];
    let offset = 0;
    sheet.headerGroups.forEach(function (g) {
      if (/^Map \d+(?:\.\d+)?$/.test(g.label)) starts.push(offset);
      offset += g.span;
    });
    sheet.dataRows.forEach(function (row) {
      const sq = String(row[idx] == null ? '' : row[idx]).trim();
      if (!sq || finalists.indexOf(sq) === -1) return;
      const e = acc.get(sq) || { team: sq, sum: 0, maps: 0 };
      starts.forEach(function (c) {
        const v = typeof row[c] === 'number' ? row[c] : parseFloat(row[c]);
        if (isFinite(v) && v > 0) { e.sum += v; e.maps += 1; }
      });
      acc.set(sq, e);
    });
  });
  const rows = Array.from(acc.values()).filter(function (r) { return r.maps > 0; }).map(function (r) {
    return { team: r.team, country: teamToCountry.get(r.team) || '', maps: r.maps, avg: r.sum / r.maps };
  });
  rows.sort(function (a, b) { return a.avg - b.avg || b.maps - a.maps || a.team.localeCompare(b.team); });
  return { teams: rows.slice(0, limit || 10), finalists: finalists.length, fetchedAt: data.fetchedAt, error: data.error };
}

// Same as getAveragePlacement but only the maps whose sheet map-name matches
// `mapName` (Map Placement AVG, /api/map-placement-avg).
function getAveragePlacementOnMap(mapName, limit) {
  const want = elimsMap.mapKey(mapName);
  const data = externalTally.get();
  const teamToCountry = parseTeamCountries(data.rosterRows);
  const sheetOf = function (name) { return data.sheets.filter(function (s) { return s.name === name; })[0]; };
  const squadsOf = function (sheet) {
    const out = [];
    if (!sheet) return out;
    const col = findGroupStartColumn(sheet.headerGroups, 'Squad');
    const idx = col !== null ? col : 0;
    sheet.dataRows.forEach(function (row) {
      const sq = String(row[idx] == null ? '' : row[idx]).trim();
      if (sq && out.indexOf(sq) === -1) out.push(sq);
    });
    return out;
  };
  const finalists = squadsOf(sheetOf('Grand Finals') || sheetOf('Group BR Finals'));
  const acc = new Map();
  data.sheets.filter(function (s) { return !SHOWMATCH_SHEET_RE.test(String(s.name).trim()); }).forEach(function (sheet) {
    const col = findGroupStartColumn(sheet.headerGroups, 'Squad');
    const idx = col !== null ? col : 0;
    const starts = (sheet.mapNames || []).filter(function (m) { return m.name && elimsMap.mapKey(m.name) === want; }).map(function (m) { return m.startCol; });
    if (!starts.length) return;
    sheet.dataRows.forEach(function (row) {
      const sq = String(row[idx] == null ? '' : row[idx]).trim();
      if (!sq || finalists.indexOf(sq) === -1) return;
      const e = acc.get(sq) || { team: sq, sum: 0, maps: 0 };
      starts.forEach(function (c) {
        const v = typeof row[c] === 'number' ? row[c] : parseFloat(row[c]);
        if (isFinite(v) && v > 0) { e.sum += v; e.maps += 1; }
      });
      acc.set(sq, e);
    });
  });
  const rows = Array.from(acc.values()).filter(function (r) { return r.maps > 0; }).map(function (r) {
    return { team: r.team, country: teamToCountry.get(r.team) || '', maps: r.maps, avg: r.sum / r.maps };
  });
  rows.sort(function (a, b) { return a.avg - b.avg || b.maps - a.maps || a.team.localeCompare(b.team); });
  return { map: mapName, teams: rows.slice(0, limit || 10), finalists: finalists.length, fetchedAt: data.fetchedAt, error: data.error };
}

// Player-vs-player comparison (Player H2H, /api/player-h2h). Everything is
// read straight off the tally tabs (all except Showmatch): per Map block the
// TEAM's leader-row P (placement) decides whether the map counts (blank / 0 =
// no value, skipped) and the player's own K cell (blank = 0) is their elims.
// Returns null when the player isn't found.
//   kills, maps, perMap (kills/map), best (most elims in one map),
//   share (% of the team's elims on those maps), avgPlace, wins (team 1sts).
function getPlayerStats(team, player) {
  const data = externalTally.get();
  const teamToCountry = parseTeamCountries(data.rosterRows);
  const num = function (v) { const n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : 0; };
  let kills = 0, maps = 0, best = 0, teamKills = 0, placeSum = 0, wins = 0, top3 = 0, found = false;
  data.sheets.filter(function (s) { return !SHOWMATCH_SHEET_RE.test(String(s.name).trim()); }).forEach(function (sheet) {
    const sc = findGroupStartColumn(sheet.headerGroups, 'Squad');
    const pc = findGroupStartColumn(sheet.headerGroups, 'Members IGN');
    const squadIdx = sc !== null ? sc : 0, playerIdx = pc !== null ? pc : 1;
    const starts = [];
    let offset = 0;
    sheet.headerGroups.forEach(function (g) {
      if (/^Map \d+(?:\.\d+)?$/.test(g.label)) starts.push(offset);
      offset += g.span;
    });
    let cur = '', leader = null;
    sheet.dataRows.forEach(function (row) {
      const sq = String(row[squadIdx] == null ? '' : row[squadIdx]).trim();
      if (sq) { cur = sq; leader = row; }
      if (cur !== team || !leader) return;
      const name = String(row[playerIdx] == null ? '' : row[playerIdx]).trim();
      if (!name) return;
      const mine = name === player;
      if (mine) found = true;
      starts.forEach(function (c) {
        const p = num(leader[c]);
        if (!(p > 0)) return;
        const k = num(row[c + 1]);
        teamKills += k;
        if (!mine) return;
        kills += k; maps += 1; placeSum += p;
        if (p === 1) wins += 1;
        if (p <= 3) top3 += 1;
        if (k > best) best = k;
      });
    });
  });
  if (!found) return null;
  return {
    name: player, team: team, country: teamToCountry.get(team) || '',
    kills: kills, maps: maps, perMap: maps ? kills / maps : 0, best: best,
    share: teamKills ? kills / teamKills * 100 : 0,
    avgPlace: maps ? placeSum / maps : 0, wins: wins, top3: top3,
  };
}

// Players available to pick for Player H2H: everyone on the Grand Finals tab
// (falls back to every squad's players if that tab is empty), grouped by team.
function getH2HPlayers() {
  const data = externalTally.get();
  const gf = data.sheets.filter(function (s) { return s.name === 'Grand Finals'; })[0];
  const sheets = gf && gf.dataRows.some(function (r) { return String(r[0] || '').trim(); }) ? [gf]
    : modeSheets(data.sheets).filter(function (s) { return !SHOWMATCH_SHEET_RE.test(String(s.name).trim()); });
  const teams = [], seen = {};
  sheets.forEach(function (sheet) {
    const sc = findGroupStartColumn(sheet.headerGroups, 'Squad');
    const pc = findGroupStartColumn(sheet.headerGroups, 'Members IGN');
    const squadIdx = sc !== null ? sc : 0, playerIdx = pc !== null ? pc : 1;
    let cur = null;
    sheet.dataRows.forEach(function (row) {
      const sq = String(row[squadIdx] == null ? '' : row[squadIdx]).trim();
      if (sq) { cur = seen[sq]; if (!cur) { cur = seen[sq] = { team: sq, players: [] }; teams.push(cur); } }
      const name = String(row[playerIdx] == null ? '' : row[playerIdx]).trim();
      if (cur && name && cur.players.indexOf(name) === -1) cur.players.push(name);
    });
  });
  return { teams: teams, fetchedAt: data.fetchedAt, error: data.error };
}

// Team-vs-team comparison (Team H2H, /api/team-h2h). Stats are scoured from
// EVERY tally tab (all except Showmatch). A map counts for a team only when
// its leader-row P (placement) is above 0; team elims = the sum of the
// squad's player K cells on those maps.
//   maps, kills, perMap, avgPlace, wins (1sts), winRate (%), top3 (finishes).
// Returns null when the squad isn't found anywhere.
function getTeamStats(team) {
  const data = externalTally.get();
  const num = function (v) { const n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : 0; };
  let maps = 0, kills = 0, placeSum = 0, wins = 0, top3 = 0, found = false, region = '';
  data.sheets.filter(function (s) { return !SHOWMATCH_SHEET_RE.test(String(s.name).trim()); }).forEach(function (sheet) {
    const sc = findGroupStartColumn(sheet.headerGroups, 'Squad');
    const rc = findGroupStartColumn(sheet.headerGroups, 'Region');
    const pc = findGroupStartColumn(sheet.headerGroups, 'Members IGN');
    const squadIdx = sc !== null ? sc : 0, playerIdx = pc !== null ? pc : 1;
    const starts = [];
    let offset = 0;
    sheet.headerGroups.forEach(function (g) {
      if (/^Map \d+(?:\.\d+)?$/.test(g.label)) starts.push(offset);
      offset += g.span;
    });
    let cur = '', leader = null;
    sheet.dataRows.forEach(function (row) {
      const sq = String(row[squadIdx] == null ? '' : row[squadIdx]).trim();
      if (sq) {
        cur = sq; leader = row;
        if (sq === team) {
          found = true;
          if (!region && rc !== null) region = fixCountryCode(row[rc]);
          starts.forEach(function (c) {
            const p = num(row[c]);
            if (!(p > 0)) return;
            maps += 1; placeSum += p;
            if (p === 1) wins += 1;
            if (p <= 3) top3 += 1;
          });
        }
      }
      if (cur !== team || !leader) return;
      if (!String(row[playerIdx] == null ? '' : row[playerIdx]).trim()) return;
      starts.forEach(function (c) { if (num(leader[c]) > 0) kills += num(row[c + 1]); });
    });
  });
  if (!found) return null;
  const roster = parseTeamCountries(data.rosterRows);
  return {
    name: team, region: region, country: region || roster.get(team) || '',
    maps: maps, kills: kills, perMap: maps ? kills / maps : 0,
    avgPlace: maps ? placeSum / maps : 0, wins: wins, winRate: maps ? wins / maps * 100 : 0, top3: top3,
  };
}

// Teams pickable for Team H2H: only the squads on the CHOSEN tally page (the
// tab the Tally console / Match Board stage points at), in sheet order.
function getH2HTeams() {
  const lu = getLiveTabLineups();
  return { tab: lu.tab, teams: lu.teams.map(function (t) { return { name: t.name, region: t.region }; }), fetchedAt: externalTally.get().fetchedAt };
}

function getTopTeamsOnMap(mapName, limit) {
  const want = elimsMap.mapKey(mapName);
  const stats = getStats('overall');
  const teamToCountry = parseTeamCountries(externalTally.get().rosterRows);
  const rows = [];
  stats.teams.forEach(function (t) {
    Object.keys(t.byMap).forEach(function (n) {
      if (elimsMap.mapKey(n) !== want) return;
      const b = t.byMap[n];
      if (b.played > 0) rows.push({ team: t.name, country: teamToCountry.get(t.name) || t.region || '', kills: b.kills, maps: b.played, perMap: b.kills / b.played });
    });
  });
  rows.sort(function (a, b) { return b.kills - a.kills || b.perMap - a.perMap || a.team.localeCompare(b.team); });
  return { map: mapName, teams: rows.slice(0, limit || 5), fetchedAt: stats.fetchedAt, error: stats.error };
}

// Top players by TOTAL kills across every tally sheet (Qualifiers
// included), regardless of map. Ranked by kills, then fewer maps played
// (better average), then name. Powers the Total Elim Leaders overlay
// (/api/total-elim-leaders). `scope` defaults to every sheet; 'groupstage'
// (the 6 crossover tabs only) powers Group Elim Leaders
// (/api/group-elim-leaders). Each row carries the team's group letter.
function getTopPlayersTotal(limit, scope) {
  const stats = getStats(scope || 'all');
  const teamToCountry = parseTeamCountries(externalTally.get().rosterRows);
  const rows = [];
  stats.teams.forEach(function (t) {
    t.players.forEach(function (p) {
      if (p.kills > 0) rows.push({ name: p.name, team: t.name, country: teamToCountry.get(t.name) || t.region || '', group: t.group || '', kills: p.kills, maps: p.mapsPlayed });
    });
  });
  rows.sort(function (a, b) { return b.kills - a.kills || (a.maps || 1e9) - (b.maps || 1e9) || a.name.localeCompare(b.name); });
  return { players: rows.slice(0, limit || 5), fetchedAt: stats.fetchedAt, error: stats.error };
}

// Sheets that don't count as "group stage" for qualification purposes —
// matched by exact name, not position, so reordering tabs or adding a 6th
// group-stage sheet later can't silently break this (a purely positional
// "first N sheets" rule would).
// "Qualifier 1" .. "Qualifier N" tabs are excluded too (matched by pattern,
// so any number of them) — Qualifiers are over and no longer count toward
// Group Ranking / the Group Leaderboard.
// Community Gladiators' two finals tabs are listed as well: "Group BR Finals" is a final, not a group.
const NON_GROUP_STAGE_SHEETS = ['Playoffs', 'Grand Finals', 'Solo BR Grand Finals', 'Group BR Finals'];
const QUALIFIER_SHEET_RE = /^Qualifier\s*\d+$/i;
function isGroupStageSheet(s) {
  const name = String(s.name || '').trim();
  return NON_GROUP_STAGE_SHEETS.indexOf(s.name) === -1 && !QUALIFIER_SHEET_RE.test(name) && !SHOWMATCH_SHEET_RE.test(name);
}

// Top N teams (default 20) ranked on group-stage performance ONLY — every
// tally sheet except Playoffs/Grand Finals, summed the same way the full
// roster sums across all sheets. Ties broken by total KILL POINTS (higher
// wins), not raw kill count — same tiebreaker convention used everywhere
// else a ranking is shown.
// limit: number of teams to return (default 20 when omitted); pass `null`
// explicitly for no cap at all — e.g. the Dashboard's Group Leaderboard
// wants every group-stage team ranked, not just the top 20 who qualify.
function getGroupStageQualifiers(limit) {
  const data = externalTally.get();
  const teamToGroup = parseTeamGroups(data.rosterRows);
  const groupStageSheets = data.sheets.filter(isGroupStageSheet);
  const teams = aggregateTeamsFromSheets(groupStageSheets, teamToGroup);

  const n = limit === undefined ? 20 : limit;
  const sorted = teams.slice().sort(function (a, b) {
    return b.totalScore - a.totalScore || (b.wins || 0) - (a.wins || 0) || b.killPoints - a.killPoints || a.name.localeCompare(b.name);
  });
  const sliced = n === null ? sorted : sorted.slice(0, n);
  const qualifiers = sliced.map(function (t, i) {
    return Object.assign({ rank: i + 1 }, t);
  });

  return {
    fetchedAt: data.fetchedAt,
    error: data.error,
    sourceSheets: groupStageSheets.map(function (s) { return s.name; }),
    qualifiers: qualifiers,
  };
}

// The full roster plus a few pre-ranked summaries — top 20 teams by kills,
// top 20 players by kills (across every team), top 20 teams by placement
// points.
function getRosterWithSummaries() {
  const roster = buildRoster();
  const teamsByKills = roster.teams.slice().sort(function (a, b) {
    return b.totalKills - a.totalKills || a.name.localeCompare(b.name);
  });
  const teamsByPlacement = roster.teams.slice().sort(function (a, b) {
    return b.placementPoints - a.placementPoints || a.name.localeCompare(b.name);
  });

  const allPlayers = [];
  roster.teams.forEach(function (t) {
    t.players.forEach(function (p) { allPlayers.push({ name: p.name, team: t.name, kills: p.kills }); });
  });
  allPlayers.sort(function (a, b) { return b.kills - a.kills || a.name.localeCompare(b.name); });

  // Every group letter actually present, sorted — so the client can build
  // its filter options dynamically instead of hardcoding "A" through "D"
  // (a 5th group tomorrow just shows up here with no code change).
  const groups = Array.from(new Set(roster.teams.map(function (t) { return t.group; }).filter(Boolean))).sort();

  // Separate datasets, not subsets of `teams` above — same reasoning for
  // all three: a client-side filter over the full-tournament `teams` list
  // would show the right teams but their CUMULATIVE stats across every
  // sheet, not the one sheet (or 6 sheets, for Group Total) each of these
  // is scoped to.
  const groupTotal = getGroupTotalRoster();
  const playoffs = getSingleSheetRoster('Playoffs');
  const grandFinals = getSingleSheetRoster('Grand Finals');

  return {
    fetchedAt: roster.fetchedAt,
    error: roster.error,
    teams: teamsByKills,
    groupTotalTeams: groupTotal.teams,
    playoffsTeams: playoffs.teams,
    grandFinalsTeams: grandFinals.teams,
    groups: groups,
    mostKillsByTeam: teamsByKills.slice(0, 20).map(function (t) { return { name: t.name, kills: t.totalKills }; }),
    mostKillsByPlayer: allPlayers.slice(0, 20),
    topPlacementPoints: teamsByPlacement.slice(0, 20).map(function (t) { return { name: t.name, placementPoints: t.placementPoints }; }),
  };
}

// Which tally tab counts as "live" right now, for every function below
// that reads a single current sheet (NOT getWaitingTvcStandings' own
// Qualifiers case, which spans multiple tabs at once — see its own
// comment). Playoffs and Grand Finals each have exactly one tally tab,
// named identically to the stage itself, so there's nothing to pick —
// unlike Groupstage, which has several crossover tabs live at once (e.g.
// "A + C", "B + D") that only the Tally console's manual "Live Now"
// selection (tallyState's liveTallyTab) can disambiguate. Stage read from
// matchState (the Match Board's Stage picker), so switching Stage there
// is enough on its own to move every one of these scenes over — no
// separate manual step for Playoffs/Grand Finals the way Groupstage
// still needs.
// Every squad on the CURRENTLY live Tally tab, in the sheet's own row order,
// with its players (Members IGN column, sheet order). Powers Fullscreen's
// Team Lineup scene. Columns found by header label, same as above.
function getLiveTabLineups() {
  const tab = getEffectiveLiveTallyTab();
  const sheet = externalTally.get().sheets.find(function (s) { return s.name === tab; });
  if (!sheet) return { tab: tab, teams: [] };
  const squadCol  = findGroupStartColumn(sheet.headerGroups, 'Squad');
  const regionCol = findGroupStartColumn(sheet.headerGroups, 'Region');
  const playerCol = findGroupStartColumn(sheet.headerGroups, 'Members IGN');
  const sc = squadCol !== null ? squadCol : 0, pc = playerCol !== null ? playerCol : 1;
  const cell = function (row, i) { return String(row[i] == null ? '' : row[i]).trim(); };
  const teams = [];
  let cur = null;
  sheet.dataRows.forEach(function (row) {
    const squad = cell(row, sc);
    if (squad) {
      cur = { name: squad, region: regionCol !== null ? fixCountryCode(cell(row, regionCol)) : '', players: [] };
      teams.push(cur);
    }
    const player = cell(row, pc);
    if (cur && player) cur.players.push(player);
  });
  return { tab: tab, teams: teams };
}

function getEffectiveLiveTallyTab() {
  const stage = String((matchState.get() || {}).stage || '').trim().toLowerCase();
  // Stage-forced tab — but only if that tab actually exists in the sheet
  // (and in the active project's tab allowlist). Community Gladiators has
  // "Solo BR Grand Finals"/"Group BR Finals" instead, so there the stage
  // falls through to the manually picked live tab below.
  const forced = stage === 'playoffs' ? 'Playoffs' : stage === 'grand finals' ? 'Grand Finals' : null;
  if (forced && externalTally.get().sheets.some(function (s) { return s.name === forced; })) return forced;
  // Showmatch has its own single "Showmatch" tab too. Use the sheet's actual
  // title if it's spelled differently ("Show Match"), else the plain name.
  if (SHOWMATCH_SHEET_RE.test(stage)) {
    const sm = externalTally.get().sheets.find(function (s) { return SHOWMATCH_SHEET_RE.test(String(s.name).trim()); });
    return sm ? sm.name : 'Showmatch';
  }
  return tallyState.get().liveTallyTab;
}

// Team / Region / Total Score for the CURRENTLY live Tally sheet only
// (lib/tallyState.js's liveTallyTab, set from the Tally console's
// sidebar) — one row per squad's own leader row, ranked by Total Score
// descending. Powers Match Board's "Teams & Series Score" panel, and
// ingame.html's team scoreboard (killPoints/placementPoints/
// currentMapKills added for that — see sbFillScoreRow in
// overlay-scoreboard.js). Squad/Region/Total Score/Kill Points are all
// looked up by their own header label (same reasoning as
// aggregateTeamsFromSheets above) rather than a fixed index, so a future
// column insertion doesn't silently break this either.
function getLiveSheetStandings() {
  const liveTallyTab = getEffectiveLiveTallyTab();
  const data = externalTally.get();
  if (!liveTallyTab) return { sheet: null, teams: [], fetchedAt: data.fetchedAt, error: data.error };

  const sheet = data.sheets.find(function (s) { return s.name === liveTallyTab; });
  if (!sheet) return { sheet: liveTallyTab, teams: [], fetchedAt: data.fetchedAt, error: data.error };

  const squadCol   = findGroupStartColumn(sheet.headerGroups, 'Squad');
  const regionCol  = findGroupStartColumn(sheet.headerGroups, 'Region');
  const scoreCol   = findGroupStartColumn(sheet.headerGroups, 'Total\nScores');
  const killPtsCol = findGroupStartColumn(sheet.headerGroups, 'Total\nKill Points');
  const squadColIdx = squadCol !== null ? squadCol : 0;

  // currentMapKills — THIS map's own kill points only, not the running
  // Total Kill Points above. Each "Map N" header group is a 5-column
  // P/K/TKP/PS/spacer block (see externalTally.js's buildHeaderGroups);
  // TKP (that map's own kill points, offset +2 from the block's start)
  // is used rather than the raw K/kill-count column so this stays
  // consistent with killPoints' own points-not-kills semantics (a
  // kill-point setting other than 1-per-kill would otherwise disagree
  // with the season-long total for the exact same map). currentMap (the
  // Match Board's "Map N" picker) selects which group on a multi-map
  // Groupstage/Playoffs/Grand Finals sheet — see findMapGroupStartColumn's
  // own comment.
  const cur = resolveCurrentMap(sheet);
  const currentMapStartCol = cur.startCol;
  const currentMapKillCol = currentMapStartCol !== null ? currentMapStartCol + 2 : null;

  const placeCols = findColumnsByLabel(sheet.subHeader, 'P');
  const teams = [];
  sheet.dataRows.forEach(function (row) {
    const squadName = String(row[squadColIdx] == null ? '' : row[squadColIdx]).trim();
    if (!squadName) return; // player sub-row, not a team's own leader row
    // Playoffs split-lobby map (2.1/2.2/...): only that lobby's squads.
    if (!isAllowedSquad(cur.allowed, squadName)) return;
    const region = (regionCol !== null && row[regionCol] != null) ? fixCountryCode(row[regionCol]) : '';
    const totalScore = (scoreCol   !== null && typeof row[scoreCol]   === 'number') ? row[scoreCol]   : 0;
    const killPoints  = (killPtsCol !== null && typeof row[killPtsCol] === 'number') ? row[killPtsCol] : 0;
    const currentMapKills = (currentMapKillCol !== null && typeof row[currentMapKillCol] === 'number') ? row[currentMapKillCol] : 0;
    teams.push({
      name: squadName,
      region: region,
      totalScore: totalScore,
      killPoints: round2(killPoints),
      placementPoints: round2(totalScore - killPoints),
      currentMapKills: round2(currentMapKills),
      wins: placeCols.filter(function (c) { return row[c] === 1 || row[c] === '1'; }).length,
    });
  });
  // Same tiebreak as Overall Ranking (wins, then kill points), so equal scores show in the same order in both.
  teams.sort(function (a, b) { return b.totalScore - a.totalScore || b.wins - a.wins || b.killPoints - a.killPoints || a.name.localeCompare(b.name); });

  // Stage = Groupstage: also report each team's OVERALL score across every
  // group-stage tally sheet (same aggregation Overall Ranking/Group Ranking
  // use) as `overallScore`, plus `overall: true`. totalScore stays the live
  // sheet's own total — Match Board's panel reads that — so only consumers
  // that opt in (ingame scoreboard) change. A team missing from the
  // aggregate (name mismatch) falls back to its sheet total.
  let overall = false;
  const stage = String((matchState.get() || {}).stage || '').trim().toLowerCase();
  if (/^groupstage/.test(stage)) {
    const teamToGroup = parseTeamGroups(data.rosterRows);
    const agg = aggregateTeamsFromSheets(data.sheets.filter(isGroupStageSheet), teamToGroup);
    const byName = new Map(agg.map(function (t) { return [t.name, t]; }));
    teams.forEach(function (t) {
      const a = byName.get(t.name);
      t.overallScore = a ? round2(a.totalScore) : t.totalScore;
      t.overallKillPoints = a ? round2(a.killPoints) : t.killPoints;
      t.overallWins = a ? a.wins : t.wins;
    });
    overall = true;
  }

  return { sheet: liveTallyTab, overall: overall, teams: teams, fetchedAt: data.fetchedAt, error: data.error };
}

// Team standings for the CURRENTLY selected map (matchState's `match`
// number) on the CURRENTLY live tally sheet only — unlike
// getLiveSheetStandings() above, every number here comes from that one
// "Map N" column group alone (P/K/TKP/PS), not the sheet's running
// totals. Powers the Map Ranking scene (Fullscreen.html), which is
// explicitly "only the score in the current selected map", not the
// season-long standings Overall Ranking/getGroupStageQualifiers show.
function getCurrentMapStandings() {
  const liveTallyTab = getEffectiveLiveTallyTab();
  const data = externalTally.get();
  if (!liveTallyTab) return { sheet: null, map: null, teams: [], fetchedAt: data.fetchedAt, error: data.error };

  const sheet = data.sheets.find(function (s) { return s.name === liveTallyTab; });
  if (!sheet) return { sheet: liveTallyTab, map: null, teams: [], fetchedAt: data.fetchedAt, error: data.error };

  const cur = resolveCurrentMap(sheet);
  const currentMap = cur.map;
  const mapStartCol = cur.startCol;
  if (mapStartCol === null) return { sheet: liveTallyTab, map: currentMap, teams: [], fetchedAt: data.fetchedAt, error: data.error };

  // Each "Map N" group is P, K, TKP, PS (see externalTally.js's buildHeaderGroups).
  const placeCol = mapStartCol;
  const killPtsCol = mapStartCol + 2;
  const placePtsCol = mapStartCol + 3;

  const squadCol  = findGroupStartColumn(sheet.headerGroups, 'Squad');
  const regionCol = findGroupStartColumn(sheet.headerGroups, 'Region');
  const squadColIdx = squadCol !== null ? squadCol : 0;
  const teamToGroup = parseTeamGroups(data.rosterRows);

  const teams = [];
  sheet.dataRows.forEach(function (row) {
    const squadName = String(row[squadColIdx] == null ? '' : row[squadColIdx]).trim();
    if (!squadName) return; // player sub-row, not a team's own leader row
    if (!isAllowedSquad(cur.allowed, squadName)) return; // other lobby (Playoffs .1/.2)
    const region = (regionCol !== null && row[regionCol] != null) ? fixCountryCode(row[regionCol]) : '';
    const killPoints = (typeof row[killPtsCol] === 'number') ? row[killPtsCol] : 0;
    const placementPoints = (typeof row[placePtsCol] === 'number') ? row[placePtsCol] : 0;
    const win = row[placeCol] === 1 || row[placeCol] === '1';
    teams.push({
      name: squadName,
      region: region,
      group: teamToGroup.get(squadName) || null,
      // "KP" (Kill Points), not raw kill count — matches getLiveSheetStandings'
      // own TKP-not-K reasoning above and keeps this in sync with totalScore
      // (killPoints + placementPoints) below.
      totalKills: round2(killPoints),
      placementPoints: round2(placementPoints),
      totalScore: round2(killPoints + placementPoints),
      wins: win ? 1 : 0,
    });
  });
  teams.sort(function (a, b) { return b.totalScore - a.totalScore || b.totalKills - a.totalKills || a.name.localeCompare(b.name); });
  const ranked = teams.map(function (t, i) { return Object.assign({ rank: i + 1 }, t); });

  return { sheet: liveTallyTab, map: currentMap, match: matchState.get().match, teams: ranked, fetchedAt: data.fetchedAt, error: data.error };
}

// Every team on the live tally sheet with each player's KILLS (the K
// column, not kill points) on the CURRENT broadcast map — same live tab +
// "Map N" block resolution as getCurrentMapStandings above. A team's kills
// are the sum of its players' K cells (a blank K is 0). Powers the Map MVP
// scene (Fullscreen.html) and its Dynamic-tab player picker.
function getMapPlayerKills() {
  const mapMvp = require('./mapMvp');
  const manualTab = getEffectiveLiveTallyTab();
  const liveTallyTab = mapMvp.tallyTab(manualTab) || manualTab; // Community Gladiators: the tab follows the game mode
  const solo = mapMvp.currentMode() === 'BRSOLO';
  const data = externalTally.get();
  const base = { sheet: liveTallyTab || null, map: null, teams: [], fetchedAt: data.fetchedAt, error: data.error };
  if (!liveTallyTab) return base;
  const sheet = data.sheets.find(function (s) { return s.name === liveTallyTab; });
  if (!sheet) return base;

  const cur = resolveCurrentMap(sheet);
  const mapStartCol = cur.startCol;
  base.map = cur.map;
  if (mapStartCol === null) return base;
  const killCol = mapStartCol + 1; // Map N group is P, K, TKP, PS

  const squadCol  = findGroupStartColumn(sheet.headerGroups, 'Squad');
  const regionCol = findGroupStartColumn(sheet.headerGroups, 'Region');
  const playerCol = findGroupStartColumn(sheet.headerGroups, 'Members IGN');
  const squadColIdx  = squadCol  !== null ? squadCol  : 0;
  const playerColIdx = playerCol !== null ? playerCol : 1;

  const teams = [];
  let team = null;
  sheet.dataRows.forEach(function (row) {
    const squadName = String(row[squadColIdx] == null ? '' : row[squadColIdx]).trim();
    const playerName = String(row[playerColIdx] == null ? '' : row[playerColIdx]).trim();
    if (squadName) {
      // A squad outside this map's lobby (Playoffs .1/.2): null out `team`
      // so its player rows below are skipped too.
      team = isAllowedSquad(cur.allowed, squadName) ? {
        name: squadName,
        region: (regionCol !== null && row[regionCol] != null) ? fixCountryCode(row[regionCol]) : '',
        kills: 0,
        players: [],
      } : null;
      if (team) teams.push(team);
    } else if (solo && playerName) {
      // solo tab with only the IGN filled in: the player is their own entry
      team = { name: playerName, region: (regionCol !== null && row[regionCol] != null) ? fixCountryCode(row[regionCol]) : '', kills: 0, players: [] };
      teams.push(team);
    }
    if (!team || !playerName) return;
    const kills = typeof row[killCol] === 'number' ? row[killCol] : 0;
    team.players.push({ name: playerName, kills: kills });
    team.kills += kills;
  });
  base.teams = teams.filter(function (t) { return t.players.length; });
  return base;
}

// Team standings for the CURRENTLY live tally sheet's own running total —
// every map played within that one sheet, not just one map
// (getCurrentMapStandings above) and not the whole season across every
// sheet (getGroupStageQualifiers). Reuses aggregateTeamsFromSheets exactly
// as-is, just scoped to the single live sheet, so it comes with the same
// name/region/group/totalKills/placementPoints/totalScore/wins shape the
// Overall Ranking / Group Ranking scenes (Fullscreen.html) already know
// how to render.
// Ranks (Map: lower-cased squad name -> 1-based rank) of every squad on a
// sheet counting ONLY the first `upTo` map blocks (1-based, inclusive) —
// i.e. the standings as they stood right after that map. Each block is
// P, K, TKP, PS from its startCol; a squad's score is the sum of TKP + PS,
// wins the count of P = 1, tie-broken exactly like the live standings
// (score, wins, kill points, name). Blank cells (a lobby that didn't play a
// split map) count as 0.
function ranksThroughBlock(sheet, blocks, upTo) {
  const squadCol = findGroupStartColumn(sheet.headerGroups, 'Squad');
  const squadColIdx = squadCol !== null ? squadCol : 0;
  const num = function (v) { return typeof v === 'number' ? v : 0; };
  const rows = [];
  sheet.dataRows.forEach(function (row) {
    const name = String(row[squadColIdx] == null ? '' : row[squadColIdx]).trim();
    if (!name) return; // player sub-row
    let score = 0, kp = 0, wins = 0;
    blocks.slice(0, upTo).forEach(function (b) {
      const tkp = num(row[b.startCol + 2]);
      kp += tkp;
      score += tkp + num(row[b.startCol + 3]);
      if (row[b.startCol] === 1 || row[b.startCol] === '1') wins++;
    });
    rows.push({ name: name, score: score, kp: kp, wins: wins });
  });
  rows.sort(function (a, b) { return b.score - a.score || b.wins - a.wins || b.kp - a.kp || a.name.localeCompare(b.name); });
  const out = new Map();
  rows.forEach(function (r, i) { out.set(r.name.toLowerCase(), i + 1); });
  return out;
}

function getLiveSheetOverallStandings() {
  const liveTallyTab = getEffectiveLiveTallyTab();
  const data = externalTally.get();
  if (!liveTallyTab) return { sheet: null, teams: [], fetchedAt: data.fetchedAt, error: data.error };

  const sheet = data.sheets.find(function (s) { return s.name === liveTallyTab; });
  if (!sheet) return { sheet: liveTallyTab, teams: [], fetchedAt: data.fetchedAt, error: data.error };

  const teamToGroup = parseTeamGroups(data.rosterRows);
  const teams = aggregateTeamsFromSheets([sheet], teamToGroup);
  // Tie broken by total KILL POINTS, not raw kill count — same convention
  // as every other ranking (see getGroupStageQualifiers above).
  teams.sort(function (a, b) { return b.totalScore - a.totalScore || (b.wins || 0) - (a.wins || 0) || b.killPoints - a.killPoints || a.name.localeCompare(b.name); });
  const ranked = teams.map(function (t, i) { return Object.assign({ rank: i + 1 }, t); });

  // Rank change vs the PREVIOUS map: the standings right after the previous
  // map block vs right after the currently selected one (Match Board's map
  // — see resolveCurrentMap), on a sheet with more than one map block.
  // rankChange > 0 = moved UP that many places, < 0 = down, 0 = unchanged.
  // Null when there is nothing to compare (single-map sheet, the first map,
  // or the selected map isn't on this sheet). The change is between the two
  // cumulative standings, so a map with no results entered yet shows 0 for
  // everyone.
  let compare = null;
  const blocks = playoffs.mapBlocks(sheet.headerGroups);
  const cur = resolveCurrentMap(sheet);
  const curIdx = blocks.findIndex(function (b) { return b.startCol === cur.startCol; }) + 1;
  if (blocks.length > 1 && curIdx >= 2) {
    const before = ranksThroughBlock(sheet, blocks, curIdx - 1);
    const after  = ranksThroughBlock(sheet, blocks, curIdx);
    ranked.forEach(function (t) {
      const key = t.name.toLowerCase();
      t.rankChange = (before.get(key) || 0) - (after.get(key) || 0);
    });
    compare = { from: blocks[curIdx - 2].label, to: blocks[curIdx - 1].label };
  }

  return { sheet: liveTallyTab, compare: compare, teams: ranked, fetchedAt: data.fetchedAt, error: data.error };
}

// Standings for Waiting Screen TVC. During Qualifiers there's no single
// "live" tally tab that means the whole stage — there are up to 20
// Qualifier tabs total, 5 per day (Day 1: Qualifier 1-5, Day 2: Qualifier
// 6-10, Day 3: 11-15, Day 4: 16-20), and each is its OWN standings table,
// not summed together — so this returns one page per qualifier tab in that
// day's block, each independently ranked (page 1 = Qualifier N's own
// standings, ..., page 5 = Qualifier N+4's). Any other stage has no such
// day/tab split, so it falls back to a single page: the plain
// currently-live-tab behavior getLiveSheetStandings() already uses.
function getWaitingTvcStandings() {
  const data = externalTally.get();
  const ms = matchState.get();
  const isQualifiers = /qualifier/i.test((ms && ms.stage) || '');
  const teamToGroup = parseTeamGroups(data.rosterRows);

  function rankSheet(sheet) {
    const teams = aggregateTeamsFromSheets(sheet ? [sheet] : [], teamToGroup);
    // Tie broken by total KILL POINTS, not raw kill count — same convention
    // as every other ranking (see getGroupStageQualifiers above).
    teams.sort(function (a, b) { return b.totalScore - a.totalScore || (b.wins || 0) - (a.wins || 0) || b.killPoints - a.killPoints || a.name.localeCompare(b.name); });
    return teams.map(function (t, i) { return Object.assign({ rank: i + 1 }, t); });
  }

  if (isQualifiers) {
    const day = (ms && ms.day) || 1;
    const firstTab = (day - 1) * 5 + 1;
    const pages = [];
    for (let n = firstTab; n < firstTab + 5; n++) {
      const name = 'Qualifier ' + n;
      const sheet = data.sheets.find(function (s) { return s.name === name; });
      pages.push({ sheet: name, teams: rankSheet(sheet) });
    }
    return { mode: 'qualifiers', pages: pages, fetchedAt: data.fetchedAt, error: data.error };
  }

  const liveTallyTab = getEffectiveLiveTallyTab();
  const sheet = liveTallyTab ? data.sheets.find(function (s) { return s.name === liveTallyTab; }) : null;
  return { mode: 'live', sheet: liveTallyTab, teams: rankSheet(sheet), fetchedAt: data.fetchedAt, error: data.error };
}

// A sheet "has data" (the game has actually been played) only if some
// operator has typed a real P or K value into at least one cell — NOT
// "some team's Total Score is > 0", since an untouched sheet's formulas
// resolve blank placement/kill cells to "" and 0 respectively, and "0 + an
// error/blank" reads back from the Sheets API as a non-number (so an
// unplayed sheet's totals already look like 0 everywhere) — checking the
// raw P/K input columns instead is what actually distinguishes "not
// played yet" from "played and everyone happened to score 0".
function sheetHasData(sheet) {
  const cols = findColumnsByLabel(sheet.subHeader, 'P').concat(findColumnsByLabel(sheet.subHeader, 'K'));
  return sheet.dataRows.some(function (row) {
    return cols.some(function (c) { return typeof row[c] === 'number'; });
  });
}

// Qualified Teams 1/2 (Fullscreen.html) — the rank 1 and rank 2 team from
// EACH Qualifier tab in [fromTab..toTab] (Qualified Teams 1 -> Qualifier
// 1-10, Qualified Teams 2 -> Qualifier 11-20), in Qualifier order, rank 1
// then rank 2 within each. A Qualifier tab with no P/K data entered yet
// (see sheetHasData above) contributes NO entries at all — not a
// placeholder row — since "the game hasn't been played yet" for that
// qualifier means there's no rank 1/2 to show, not a rank 1/2 that
// happens to be blank.
function getQualifiedTeamsStandings(fromTab, toTab) {
  const data = externalTally.get();
  const teamToGroup = parseTeamGroups(data.rosterRows);
  const entries = [];

  for (let n = fromTab; n <= toTab; n++) {
    const name = 'Qualifier ' + n;
    const sheet = data.sheets.find(function (s) { return s.name === name; });
    if (!sheet || !sheetHasData(sheet)) continue;

    const teams = aggregateTeamsFromSheets([sheet], teamToGroup);
    teams.sort(function (a, b) { return b.totalScore - a.totalScore || (b.wins || 0) - (a.wins || 0) || b.killPoints - a.killPoints || a.name.localeCompare(b.name); });
    teams.slice(0, 2).forEach(function (t, i) {
      entries.push(Object.assign({ qualifier: n, rank: i + 1 }, t));
    });
  }

  return { fromTab: fromTab, toTab: toTab, entries: entries, fetchedAt: data.fetchedAt, error: data.error };
}

module.exports = {
  getSingleSheetRoster: getSingleSheetRoster,
  getLiveTabLineups: getLiveTabLineups,
  getTopTeamsWinRateOnMap: getTopTeamsWinRateOnMap,
  getAveragePlacement: getAveragePlacement,
  getPlayerStats: getPlayerStats,
  getH2HPlayers: getH2HPlayers,
  getTeamStats: getTeamStats,
  getH2HTeams: getH2HTeams,
  getAveragePlacementOnMap: getAveragePlacementOnMap,
  buildRoster: buildRoster,
  getRosterWithSummaries: getRosterWithSummaries,
  getStats: getStats,
  getTopPlayersOnMap: getTopPlayersOnMap,
  getTopPlayersTotal: getTopPlayersTotal,
  getTopPlayersContribution: getTopPlayersContribution,
  getTopTeamsOnMap: getTopTeamsOnMap,
  getTopTeamsTotalKills: getTopTeamsTotalKills,
  getTopTeamsByPoints: getTopTeamsByPoints,
  getGroupStageQualifiers: getGroupStageQualifiers,
  getLiveSheetStandings: getLiveSheetStandings,
  getCurrentMapStandings: getCurrentMapStandings,
  getMapPlayerKills: getMapPlayerKills,
  getLiveSheetOverallStandings: getLiveSheetOverallStandings,
  getWaitingTvcStandings: getWaitingTvcStandings,
  getQualifiedTeamsStandings: getQualifiedTeamsStandings,
};
