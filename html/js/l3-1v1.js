/* MP 1v1 L3s: Fan vote, Guess the score, Cheer battle, Up next, Caster prediction, Did you know, Match point, Series tracker, Finalist face-off, Road to the Finals, Maps won by mode. Rules shared by LowerThirds.html (the overlay) and l3-editor.html (the L3 tab).
   Needs bracket-1v1.js first (bk1Resolve). BR Solo / BR Squad: l3-br.js, reached when 'saved' is l31BrSaved() instead of the bracket.
   Saved in the 'mp1v1_l3' overlay-styles bucket through POST /api/overlay-nudge (every save also sends the 'stylepatch' event):
     settings        { question, voteMatch, nextTitle, nextMatch, castTitle, castMatch, record }   ...Match = 'auto' or a match id below
     vote:<pair>     { name, pct }     pct = that player's %, '' = no votes typed yet
     picks:<pair>    { list: [{ caster, pick }] }
     score:<pair>    { name, list: [votes or % of each score, in l31Scores order for that player on the left] }   '' = not typed yet
     cheer:<pair>    { name, l, r }    comments counted for that player / the other one, '' = not typed yet
     games:<pair>    { a, b, list: [{ mode, map, win }] }   maps of a series, kept by LowerThirds.html so facts still know them later
     fact            { skip: [ids], pin: id }   facts left out / the one to keep on screen
     live            { on: 'vote' | 'score' | 'cheer' | 'next' | 'cast' | 'fact' | 'point' | 'series' | 'face' | 'road' | 'mode' | '', at, key, until }   key = the match point it was shown for, until = the automatic one ends
   Votes and picks belong to a pair of players, so a new match never shows the numbers of the old one. */
const L31_FILE = 'mp1v1_l3';
let l31Rk = false;   /* Rookies Challenger project: set by the page. The Winter Cup prizes and its 1v1 rulebook are not used there */
const l31Is5 = ms => /^5V5$/i.test((ms && ms.mode) || '');
const L31_DEFAULTS = { question: 'Who will win in First Series?', voteMatch: 'auto', nextTitle: 'Up Next', nextMatch: 'auto', castTitle: 'Caster Prediction', castMatch: 'auto', record: true,
  scoreTitle: 'Guess the score', scoreMatch: 'auto', cheerTitle: 'Cheer battle', cheerMatch: 'auto', factTitle: 'Did you know?', factSecs: 12, pointTitle: 'Match point', pointAuto: false,
  seriesTitle: 'Series tracker', faceTitle: 'Finalist face-off', faceMatch: 'auto', roadTitle: 'Road to the Finals', roadMatch: 'auto', modeTitle: 'Maps won by mode' };
const l31Same = s => String(s || '').normalize('NFC').trim().toLowerCase();
const l31Key = (a, b) => [l31Same(a), l31Same(b)].sort().join('|');
const l31Settings = conf => Object.assign({}, L31_DEFAULTS, (conf && conf.settings) || {});

/* 5v5: the round comes from the Match Board stage. '' = the stage does not say it (like "5v5 MP Finals") */
function l31Round(stage) {
  const s = l31Same(stage), n = /(?:round of|top)\s*(128|64|32|16|8|4)\b/.exec(s);
  if (n) return { 8: 'r1', 4: 'sf' }[n[1]] || 'ro' + n[1];
  return /quarter/.test(s) ? 'r1' : /semi/.test(s) ? 'sf' : /3rd|third/.test(s) ? 'third' : /grand\s*finals?|^finals?$/.test(s) ? 'f' : '';
}
/* 5v5: Today's Matches of the Match Board, in order. Empty = the bracket is used */
function l31Day(ms) {
  const round = l31Round(ms.stage), need = Math.floor(l31BestOf({}, ms) / 2) + 1;
  return (ms.todayMatches || []).map((m, i) => {
    const r = /^\s*(\d)\s*[-–—:]\s*(\d)\s*$/.exec(m.result || ''), a = String(m.team1Name || '').trim(), b = String(m.team2Name || '').trim(), sa = r ? +r[1] : 0, sb = r ? +r[2] : 0;
    return { id: 'day-' + (i + 1), name: 'Match ' + (i + 1), label: round ? ms.stage : '', round, a, b, showA: a, showB: b, win: sa >= need && sa > sb ? a : sb >= need && sb > sa ? b : '', sa, sb, off: false };
  }).filter(m => m.a && m.b);
}
/* every match of the bracket in playing order; board = the pair on the Match Board now */
function l31Matches(saved, ms) {
  if (saved && saved.br) return l31BrMatches(saved);
  const d = bk1Resolve(saved, ms);
  const one = (id, name, label, m, pa, pb) => {
    const a = m.a.team || '', b = m.b.team || '';
    return { id, name, label: String(label || '').trim(), a, b, showA: a || pa, showB: b || pb, win: m.win === 'a' ? a : m.win === 'b' ? b : '', sa: Number(m.a.score) || 0, sb: Number(m.b.score) || 0, off: /off\s*-?\s*stream/i.test(label || '') };
  };
  const day = l31Is5(ms) ? l31Day(ms) : [];
  const list = day.length ? day : d.r1.map((m, i) => one('r1-' + (i + 1), 'Match ' + (i + 1), d.labels[0], m, '', ''))
    .concat(d.sf.map((m, i) => one('sf-' + (i + 1), 'Semi-Final ' + (i + 1), d.labels[1], m, 'Winner M' + (i * 2 + 1), 'Winner M' + (i * 2 + 2))))
    .concat([one('third-1', 'Battle for 3rd', d.labels[3], d.third[0], 'Loser SF1', 'Loser SF2'), one('f-1', 'Final', d.labels[2], d.f[0], 'Winner SF1', 'Winner SF2')]);
  const h = ms && ms.home && ms.home.name, w = ms && ms.away && ms.away.name;
  let board = null;
  if (h && w && ms.home.teamId && ms.away.teamId) {
    board = list.find(m => m.a && m.b && l31Key(m.a, m.b) === l31Key(h, w));
    /* same sides as on the score plate */
    const flip = board && l31Same(board.a) !== l31Same(h), at = flip ? [board.sb, board.sa] : board ? [board.sa, board.sb] : [Number(ms.home.score) || 0, Number(ms.away.score) || 0];
    board = Object.assign({}, board || { id: 'board', name: 'Match Board', label: '', round: l31Is5(ms) ? l31Round(ms.stage) : '', win: '', off: false }, { sa: at[0], sb: at[1] }, { a: h, b: w, showA: h, showB: w });
  }
  return { list, board };
}
/* the match an L3 is about. next: first match without a winner that is not the one on the Match Board; an offstream match is skipped */
function l31Pick(kind, set, mm) {
  if (mm.br) return l31BrPick(kind, set, mm);
  const want = set[kind + 'Match'];
  if (want && want !== 'auto') {
    const m = mm.list.find(x => x.id === want);
    if (m) return m;
  }
  if (kind !== 'next') return mm.board;
  return mm.list.find(m => !m.win && !m.off && !(mm.board && m.a && m.b && l31Key(m.a, m.b) === l31Key(mm.board.a, mm.board.b))) || null;
}
/* % of player a, or null while no votes are typed */
function l31Pct(vote, a) {
  if (!vote || vote.pct === '' || vote.pct == null || !Number.isFinite(Number(vote.pct))) return null;
  const p = Math.min(100, Math.max(0, Math.round(Number(vote.pct))));
  return l31Same(vote.name) === l31Same(a) ? p : 100 - p;
}
/* best of 3 / 5 of a match: its label, else the Match Board series */
function l31BestOf(m, ms) { const r = /BO\s*(\d+)/i.exec(m.label || '') || /(\d+)/.exec((ms && ms.series) || ''); return r ? Number(r[1]) : 3; }
/* every possible final score, left player first: BO3 = 2-0, 2-1, 1-2, 0-2 */
function l31Scores(bo) {
  const n = Math.floor(bo / 2) + 1, a = [], b = [];
  for (let i = 0; i < n; i++) { a.push([n, i]); b.unshift([i, n]); }
  return a.concat(b);
}
/* % per score with player a on the left, or null while nothing is typed. Votes or percentages can be typed: the total always becomes 100. */
function l31ScorePct(saved, a, count) {
  if (!saved || !Array.isArray(saved.list) || saved.list.length !== count || !saved.list.some(v => v !== '' && v != null)) return null;
  const n = saved.list.map(v => Math.max(0, Number(v) || 0)), sum = n.reduce((x, y) => x + y, 0);
  if (!sum) return null;
  const raw = n.map(v => v / sum * 100), l = raw.map(Math.floor);
  raw.map((v, i) => [v - l[i], i]).sort((x, y) => y[0] - x[0] || x[1] - y[1]).slice(0, 100 - l.reduce((x, y) => x + y, 0)).forEach(([, i]) => { l[i]++; });
  return l31Same(saved.name) === l31Same(a) ? l : l.reverse();
}
/* typed counts [a, b], or null */
function l31Cheer(saved, a) {
  if (!saved || ((saved.l === '' || saved.l == null) && (saved.r === '' || saved.r == null))) return null;
  const n = v => Math.min(999999, Math.max(0, Math.round(Number(v) || 0))), l = [n(saved.l), n(saved.r)];
  return l31Same(saved.name) === l31Same(a) ? l : l.reverse();
}
/* right / total predictions of each caster over the finished matches */
function l31Records(conf, mm) {
  const out = {};
  mm.list.forEach(m => {
    if (!m.win) return;
    (((conf || {})['picks:' + l31Key(m.a, m.b)] || {}).list || []).forEach(p => {
      if (!p.caster || !p.pick) return;
      const k = l31Same(p.caster), r = out[k] = out[k] || { caster: p.caster, right: 0, total: 0 };
      r.total++; if (l31Same(p.pick) === l31Same(m.win)) r.right++;
    });
  });
  return out;
}
/* ── Match point ── what the winner of a match gets */
function l31Prize(m) {
  const r = m.round || String(m.id).split('-')[0];
  return /^ro/.test(r) ? (r === 'ro16' ? 'the Quarter Finals' : 'the Round of ' + r.slice(2) / 2) : r === 'r1' ? 'the Semi-Finals' : r === 'sf' ? 'the Finals' : r === 'f' ? 'the Championship' : r === 'third' ? '3rd place' : '';
}
/* one player one map away = that player; both = the last map; null = nobody yet, or the match is over */
function l31Point(conf, mm, ms) {
  if (mm.br) return l31BrPoint(conf, mm);
  const m = mm.board; if (!m || m.win) return null;
  const need = Math.floor(l31BestOf(m, ms) / 2) + 1, x = m.sa === need - 1, y = m.sb === need - 1, prize = l31Prize(m);
  if (need < 2 || (!x && !y) || m.sa >= need || m.sb >= need) return null;
  const out = { kind: 'point', head: l31Settings(conf).pointTitle, key: l31Key(m.a, m.b) + '|' + Math.min(m.sa, m.sb) + '-' + Math.max(m.sa, m.sb) };
  if (x && y) return Object.assign(out, { a: m.a, b: m.b, realA: true, realB: true, side: '', big: 'Last map', text: prize ? 'For ' + prize : 'Winner takes the match' });
  return Object.assign(out, { a: x ? m.a : '', b: x ? '' : m.b, realA: x, realB: y, side: x ? 'a' : 'b', big: x ? m.a : m.b, text: '1 map away from ' + (prize || 'winning the match') });
}
/* ── Series tracker ── every map of the series on the Match Board. A map after the match is won is left out. */
function l31Series(conf, mm, ms) {
  const m = mm.board; if (!m) return null;
  const bo = l31BestOf(m, ms), need = Math.floor(bo / 2) + 1, short = { 'team death match': 'TDM', 'search & destroy': 'S&D' }; let a = 0, b = 0, next = true;
  const maps = Array.from({ length: bo }, (_, i) => {
    const g = (ms.games || [])[i] || {}, over = a >= need || b >= need, win = over ? '' : g.winner === 'home' ? 'a' : g.winner === 'away' ? 'b' : '';
    if (win === 'a') a++; else if (win === 'b') b++;
    const now = !win && !over && next; if (now) next = false;
    return { mode: short[l31Same(g.mode)] || g.mode || '', map: g.map || 'Map ' + (i + 1), win, now };
  });
  const over = a >= need || b >= need;
  return { kind: 'series', head: l31Settings(conf).seriesTitle, a: m.a, b: m.b, realA: true, realB: true, sa: a, sb: b, maps: over ? maps.filter(g => g.win) : maps, bo };
}
/* ── Finalist face-off ── maps won and lost in the matches a player finished before this one (null = no finished match yet).
   A result not typed in Today's Matches yet is taken from the maps kept for that series. */
function l31Record(conf, mm, ms, name, skip) {
  const r = { w: 0, l: 0, beat: [], list: [] };
  mm.list.forEach(m => {
    const s = [m.a, m.b].findIndex(n => n && l31Same(n) === l31Same(name));
    if (s < 0 || !m.a || !m.b || m.id === skip) return;
    let x = [m.sa, m.sb], done = !!m.win;
    if (!done) {
      const l = ((conf || {})['games:' + l31Key(m.a, m.b)] || {}).list || [], c = n => l.filter(g => l31Same(g.win) === l31Same(n)).length;
      x = [c(m.a), c(m.b)]; done = Math.max(x[0], x[1]) >= Math.floor(l31BestOf(m, ms) / 2) + 1;
    }
    if (!done) return;
    r.list.push({ round: String(m.id).split('-')[0], name: s ? m.a : m.b, w: x[s], l: x[1 - s] });
    r.w += x[s]; r.l += x[1 - s]; r.beat.push((x[s] > x[1 - s] ? 'beat ' : 'lost to ') + (s ? m.a : m.b) + ' ' + x[s] + '-' + x[1 - s]);
  });
  return r.beat.length ? r : null;
}
function l31Face(conf, mm, ms) {
  const set = l31Settings(conf), m = l31Pick('face', set, mm); if (!m || !m.a || !m.b) return null;
  const x = l31Record(conf, mm, ms, m.a, m.id), y = l31Record(conf, mm, ms, m.b, m.id); if (!x || !y) return null;
  return { kind: 'face', head: set.faceTitle, a: m.a, b: m.b, realA: true, realB: true, won: [x.w, y.w], lost: [x.l, y.l] };
}
/* ── Road to the Finals ── who each player met before this match and the score, one row per round */
function l31Road(conf, mm, ms) {
  const set = l31Settings(conf), m = l31Pick('road', set, mm); if (!m || !m.a || !m.b) return null;
  const x = l31Record(conf, mm, ms, m.a, m.id), y = l31Record(conf, mm, ms, m.b, m.id); if (!x || !y) return null;
  const of = (r, k) => r.list.find(g => g.round === k) || null;
  const day = [x, y].some(r => r.list.some(g => g.round === 'day'));   /* 5v5, Today's Matches: the last two matches of each team */
  const last = r => r.list.slice(-2), rows = day ? [0, 1].map(i => ({ short: 'M' + (i + 1), long: 'Match ' + (i + 1), a: last(x)[i] || null, b: last(y)[i] || null })).filter(r => r.a || r.b) : [['r1', 'QF', 'Quarter Finals'], ['sf', 'SF', 'Semi-Finals']].map(([k, short, long]) => ({ short, long, a: of(x, k), b: of(y, k) })).filter(r => r.a || r.b);
  return rows.length ? { kind: 'road', head: set.roadTitle, a: m.a, b: m.b, realA: true, realB: true, rows } : null;
}
/* ── Maps won by mode ── the match on the Match Board plus the earlier rounds. An earlier round counts only when
   every map of it was recorded for BOTH players, so the two sides are always compared over the same rounds. */
function l31Mode(conf, mm, ms) {
  const m = mm.board; if (!m) return null;
  const five = l31Is5(ms), tdm = (ms.games || []).some(g => /death/i.test(g.mode || ''));
  const modes = (five ? [['Hardpoint', /hard/i], ['S&D', /search/i], ['Control', /control/i]].concat(tdm ? [['TDM', /death/i]] : []) : [['TDM', /death/i], ['Hardpoint', /hard/i], ['S&D', /search/i]]).map(([name, is]) => ({ name, is, a: 0, b: 0 })), rounds = [], missing = [];
  const add = (list, who, k) => list.forEach(g => { const o = modes.find(x => x.is.test(g.mode)); if (o && l31Same(g.win) === l31Same(who)) o[k]++; });
  const whole = (who, k) => {
    const x = mm.list.find(g => g.id !== m.id && String(g.id).split('-')[0] === k && [g.a, g.b].some(n => n && l31Same(n) === l31Same(who)));
    if (!x || !x.a || !x.b) return null;
    const l = ((conf || {})['games:' + l31Key(x.a, x.b)] || {}).list || [], n = p => l.filter(g => l31Same(g.win) === l31Same(p)).length, need = Math.floor(l31BestOf(x, ms) / 2) + 1;
    const ok = l.every(g => modes.some(o => o.is.test(g.mode))) && (x.win ? n(x.a) === x.sa && n(x.b) === x.sb : Math.max(n(x.a), n(x.b)) >= need);
    return { played: !!x.win || ok, list: ok ? l : null };
  };
  if (!five) [['r1', 'QF'], ['sf', 'SF']].forEach(([k, name]) => {
    const x = whole(m.a, k), y = whole(m.b, k); if (!x || !y || !x.played || !y.played) return;
    if (!x.list || !y.list) { missing.push(name); return; }
    add(x.list, m.a, 'a'); add(y.list, m.b, 'b'); rounds.push(name);
  });
  const now = (ms.games || []).filter(g => g.winner).map(g => ({ mode: g.mode || '', win: g.winner === 'home' ? m.a : m.b }));
  if (now.length) { add(now, m.a, 'a'); add(now, m.b, 'b'); rounds.push({ r1: 'QF', sf: 'SF', f: 'Final', third: '3rd' }[String(m.id).split('-')[0]] || (five ? '' : 'Now')); }
  if (!rounds.length) return null;
  return { kind: 'mode', head: [l31Settings(conf).modeTitle, rounds.join(' + ')].filter(Boolean).join(' · '), a: m.a, b: m.b, realA: true, realB: true, modes: modes.map(o => ({ name: o.name, a: o.a, b: o.b })), rounds, missing };
}
/* the L3 that is really on air now: not one from yesterday, not an alert that ended or whose moment has passed */
function l31Live(conf, saved, ms) {
  const v = (conf || {}).live || {};
  if (!v.on || !l31GameMode(ms) || (v.mode || 'MP1V1') !== l31GameMode(ms) || Date.now() - (Number(v.at) || 0) > 6 * 3600e3) return '';
  if (v.on === 'point') {
    if (v.until && Date.now() > v.until) return '';
    const p = l31Point(conf, l31Matches(saved, ms), ms);
    if (!p || (v.key && v.key !== p.key)) return '';
  }
  return v.on;
}

/* ── Did you know: every fact is worked out from the Match Board and the bracket, plus the S3 rulebook and the maps' history.
   Rulebook, Multiplayer 1v1 settings: TDM 20 kills / 15 min, Hardpoint 250 points / 10 min, S&D 9 rounds / 2 min each. */
const L31_RULES = {
  'team death match': ['In 1v1 Team Death Match, the first player to 20 kills wins.', 'A 1v1 Team Death Match has a 15-minute time limit.'],
  'hardpoint': ['In 1v1 Hardpoint, the first player to 250 points wins.', 'A 1v1 Hardpoint has a 10-minute time limit.'],
  'search & destroy': ['In 1v1 Search & Destroy, the first player to win 9 rounds wins.', 'Each Search & Destroy round has a 2-minute time limit.'],
};
/* only what could be confirmed (Activision / Call of Duty blog, GameSpot, Dot Esports). A map that is not here gets no history fact. */
const L31_MAPS = {
  'nuketown russia': 'Nuketown Russia was first seen in Call of Duty: Black Ops 4.',
  'killhouse': 'Killhouse comes from Call of Duty 4: Modern Warfare.',
  'rust': 'Rust first appeared in Modern Warfare 2 in 2009. It was the smallest map in that game.',
  'shipment': 'Shipment comes from Call of Duty 4: Modern Warfare. It is one of the smallest maps in the series.',
  'cage': 'Cage was the first multiplayer map made just for Call of Duty: Mobile.',
  'summit': 'Summit comes from the first Call of Duty: Black Ops.',
  'hacienda': 'Hacienda comes from Black Ops 4. It is the estate of a crime lord in Spain.',
  'takeoff': 'Takeoff was a DLC map in Call of Duty: Black Ops II.',
  'arsenal': 'Arsenal was one of the launch maps of Call of Duty: Black Ops 4.',
  'tunisia': 'Tunisia is a map you can only play in Call of Duty: Mobile.',
  'firing range': 'Firing Range comes from the first Call of Duty: Black Ops in 2010.',
  'coastal': 'Coastal was made for Search & Destroy in Call of Duty: Mobile.',
};
const l31MapPic = map => /^(alcatraz|blackout|isolated|krai|verdansk|rebirth)\b/.test(l31Same(map)) ? '/maps/' + l31Same(map).split(' ')[0] + '_waiting.png' : '/projects/community-gladiators/assets/Maps/' + l31Same(map).replace(/\s+/g, '_') + '.png';
/* [{ id, text, who, side, map }], the ones about this match first. who = player photo, map = map picture */
function l31Facts(conf, saved, ms) {
  if (saved && saved.br) return l31BrFacts(saved);
  const mm = l31Matches(saved, ms), B = mm.board, out = [], add = (id, text, x) => { if (text && !out.some(f => f.id === id)) out.push(Object.assign({ id, text }, x)); };
  const rnd = m => String(m.id).split('-')[0], done = mm.list.filter(m => m.win), other = m => l31Same(m.win) === l31Same(m.a) ? m.b : m.a, res = m => Math.max(m.sa, m.sb) + '-' + Math.min(m.sa, m.sb);
  const onBoard = n => B && l31Same(n) === l31Same(B.b) ? 'b' : 'a', P = n => ({ who: n, side: onBoard(n) });
  const names = { r1: 'Quarter Finals', sf: 'Semi-Finals', f: 'Finals', third: 'Battle for 3rd' }, five = l31Is5(ms), T = five ? 'team' : 'player', into = m => names[rnd(m)] ? 'in the ' + names[rnd(m)] : 'earlier today';
  if (B) {
    const games = (ms.games || []).slice(0, l31BestOf(B, ms)), need = Math.floor(l31BestOf(B, ms) / 2) + 1;
    const last = games.map((g, i) => [g, i]).filter(([g]) => g.winner).pop(), at = games.findIndex(g => !g.winner), cur = B.win || at < 0 ? null : games[at];
    if (cur && cur.mode && cur.map) add('now-' + at, 'Map ' + (at + 1) + ' of this match is ' + cur.mode + ' on ' + cur.map + '.', { map: cur.map });
    if (last && !B.win) { const w = last[0].winner === 'home' ? B.a : B.b; if (last[0].map) add('won-' + last[1], w + ' won Map ' + (last[1] + 1) + (last[0].mode ? ', ' + last[0].mode : '') + ' on ' + last[0].map + '.', P(w)); }
    if (cur && !five && !l31Rk) (L31_RULES[l31Same(cur.mode)] || []).forEach((t, i) => add('rule-' + l31Same(cur.mode) + '-' + i, t, { map: cur.map }));
    if (!B.win && five) { const z = l31Prize(B); add('need', 'The first team to win ' + need + ' maps ' + (!z ? 'wins this match.' : B.round === 'f' || rnd(B) === 'f' ? 'is the champion.' : z === '3rd place' ? 'takes 3rd place.' : 'goes to ' + z + '.')); }
    else if (!B.win && l31Prize(B)) add('need', 'The first player to win ' + need + ' maps ' + ({ r1: 'goes to the Semi-Finals.', sf: 'goes to the Finals.', f: 'is the MP 1v1 Champion.', third: 'takes 3rd place.' })[rnd(B)]);
    /* who waits for the winner */
    const k = /^(r1|sf)-(\d)$/.exec(B.id);
    if (k && !B.win) { const s = mm.list.find(m => m.id === k[1] + '-' + (k[2] % 2 ? +k[2] + 1 : k[2] - 1)); if (s && s.win) add('wait', 'The winner of this match will face ' + s.win + ' in the ' + (k[1] === 'r1' ? 'Semi-Finals' : 'Finals') + '.', { who: s.win }); }
    [B.a, B.b].forEach(n => done.filter(m => m.id !== B.id && l31Same(m.win) === l31Same(n)).forEach(m => add('beat-' + l31Same(n) + '-' + m.id, n + ' beat ' + other(m) + ' ' + res(m) + ' ' + into(m) + '.', P(n))));
    if (!B.win) games.forEach(g => { const t = L31_MAPS[l31Same(g.map)]; if (t) add('map-' + l31Same(g.map), t, { map: g.map }); });
  }
  /* maps won and lost so far by everybody still in, from the scores */
  const rec = {}, lost = new Set(done.filter(m => rnd(m) === 'r1' || rnd(m) === 'sf' || rnd(m) === 'day').map(m => l31Same(other(m))));
  mm.list.forEach(m => { if (!m.a || !m.b) return; [[m.a, m.sa, m.sb], [m.b, m.sb, m.sa]].forEach(([n, w, l]) => { const r = rec[l31Same(n)] = rec[l31Same(n)] || { n, w: 0, l: 0 }; r.w += w; r.l += l; }); });
  Object.values(rec).filter(r => r.w >= 2 && !lost.has(l31Same(r.n))).forEach(r => add('rec-' + l31Same(r.n), r.l ? r.n + ' has won ' + r.w + ' of ' + (r.w + r.l) + ' maps so far.' : r.n + ' has not lost a map yet: ' + r.w + ' wins, 0 losses.', B && [B.a, B.b].some(x => l31Same(x) === l31Same(r.n)) ? P(r.n) : { who: r.n }));
  /* wins per mode, from the maps kept for each series. Used only when they agree with the score of that match. */
  const mode = {};
  mm.list.forEach(m => {
    let l = m.a && m.b && (conf || {})['games:' + l31Key(m.a, m.b)]; l = l && Array.isArray(l.list) ? l.list : [];
    if (B && m.id === B.id && (ms.games || []).some(g => g.winner)) l = ms.games.filter(g => g.winner).map(g => ({ mode: g.mode, win: g.winner === 'home' ? B.a : B.b }));
    const c = n => l.filter(g => l31Same(g.win) === l31Same(n)).length;
    if (!l.length || c(m.a) !== m.sa || c(m.b) !== m.sb) return;
    l.forEach(g => { if (g.mode) [m.a, m.b].forEach(n => { const key = l31Same(n) + '|' + l31Same(g.mode), r = mode[key] = mode[key] || { n, mode: g.mode, w: 0, l: 0 }; r[l31Same(g.win) === l31Same(n) ? 'w' : 'l']++; }); });
  });
  Object.keys(mode).forEach(k => { const r = mode[k]; if (r.w >= 2 && !r.l && !lost.has(l31Same(r.n))) add('mode-' + k, r.n + ' has won all ' + r.w + ' ' + r.mode + ' maps so far.', B && [B.a, B.b].some(x => l31Same(x) === l31Same(r.n)) ? P(r.n) : { who: r.n }); });
  /* the tournament */
  const main = mm.list.filter(m => rnd(m) !== 'third'), q = main.filter(m => rnd(m) === 'r1' && m.win).length, left = 8 - lost.size, f = mm.list.find(m => m.id === 'f-1');
  if (five) { /* the bracket below is only for MP 1v1 */ }
  else if (f && f.win) add('champ', f.win + ' is the MP 1v1 Champion after a ' + res(f) + ' win over ' + other(f) + '.', { who: f.win });
  else {
    if (q > 0 && left > 2) add('left', 'Only ' + left + ' of the 8 players can still win the title.');
    if (left === 2) add('left', 'Only 2 players are left. One of them will be the MP 1v1 Champion.');
    if (!q && !l31Rk) add('start', '8 players made it to the MP 1v1 Finals. Only 1 takes the title.');
    if (!l31Rk) add('prize', 'The MP 1v1 Champion wins $500, 2nd place $300 and 3rd place $200.');
  }
  const full = done.filter(m => Math.min(m.sa, m.sb) === Math.max(m.sa, m.sb) - 1).length;
  if (done.length >= 2) add('full', full ? full + ' of the ' + done.length + ' finished matches went to the last map.' : 'None of the ' + done.length + ' finished matches needed the last map.');
  return out;
}
/* the fact on screen at this moment. Every page works it out from the time Show was pressed, so they all show the same one. */
function l31FactNow(conf, saved, ms, now) {
  const set = l31Settings(conf), own = (conf || {}).fact || {}, skip = own.skip || [], all = l31Facts(conf, saved, ms), use = all.filter(f => skip.indexOf(f.id) < 0);
  const secs = Math.min(120, Math.max(6, Number(set.factSecs) || 12));
  const live = (conf || {}).live || {}, from = live.on === 'fact' ? Number(live.at) || 0 : 0;   /* starts with the first one when Show is pressed */
  const f = all.find(x => x.id === own.pin) || use[Math.max(0, Math.floor(((now || Date.now()) - from) / (secs * 1000))) % (use.length || 1)];
  if (!f) return null;
  return { kind: 'fact', id: f.id, head: set.factTitle, text: f.text, a: f.who || '', b: '', realA: !!f.who, realB: false, side: f.side || '', pic: f.map ? l31MapPic(f.map) : '' };
}
/* everything one L3 shows, or null when there is nothing to show */
function l31Build(kind, conf, saved, ms, now) {
  if (saved && saved.br) return l31BrBuild(kind, conf, saved, now);
  const d = l31BuildMp(kind, conf, saved, ms, now);
  if (d && l31Is5(ms)) d.team = true;   /* logos instead of player photos */
  return d;
}
function l31BuildMp(kind, conf, saved, ms, now) {
  if (kind === 'ask') return null;   /* BR Solo only */
  const set = l31Settings(conf), mm = l31Matches(saved, ms);
  if (kind === 'fact') return l31FactNow(conf, saved, ms, now);
  if (kind === 'point') return l31Point(conf, mm, ms);
  if (kind === 'series') return l31Series(conf, mm, ms);
  if (kind === 'face') return l31Face(conf, mm, ms);
  if (kind === 'road') return l31Road(conf, mm, ms);
  if (kind === 'mode') return l31Mode(conf, mm, ms);
  const m = l31Pick(kind, set, mm);
  if (!m || !m.showA || !m.showB) return null;
  if (kind !== 'next' && (!m.a || !m.b)) return null;
  const out = { kind, a: m.showA, b: m.showB, realA: !!m.a, realB: !!m.b, id: m.id };
  if (kind === 'vote') { out.head = set.question; out.pct = l31Pct((conf || {})['vote:' + l31Key(m.a, m.b)], m.a); }
  if (kind === 'score') {
    out.scores = l31Scores(l31BestOf(m, ms)); out.head = set.scoreTitle;
    out.pcts = l31ScorePct((conf || {})['score:' + l31Key(m.a, m.b)], m.a, out.scores.length);
  }
  if (kind === 'cheer') { out.head = set.cheerTitle; out.cheer = l31Cheer((conf || {})['cheer:' + l31Key(m.a, m.b)], m.a); }
  if (kind === 'next') { out.head = [set.nextTitle, m.label].map(s => String(s || '').trim()).filter(Boolean).join(' · '); }
  if (kind === 'cast') {
    const rec = set.record ? l31Records(conf, mm) : {};
    const list = (((conf || {})['picks:' + l31Key(m.a, m.b)] || {}).list || []).filter(p => p.caster && p.pick);
    const side = n => list.filter(p => l31Same(p.pick) === l31Same(n)).map(p => { const r = rec[l31Same(p.caster)]; return { caster: p.caster, rec: r ? r.right + '/' + r.total : '' }; });
    out.head = set.castTitle; out.castA = side(m.a); out.castB = side(m.b);
  }
  return out;
}
/* same head size and place for every player photo in a w x h box */
function l31Head(im, w, h, H) {
  let top = .1, mid = .5;
  try {
    const n = 200, c = document.createElement('canvas'); c.width = c.height = n;
    const x = c.getContext('2d'); x.drawImage(im, 0, 0, n, n);
    const d = x.getImageData(0, 0, n, n).data; let y0 = -1, a = n, b = -1;
    for (let y = 0; y < n && (y0 < 0 || y < y0 + 36); y++) for (let i = 0; i < n; i++) if (d[(y * n + i) * 4 + 3] > 60) {
      if (y0 < 0) y0 = y; if (i < a) a = i; if (i > b) b = i;
    }
    if (b >= 0) { top = y0 / n; mid = Math.min(Math.max((a + b + 1) / 2 / n, .35), .65); }
  } catch (e) {}
  im.style.width = im.style.height = H + 'px';
  im.style.top = Math.round(Math.max(h * .06 - top * H, h - H)) + 'px';
  im.style.left = Math.round(w / 2 - mid * H) + 'px';
}
