/* MP 1v1 bracket rules, shared by the Bracket scene (Fullscreen.html) and the Bracket tab (bracket-editor.html). */
/* MP 1v1: the bracket as the Match Board has it.
   - Quarter-finals = the first four matches in Today's Matches (once they hold 8 different players); otherwise the ones saved in
     the Bracket tab.
   - Score of a match = its Result in Today's Matches (any row, either order), or the series on the Match Board now if that is
     further along. Only a match the Match Board knows nothing about uses the score saved in the Bracket tab.
   - Each match also gets .win ('a' | 'b' | '') and .board (its score comes from the Match Board); .boardTeams = the players do too.
   - Winners move on by themselves, semi-final losers go to the Battle for 3rd. A later round typed in Today's Matches
     (row 5 and down) also fills the semi-finals before the quarter-final results are in. */
function bk1Resolve(saved, ms) {
  const d = JSON.parse(JSON.stringify(saved)), key = s => String(s || '').normalize('NFC').trim().toLowerCase(), solo = ms && String(ms.mode).toUpperCase() === 'MP1V1';
  const rows = solo ? (ms.todayMatches || []).map(m => {
    const r = /^\s*(\d)\s*[-–—:]\s*(\d)\s*$/.exec(m.result || '');
    return { a: m.team1Name || '', b: m.team2Name || '', s: r ? [+r[1], +r[2]] : null };
  }) : [];
  let live = null;
  if (solo && ms.home && ms.away) {
    const n = parseInt(String(ms.series || '').replace(/\D/g, ''), 10) || 3, need = Math.floor(n / 2) + 1, s = [0, 0];
    (ms.games || []).slice(0, n).forEach(g => { if (s[0] < need && s[1] < need) { if (g.winner === 'home') s[0]++; else if (g.winner === 'away') s[1]++; } });
    live = { a: ms.home.name || '', b: ms.away.name || '', s };
  }
  const wins = i => { const m = /BO\s*(\d+)/i.exec(d.labels[i] || ''); return m ? Math.floor(m[1] / 2) + 1 : [2, 2, 3, 2][i]; };
  const first = rows.slice(0, 4), names = [].concat(...first.map(r => [key(r.a), key(r.b)])).filter(Boolean);
  d.boardTeams = new Set(names).size === 8;
  if (d.boardTeams) first.forEach((r, i) => [['a', r.a], ['b', r.b]].forEach(([s, n]) => {
    if (key(d.r1[i][s].team) === key(n)) return;
    d.r1[i][s] = { team: n, tag: '', score: '' };
    d.r1[i][s === 'a' ? 'b' : 'a'].score = '';   /* a saved score belongs to the old pair */
  }));
  const score = (m, need) => {
    const a = key(m.a.team), b = key(m.b.team);
    if (a && b) {
      const pick = r => !r || !r.s ? null : key(r.a) === a && key(r.b) === b ? r.s : key(r.a) === b && key(r.b) === a ? [r.s[1], r.s[0]] : null;
      const typed = rows.map(pick).filter(Boolean).pop(), now = pick(live), sum = x => x[0] + x[1];
      const best = typed && now ? (sum(now) > sum(typed) ? now : typed) : typed || now;
      m.board = !!best;
      if (best) { const on = best[0] + best[1] > 0; m.a.score = on ? best[0] : ''; m.b.score = on ? best[1] : ''; }   /* 0-0 (not started, or reset) = empty boxes */
    }
    const x = Number(m.a.score) || 0, y = Number(m.b.score) || 0;
    m.win = x >= need && x > y ? 'a' : y >= need && y > x ? 'b' : '';
    if (!m.a.team || !m.b.team) { m.win = ''; m.a.score = m.b.score = ''; }
  };
  const put = (side, from) => { if (!side.team && from && from.team) { side.team = from.team; side.tag = from.tag; } };
  const other = m => m.win === 'a' ? m.b : m.a;
  d.r1.forEach(m => score(m, wins(0)));
  d.sf.forEach((m, i) => {
    const q = [d.r1[i * 2], d.r1[i * 2 + 1]];
    ['a', 'b'].forEach((s, j) => { if (q[j].win) put(m[s], q[j][q[j].win]); });
    const side = (x, n) => ['a', 'b'].find(s => key(x[s].team) === key(n) && key(n));
    rows.slice(4).forEach(r => [[r.a, r.b], [r.b, r.a]].forEach(([p, z]) => {
      const x = side(q[0], p), y = side(q[1], z);
      if (!x || !y || (q[0].win && q[0].win !== x) || (q[1].win && q[1].win !== y)) return;
      put(m.a, q[0][x]); put(m.b, q[1][y]);
    }));
    score(m, wins(1));
    if (m.win) { const s = i ? 'b' : 'a'; put(d.f[0][s], m[m.win]); put(d.third[0][s], other(m)); }
  });
  score(d.f[0], wins(2)); score(d.third[0], wins(3));
  return d;
}
