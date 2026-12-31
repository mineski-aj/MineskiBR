/* BR Solo + BR Squad version of the L3 tab's L3s (rules of MP 1v1: l3-1v1.js, load that one first). Used by LowerThirds.html and l3-editor.html.
   Everything comes from the live tally sheet, so there is nothing to type except votes and caster picks:
     vote / cheer / cast / face / road / mode   two players (solo) or two squads: 'auto' = 1st vs 2nd, 'h2h' = the pair of the Team H2H, or a fixed pair
     vote: up to 10 players or squads (a TikTok poll takes 10), two at a time, changing by itself (l31BrPoll)
     face / mode with faceMatch 'switch': #1 vs #2, #3 vs #4 ... #9 vs #10, changing by itself (l31BrFaceTwo)
     ask  in BR Solo: what the players answered in the form, one player at a time (l31BrAsk)
     score   Guess the champion: BR Solo the top 5, BR Squad up to 10, five at a time          next    the next map          point   Final map alert: the leader before the last map
     series  Map winners                            fact    facts from the scores
   Saved in the same 'mp1v1_l3' bucket; settings / fact / point have their own copy per mode ('settings:BRSOLO'...), so MP 1v1 never changes.
   l31BrSaved() makes the object that takes the place of the bracket ("saved") everywhere. */
const L31_BR_BASE = { voteMatch: 'auto', nextTitle: 'Up next', nextMatch: 'auto', castTitle: 'Caster prediction', castMatch: 'auto', record: false, scoreTitle: 'Who will be the champion?', cheerTitle: 'Cheer battle', cheerMatch: 'auto',
  factTitle: 'Did you know?', factSecs: 12, pointTitle: 'Final map', pointAuto: false, seriesTitle: 'Map winners', faceTitle: 'Face-off', faceMatch: 'auto', faceSecs: 6, roadTitle: 'Last 2 maps', roadMatch: 'auto', modeTitle: 'Points breakdown' };
const L31_BR = { BRSOLO: Object.assign({ question: 'Who will win BR Solo?', voteList: 'auto', voteSecs: 4, askTitle: 'Meet the player', askSecs: 7, askPin: '' }, L31_BR_BASE), BR: Object.assign({ question: 'Who will win BR Squad?', voteList: 'auto', voteSecs: 4, scoreList: 'auto', scoreSecs: 6 }, L31_BR_BASE) };
/* MP 5v5: the MP 1v1 rules with teams. Its settings, facts and match point have their own copy too. */
const L31_5V5 = { question: 'Who will win this match?', factTitle: 'Did you know?', faceTitle: 'Face-off', record: true };
/* 'MP1V1' | '5v5' | 'BRSOLO' | 'BR' = the modes with L3s, '' = none */
const l31GameMode = ms => { const m = String((ms && ms.mode) || '').toUpperCase(); return m === '5V5' ? '5v5' : m === 'MP1V1' || L31_BR[m] ? m : ''; };
const l31Own = mode => mode === '5v5' ? L31_5V5 : L31_BR[mode];
const l31Sel = (sel, mode) => l31Own(mode) && /^(settings|fact|point)$/.test(sel) ? sel + ':' + mode : sel;
/* the saved data as one mode sees it */
function l31Of(conf, mode) {
  if (!l31Own(mode)) return conf || {};
  const c = Object.assign({}, conf);
  c.settings = Object.assign({}, l31Own(mode), c['settings:' + mode]); c.fact = c['fact:' + mode] || {}; c.point = c['point:' + mode] || {};
  return c;
}
/* ext = /tally/external, tab = the live tally tab, h2h = /api/team-h2h, conf = raw saved data */
function l31BrSaved(ext, tab, h2h, ms, conf) {
  const txt = v => String(v == null ? '' : v).trim(), num = v => Number(v) || 0, mode = l31GameMode(ms), solo = mode === 'BRSOLO';
  const sheet = ((ext && ext.sheets) || []).find(s => l31Same(s.name) === l31Same(tab)), out = { br: true, mode, solo, tab, teams: [], maps: [], cur: 0, lock: {} };
  if (!sheet) return out;
  let rows = (ms.todayMaps || []).slice(0, parseInt(ms.todayMapsCount, 10) || undefined), cur = (parseInt(ms.match, 10) || 1) - 1;
  const g = /^groupstage\s*-\s*([a-d])$/i.exec(ms.stage || '');
  if (g) {   /* the Match Board counts through all groups, the sheet starts at Map 1 in each group (getSheetMapNumber in lib/tallyRoster.js) */
    const own = r => txt(r && r.groupMatch).toUpperCase() === g[1].toUpperCase(), at = rows.slice(0, cur + 1).filter(own).length - 1;
    if (rows.some(own)) { rows = rows.filter(own); cur = Math.max(0, at); }
  }
  let cols = (sheet.mapNames || []).slice().sort((a, b) => a.map - b.map);
  if (rows.length) cols = cols.filter(m => m.map <= rows.length);
  out.cur = Math.min(Math.max(cur, 0), Math.max(cols.length - 1, 0));
  let t = null;
  (sheet.dataRows || []).forEach(r => {
    if (!txt(r[0])) return;
    t = { name: txt(r[0]), maps: cols.map(m => { const c = m.startCol, k = num(r[c + 2]), ps = num(r[c + 3]); return { p: num(r[c]), k, ps, tp: Math.round((k + ps) * 100) / 100 }; }) };
    out.teams.push(t);
  });
  out.maps = cols.map((m, i) => {
    const win = out.teams.find(x => x.maps[i].p === 1);
    return { n: i + 1, name: txt(rows[i] && rows[i].mapName) || txt(m.name) || 'Map ' + (i + 1), played: out.teams.some(x => x.maps[i].p || x.maps[i].k), win: win ? win.name : '' };
  });
  const sum = (x, k, to) => Math.round(x.maps.slice(0, to).reduce((a, m) => a + m[k], 0) * 100) / 100;
  /* same order as the Overall Ranking */
  out.rank = to => out.teams.map(x => ({ name: x.name, maps: x.maps, total: sum(x, 'tp', to), kills: sum(x, 'k', to), place: sum(x, 'ps', to), wins: x.maps.slice(0, to).filter(m => m.p === 1).length }))
    .sort((a, b) => b.total - a.total || b.wins - a.wins || b.kills - a.kills || a.name.localeCompare(b.name));
  out.teams = out.rank();
  const l = (conf || {}).live || {};
  /* on air with 'auto': the pair stays the one it was shown with, so a change in the ranking never takes the votes off the screen */
  if (l.on && l.mode === mode && /^(pair|list):/.test(l.key || '')) out.lock[l.on] = l.key;
  out.h2h = h2h && h2h.a && h2h.b ? [h2h.a.name, h2h.b.name] : null;
  return out;
}
/* same shape as l31Matches: list = the pairs to pick from, board = 1st vs 2nd */
function l31BrMatches(s) {
  const make = (x, y, id, name) => ({ id: id || 'pair:' + x.name + '|' + y.name, pair: 'pair:' + x.name + '|' + y.name, name, label: '', a: x.name, b: y.name, showA: x.name, showB: y.name, win: '', sa: 0, sb: 0, off: false });
  const T = s.teams, list = [], byName = n => T.find(t => l31Same(t.name) === l31Same(n));
  if (s.h2h) { const x = byName(s.h2h[0]), y = byName(s.h2h[1]); if (x && y && x !== y) list.push(make(x, y, 'h2h', 'Same as Team H2H')); }
  for (let i = 0; i + 1 < T.length; i++) list.push(make(T[i], T[i + 1], '', '#' + (i + 1) + ' and #' + (i + 2)));
  const find = id => { for (const x of T) for (const y of T) if (x !== y && 'pair:' + x.name + '|' + y.name === id) return make(x, y, '', 'Picked'); return null; };
  return { br: s, list, board: T.length > 1 ? make(T[0], T[1], '', '#1 and #2') : null, find };
}
function l31BrPick(kind, set, mm) {
  const want = set[kind + 'Match'], lock = mm.br.lock[kind];
  return (want && want !== 'auto' && (mm.list.find(m => m.id === want) || mm.find(want))) || (lock && mm.find(lock)) || mm.board;
}
const l31BrTwo = (mm, m) => [m.a, m.b].map(n => mm.br.teams.find(t => t.name === n));
const l31BrOut = (mm, x) => Object.assign({ br: mm.br.solo ? 'solo' : 'squad', a: '', b: '', realA: !!x.a, realB: !!x.b }, x);
const l31BrPts = n => n + (n === 1 ? ' point' : ' points');
/* next map: this one while nothing is typed for it, else the one after it; null = the last map has started */
function l31BrNextMap(s, want) {
  const w = /^map:(\d+)$/.exec(want || ''), c = s.maps[s.cur];
  if (w && s.maps[w[1] - 1]) return s.maps[w[1] - 1];
  return !c ? null : c.played ? s.maps[s.cur + 1] || null : c;
}
/* Guess the champion in BR Solo: the top 5. Once votes are typed the five names stay, until the votes are cleared. */
const l31BrChampKey = s => 'champ:' + s.mode + ':' + l31Same(s.tab);
function l31BrChamp(conf, s) {
  const v = (conf || {})[l31BrChampKey(s)] || {}, typed = Array.isArray(v.list) && v.list.some(x => x !== '' && x != null);
  if (typed && Array.isArray(v.names) && v.names.length === v.list.length && v.names.every(n => s.teams.some(t => t.name === n))) return { names: v.names.slice(), list: v.list.slice() };
  const names = s.teams.slice(0, 5).map(t => t.name); return { names, list: names.map(() => '') };
}
/* Fan vote, and Guess the champion in BR Squad (kind 'score', settings.scoreList): the players / squads of the poll (a TikTok poll takes up to 10). settings.voteList = 'auto' (top 10 of the ranking) or the picked names.
   With 'auto' the names stay while votes are typed or while it is on air. Votes: 'votes:<mode>:<tab>' { names, list }. */
const L31_POLL = 10;
const l31BrPollKey = s => 'votes:' + s.mode + ':' + l31Same(s.tab);
function l31BrPoll(conf, s, kind) {
  kind = kind || 'vote';
  const set = l31Settings(conf), pick = set[kind + 'List'], v = (conf || {})[kind === 'score' ? l31BrChampKey(s) : l31BrPollKey(s)] || {}, old = Array.isArray(v.names) && Array.isArray(v.list) ? v : { names: [], list: [] }, here = l => l.filter(n => s.teams.some(t => t.name === n)).slice(0, L31_POLL);
  let names;
  if (Array.isArray(pick)) names = here(pick);
  else {
    let lock = []; try { lock = JSON.parse((/^list:(.*)$/.exec(s.lock[kind] || '') || [])[1] || '[]'); } catch (e) {}
    names = old.list.some(x => x !== '' && x != null) && here(old.names).length === old.names.length ? old.names.slice() : here(lock);
    if (names.length < 2) names = s.teams.slice(0, L31_POLL).map(t => t.name);
  }
  return { names, list: names.map(n => { const i = old.names.indexOf(n); return i < 0 || old.list[i] == null ? '' : old.list[i]; }) };
}
const l31BrPollSecs = conf => Math.min(20, Math.max(3, Number(l31Settings(conf).voteSecs) || 4));
/* seconds of one turn of the L3s that change by themselves (score: BR Squad, face / mode: only with 'switch') */
const l31BrTurnSecs = (conf, kind) => kind === 'ask' ? l31BrAskSecs(conf) : kind === 'vote' ? l31BrPollSecs(conf) : Math.min(20, Math.max(3, Number(l31Settings(conf)[(kind === 'score' ? 'score' : 'face') + 'Secs']) || 6));
/* which turn it is now, counted from the moment Show was pressed */
function l31BrTurn(conf, kind, pages, now) {
  const live = (conf || {}).live || {}, from = live.on === kind ? Number(live.at) || 0 : 0;
  return ((Math.floor(((now || Date.now()) - from) / (l31BrTurnSecs(conf, kind) * 1000)) % pages) + pages) % pages;
}
/* Guess the champion in BR Squad: five boxes at a time, the % and the highest one are counted over the whole poll */
function l31BrChampPoll(conf, mm, now) {
  const p = l31BrPoll(conf, mm.br, 'score'), n = p.names.length; if (n < 2) return null;
  const pages = Math.ceil(n / 5), at = l31BrTurn(conf, 'score', pages, now), i = Math.floor(at * n / pages), j = Math.floor((at + 1) * n / pages), pcts = l31ScorePct({ name: '', list: p.list }, '', n);
  return l31BrOut(mm, { kind: 'score', head: l31Settings(conf).scoreTitle, names: p.names.slice(i, j), pcts: pcts && pcts.slice(i, j), top: pcts ? Math.max(...pcts) : 0, pool: p.names, id: 'list:' + JSON.stringify(p.names) });
}
/* the two on screen now, worked out from the time Show was pressed. An odd number: the last one is shown with the first. */
function l31BrVote(conf, mm, now) {
  const p = l31BrPoll(conf, mm.br), n = p.names.length; if (n < 2) return null;
  const at = l31BrTurn(conf, 'vote', Math.ceil(n / 2), now), i = at * 2, j = (i + 1) % n, pcts = l31ScorePct({ name: '', list: p.list }, '', n);
  return l31BrOut(mm, { kind: 'vote', head: l31Settings(conf).question, a: p.names[i], b: p.names[j], pool: p.names, pct: pcts ? pcts[i] : null, pctB: pcts ? pcts[j] : null, id: 'list:' + JSON.stringify(p.names) });
}
/* Player answers in BR Solo: [IGN as in the tally sheet, favorite gun, plan for the prize money, 1 = the answer was cut off where it was copied from].
   Changed ones are saved in 'answers' { list: [{ name, gun, prize, off, cut }] }. */
const L31_ASK = [
  ['Jinro', 'Hades', 'Buy new device and PC gaming set up'], ['lakiiii.', 'Hades', 'School expenses'], ['VMS SLAYER', 'AK117 (Memento Mori)', 'Pay for my tuition, support my family financially', 1],
  ['152pol95', 'ISO Hemlock', 'Save it and give to family'], ['BURN PandaNŁ', 'Hades, JAK-12', 'I will buy new phone, and buy anything I want', 1], ['GRDS QirnDgaf', 'Hades', 'Treat myself and friends'],
  ['Tasan', 'BY15', "I'll save it for my future needs"], ['TRDS Carl IVY', 'AK117', 'Fix or upgrade my device', 1], ['SOU MPN 999', 'Hades, AK117', 'College tuition'],
  ['FBK JOOJ', 'Hades', 'I will use it to help my family with our daily needs'], ['ROYAL Juán', 'SP-R 208', "If I ever win, I'd rather save the money for future needs", 1], ['VRSE Cr33tASY', 'AK117', 'Buy full draw Hades'],
  ['doofennnn', 'AK117', 'To buy needs'], ['мƤz・RjiLN', 'Fennec', 'Buy a new PC so I can focus on streaming'], ['VEEYAA', 'BP60', 'Not sure'], ['RILEY PICASSO', 'BY15', 'For my 4th year college expenses'],
  ['BK AIRO', 'Jakjak', 'Use it as allowance'], ['LMN・D31TY VV', 'AK117', "First I'll buy my own gaming device, that's my dream", 1], ['mPz jamesLN', 'Hades', 'Allowance']];
/* one row for every player in the tally sheet */
function l31BrAskRows(conf, s) {
  const own = ((conf || {}).answers || {}).list, all = Array.isArray(own) ? own : L31_ASK.map(([name, gun, prize, cut]) => ({ name, gun, prize, cut: !!cut }));
  return s.teams.map(t => Object.assign({ gun: '', prize: '', off: false, cut: false }, all.find(r => l31Same(r.name) === l31Same(t.name)), { name: t.name })).sort((a, b) => a.name.localeCompare(b.name));
}
const l31BrAskSecs = conf => Math.min(30, Math.max(4, Number(l31Settings(conf).askSecs) || 7));
function l31BrAsk(conf, mm, now) {
  const set = l31Settings(conf), has = l31BrAskRows(conf, mm.br).filter(r => r.gun || r.prize), pin = has.find(r => r.name === set.askPin), use = pin ? [pin] : has.filter(r => !r.off), n = use.length; if (!n) return null;
  const live = (conf || {}).live || {}, from = live.on === 'ask' ? Number(live.at) || 0 : 0, r = use[((Math.floor(((now || Date.now()) - from) / (l31BrAskSecs(conf) * 1000)) % n) + n) % n];
  return l31BrOut(mm, { kind: 'ask', head: [set.askTitle, r.name].filter(Boolean).join(': '), a: r.name, gun: r.gun, prize: r.prize, pool: use.map(x => x.name) });
}
/* finds the player of a pasted IGN, also with another team tag ("ETC JinroGIZY" = Jinro) */
const l31Fold = n => String(n || '').normalize('NFKD').replace(/[Ǝǝ]/g, 'e').replace(/[Łł]/g, 'l').toLowerCase().replace(/[^a-z0-9]/g, '');
function l31BrWho(ign, names) {
  const same = names.find(n => l31Same(n) === l31Same(ign)); if (same) return same;
  const f = l31Fold(ign), hit = names.filter(n => { const g = l31Fold(n); return g && (g === f || (Math.min(g.length, f.length) >= 4 && (f.includes(g) || g.includes(f)))); });
  return hit.length === 1 ? hit[0] : '';
}
/* rows copied from Google Sheets: tabs between cells, quotes around a cell with line breaks */
function l31Cells(text) {
  const rows = [[]]; let c = '', q = false; const t = String(text).replace(/\r\n?/g, '\n'), end = () => { rows[rows.length - 1].push(c.replace(/\s+/g, ' ').trim()); c = ''; };
  for (let i = 0; i < t.length; i++) {
    if (q) { if (t[i] !== '"') c += t[i]; else if (t[i + 1] === '"') { c += '"'; i++; } else q = false; }
    else if (t[i] === '"' && !c) q = true; else if (t[i] === '\t') end(); else if (t[i] === '\n') { end(); rows.push([]); } else c += t[i];
  }
  end(); return rows.filter(r => r.some(Boolean));
}
function l31BrPoint(conf, mm) {
  const s = mm.br, last = s.maps.length - 1;
  if (last < 1 || s.cur !== last || s.maps[last].win || !s.maps.slice(0, last).some(m => m.played)) return null;   /* only on the last map, until its winner is typed */
  const r = s.rank(last), gap = Math.round((r[0].total - ((r[1] || {}).total || 0)) * 100) / 100, out = { kind: 'point', head: l31Settings(conf).pointTitle, key: 'final|' + s.mode + '|' + l31Same(s.tab) };
  if (!gap) return l31BrOut(mm, Object.assign(out, { a: r[0].name, b: r[1].name, side: '', big: 'Tied at the top', text: 'Both have ' + l31BrPts(r[0].total) }));
  return l31BrOut(mm, Object.assign(out, { a: r[0].name, side: 'a', big: r[0].name, text: 'Leads by ' + l31BrPts(gap) + ' before Map ' + s.maps[last].n }));
}
function l31BrSeries(conf, mm) {
  const s = mm.br; if (!s.maps.length) return null;
  return l31BrOut(mm, { kind: 'series', head: l31Settings(conf).seriesTitle, sa: 0, sb: 0, bo: 0, maps: s.maps.map((m, i) => ({ mode: 'Map ' + m.n, map: m.name, who: m.win, win: m.win ? 'a' : '', now: !m.win && i === s.cur })) });
}
/* the two of the Face-off and of the Points breakdown: a pair, or the top 10 two by two */
function l31BrFaceTwo(conf, mm, kind, now) {
  const set = l31Settings(conf), top = mm.br.teams.slice(0, L31_POLL), pages = Math.floor(top.length / 2);
  if (set.faceMatch !== 'switch' || pages < 2) return { m: l31BrPick('face', set, mm) };
  const i = l31BrTurn(conf, kind, pages, now) * 2;
  return { m: mm.find('pair:' + top[i].name + '|' + top[i + 1].name), pool: top.slice(0, pages * 2).map(t => t.name) };
}
function l31BrFace(conf, mm, now) {
  const set = l31Settings(conf), { m, pool } = l31BrFaceTwo(conf, mm, 'face', now); if (!m || !mm.br.maps.some(x => x.played)) return null;
  const [x, y] = l31BrTwo(mm, m);
  return l31BrOut(mm, { kind: 'face', head: set.faceTitle, a: m.a, b: m.b, pool, rows: [['Total points', [x.total, y.total], 1], ['Total kills', [x.kills, y.kills], 1]] });
}
function l31BrRoad(conf, mm) {
  const set = l31Settings(conf), m = l31BrPick('road', set, mm); if (!m) return null;
  const [x, y] = l31BrTwo(mm, m), done = mm.br.maps.filter(g => g.played).slice(-2); if (!done.length) return null;
  const side = (t, g, o) => { const r = t.maps[g.n - 1]; return { big: String(r.tp), name: (r.p ? '#' + r.p + ' · ' : '') + r.k + (r.k === 1 ? ' kill' : ' kills'), less: r.tp < o.maps[g.n - 1].tp }; };
  return l31BrOut(mm, { kind: 'road', head: set.roadTitle, a: m.a, b: m.b, rows: done.map(g => ({ short: 'M' + g.n, a: side(x, g, y), b: side(y, g, x) })) });
}
function l31BrMode(conf, mm, now) {   /* the same two as the Face-off */
  const set = l31Settings(conf), { m, pool } = l31BrFaceTwo(conf, mm, 'mode', now); if (!m || !mm.br.maps.some(x => x.played)) return null;
  const [x, y] = l31BrTwo(mm, m);
  return l31BrOut(mm, { kind: 'mode', head: set.modeTitle, a: m.a, b: m.b, pool, modes: [['Kills', 'kills'], ['Placing', 'place'], ['Map wins', 'wins']].map(([name, k]) => ({ name, a: x[k], b: y[k] })), rounds: [], missing: [] });
}
/* only facts the sheet proves; map history: Call of Duty blog */
const L31_BR_MAPS = { blackout: 'Blackout comes from Call of Duty: Black Ops 4.', verdansk: 'Verdansk comes from Call of Duty: Warzone.' };
function l31BrFacts(s) {
  const out = [], add = (id, text, x) => { if (text) out.push(Object.assign({ id, text }, x)); }, T = s.teams, P = n => ({ who: n, side: 'a' }), won = s.maps.filter(m => m.win), played = s.maps.filter(m => m.played);
  const one = s.solo ? 'player' : 'squad', left = s.maps.length - won.length, pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  if (played.length && T.length > 1) {
    const [a, b] = T, gap = Math.round((a.total - b.total) * 100) / 100;
    add('lead', gap ? a.name + ' leads with ' + l31BrPts(a.total) + '.' : a.name + ' and ' + b.name + ' both have ' + l31BrPts(a.total) + ' at the top.', P(a.name));
    if (gap) add('gap', b.name + ' is ' + l31BrPts(gap) + ' behind the leader.', P(b.name));
    const k = T.slice().sort((x, y) => y.kills - x.kills); if (k[0].kills > k[1].kills) add('kills', k[0].name + ' has the most kills so far: ' + k[0].kills + '.', P(k[0].name));
    let best = null, tie = false; T.forEach(t => played.forEach(m => { const n = t.maps[m.n - 1].k; if (!best || n > best.n) { best = { n, t, m }; tie = false; } else if (n === best.n) tie = true; }));
    if (best && best.n && !tie) add('best', best.t.name + ' got ' + pl(best.n, 'kill') + ' on Map ' + best.m.n + ', the most in one map so far.', P(best.t.name));
    const d = T.slice().sort((x, y) => y.place - x.place); if (d[0].place > d[1].place) add('place', d[0].name + ' has the most placing points: ' + d[0].place + '.', P(d[0].name));
    T.filter(t => t.wins > 1).forEach(t => add('wins-' + l31Same(t.name), t.name + ' has won ' + t.wins + ' maps so far.', P(t.name)));
    if (won.length > 1) T.filter(t => won.every(m => { const p = t.maps[m.n - 1].p; return p > 0 && p <= 5; })).forEach(t => add('top5-' + l31Same(t.name), t.name + ' finished in the top 5 on every map so far.', P(t.name)));
  }
  won.forEach(m => add('won-' + m.n, m.win + ' won Map ' + m.n + ' on ' + m.name + '.', P(m.win)));
  if (won.length && left > 0) add('left', left === 1 ? 'Only 1 map is left.' : left + ' maps are left.');
  if (T.length) add('start', T.length + ' ' + one + 's are playing. Only 1 can finish first.');
  const c = s.maps[s.cur]; if (c) add('map-' + l31Same(c.name), L31_BR_MAPS[l31Same(c.name)], { map: c.name });
  /* what 1st place gives, read from a map that has a winner */
  if (won.length) { const w = T.find(t => t.name === won[0].win), ps = w.maps[won[0].n - 1].ps; if (ps) add('rule', '1st place gives ' + ps + ' placing points. Every kill also counts.'); }
  return out;
}
function l31BrBuild(kind, conf, s, now) {
  const mm = l31BrMatches(s), set = l31Settings(conf);
  if (kind === 'point') return l31BrPoint(conf, mm);
  if (kind === 'series') return l31BrSeries(conf, mm);
  if (kind === 'face') return l31BrFace(conf, mm, now);
  if (kind === 'road') return l31BrRoad(conf, mm);
  if (kind === 'mode') return l31BrMode(conf, mm, now);
  if (kind === 'fact') { const f = l31FactNow(conf, s, {}, now); return f && l31BrOut(mm, f); }
  if (kind === 'next') {
    const m = l31BrNextMap(s, set.nextMatch); if (!m) return null;
    return l31BrOut(mm, { kind, head: set.nextTitle, big: m.name, text: m.n === s.maps.length ? 'Final map' : 'Map ' + m.n + ' of ' + s.maps.length, pic: l31MapPic(m.name), id: 'map:' + m.n });
  }
  if (kind === 'score' && !s.solo) return l31BrChampPoll(conf, mm, now);
  if (kind === 'score') {
    const c = l31BrChamp(conf, s); if (c.names.length < 2) return null;
    return l31BrOut(mm, { kind, head: set.scoreTitle, names: c.names, pcts: l31ScorePct({ name: '', list: c.list }, '', c.names.length) });
  }
  if (kind === 'ask') return s.solo ? l31BrAsk(conf, mm, now) : null;
  if (kind === 'vote') return l31BrVote(conf, mm, now);
  const m = l31BrPick(kind, set, mm); if (!m) return null;
  const out = l31BrOut(mm, { kind, a: m.a, b: m.b, id: m.pair });
  if (kind === 'cheer') { out.head = set.cheerTitle; out.cheer = l31Cheer((conf || {})['cheer:' + l31Key(m.a, m.b)], m.a); }
  if (kind === 'cast') {
    const list = (((conf || {})['picks:' + l31Key(m.a, m.b)] || {}).list || []).filter(p => p.caster && p.pick), side = n => list.filter(p => l31Same(p.pick) === l31Same(n)).map(p => ({ caster: p.caster, rec: '' }));
    out.head = set.castTitle; out.castA = side(m.a); out.castB = side(m.b);
  }
  return out;
}
/* 'live' key: the alert's own key, or the pair to keep while it is on air */
const l31LiveKey = d => (d && (d.key || (d.br && /^(vote|score|cheer|cast)$/.test(d.kind) && d.id))) || '';
