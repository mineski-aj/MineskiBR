/* ── overlay-rk-ingame.js — Rookies Challenger in-game extras (body.proj-rk, set in overlay-scoreboard.js; look: "ROOKIES CHALLENGER"
   in ingame.css). Puts the Rookies lockup on the BR bug and the MP bottom tag, and builds the Map Tracker (#rk-trk), the card on the right in
   MP. The tracker needs no operator: it follows the series on the Match Board and never says which player is being watched, so any observer
   can be on air. Two pages take turns: the map being played (picture, mode, name) and the whole series
   (both team names in the colour of their side, a picture for every map). Colours are the game's own:
   left side = blue, right side = yellow. ── */
(function () {
  var NOW_MS = 9000, SERIES_MS = 7000, A = '/projects/rookie-cup/assets/Rookies/';
  var scene = document.getElementById('scene');
  function el(cls, text, into) { var e = document.createElement('div'); e.className = cls; if (text != null) { var s = document.createElement('span'); s.textContent = text; e.appendChild(s); } if (into) into.appendChild(e); return e; }
  function lockup(into) { var l = el('rk-lock', null, into); l.innerHTML = '<img class="rk-lk1" src="' + A + 'rk_logo.png" alt=""><img class="rk-lk2" src="' + A + 'rk_challenger.png" alt=""><img class="rk-lk3" src="' + A + 'rk_season.png" alt="">'; }
  lockup(document.getElementById('sb-mainheader1')); lockup(document.getElementById('cg-mp-tag-logo'));

  var card = el('', null, scene); card.id = 'rk-trk';
  var body = el('rkt-body', null, card);
  var on = false, sig = '', page = null, timer = 0, run = 0, won = '', pages = {};

  /* map name -> its picture; a map without one keeps the blue background */
  function mapPic(name) {
    var slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    return slug ? '/projects/community-gladiators/assets/Maps/' + (slug === 'nuketown' ? 'nuketown_russia' : slug) + '.png' : '';
  }
  function load(src) { return new Promise(function (ok) { if (!src) return ok(''); var i = new Image(); i.onload = function () { ok(src); }; i.onerror = function () { ok(''); }; i.src = src; setTimeout(function () { ok(''); }, 2500); }); }
  /* biggest size that fits the box; with two = true a long text may use two lines */
  function fit(box, max, min, two) {
    var s = box.firstElementChild, z = max, cs = getComputedStyle(box), w = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), h = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    s.style.fontSize = z + 'px'; s.style.whiteSpace = 'nowrap';
    while (s.offsetWidth > w && z > min) s.style.fontSize = (--z) + 'px';
    if (!two || z > max * .82 || s.textContent.indexOf(' ') < 0) return;
    var one = z; z = max; s.style.whiteSpace = 'normal'; s.style.fontSize = z + 'px';
    while ((s.offsetHeight > h || s.scrollWidth > w) && z > one) s.style.fontSize = (--z) + 'px';
    if (z <= one) { s.style.whiteSpace = 'nowrap'; s.style.fontSize = one + 'px'; }
  }
  var SHORT = { 'search & destroy': 'S&D', 'team death match': 'TDM', 'team deathmatch': 'TDM', 'domination': 'DOM', 'free for all': 'FFA' };

  /* the series as the Match Board has it: only maps that can still count */
  function read(ms) {
    var n = parseInt(String(ms.series || 'BO3').replace(/\D/g, ''), 10) || 3, need = Math.floor(n / 2) + 1, h = 0, a = 0, list = [];
    for (var i = 0; i < n; i++) {
      var g = (ms.games || [])[i] || {}, w = g.winner === 'home' ? 'l' : g.winner === 'away' ? 'r' : '';
      if (h >= need || a >= need) break;
      if (w === 'l') h++; if (w === 'r') a++;
      list.push({ mode: String(g.mode || '').trim(), map: String(g.map || '').trim(), won: w });
    }
    var over = h >= need || a >= need, at = Math.min(Math.max(parseInt(ms.game, 10) || 1, 1), list.length) - 1, live = !over && !list[at].won;
    if (!live && !over) for (at = 0; at < list.length - 1 && list[at].won; at++);   /* winner is in, next map not started: that one comes next */
    return { n: n, list: list, at: at, live: live, over: over };
  }
  function nowPage(d, pic) {
    var p = el('rkt-pg rkt-now', null, body), g = d.list[d.at], im = el('rkt-pic', null, p), head = el('rkt-head', null, p); if (pic) im.style.backgroundImage = 'url("' + pic + '")';
    el('rkt-hl', 'BEST OF ' + d.n, head); el('rkt-hr', (d.live ? 'MAP ' : 'NEXT: MAP ') + (d.at + 1), head);
    el('rkt-map', g.map.toUpperCase() || 'MAP TBA', p); el('rkt-mode', g.mode.toUpperCase() || 'MODE TBA', p); return p;
  }
  function seriesPage(d, pics) {
    var p = el('rkt-pg rkt-ser n' + d.list.length, null, body);
    el('rkt-nl', d.names[0], p); el('rkt-bo', 'BEST OF ' + d.n, p); el('rkt-nr', d.names[1], p);
    var row = el('rkt-row', null, p);
    d.list.forEach(function (g, i) {
      var t = el('rkt-t' + (g.won ? ' won-' + g.won : !d.over && i === d.at ? (d.live ? ' live' : ' next') : ''), null, row), im = el('rkt-ti', null, t); if (pics[i]) im.style.backgroundImage = 'url("' + pics[i] + '")';
      t.appendChild(el('rkt-tn', g.won ? 'WON' : !d.over && i === d.at ? (d.live ? 'LIVE' : 'NEXT') : 'MAP ' + (i + 1)));
      t.appendChild(el('rkt-tm', SHORT[g.mode.toLowerCase()] || g.mode.toUpperCase() || 'TBA')); t.appendChild(el('rkt-tp', g.map.toUpperCase() || 'TBA'));
    });
    return p;
  }
  function fitAll() {
    ['.rkt-nl', '.rkt-nr'].forEach(function (c) { fit(pages.series.querySelector(c), 23, 10, true); }); fit(pages.series.querySelector('.rkt-bo'), 19, 10);
    if (pages.now) { fit(pages.now.querySelector('.rkt-hl'), 22, 10); fit(pages.now.querySelector('.rkt-hr'), 22, 10); fit(pages.now.querySelector('.rkt-mode'), 58, 18, true); fit(pages.now.querySelector('.rkt-map'), 32, 12); }
    ['.rkt-tm', '.rkt-tp'].forEach(function (q, k) {   /* the tiles share one size */
      var b = [].slice.call(pages.series.querySelectorAll(q)), z = 99, many = b.length > 3;
      b.forEach(function (x) { fit(x, many ? (k ? 16 : 22) : k ? 20 : 36, 9, k && many); z = Math.min(z, parseFloat(x.firstElementChild.style.fontSize)); });
      b.forEach(function (x) { x.firstElementChild.style.fontSize = z + 'px'; });
    });
  }
  function show(name) {   /* the new page fades in over the old one, which goes once it is covered */
    var old = page, p = pages[name]; page = p; clearTimeout(timer);
    [].forEach.call(body.children, function (x) { x.classList.toggle('on', x === p); x.classList.toggle('under', x === old && old !== p); });
    if (pages.now) timer = setTimeout(function () { show(name === 'now' ? 'series' : 'now'); }, name === 'now' ? NOW_MS : SERIES_MS);
  }
  function update() {
    var ms = window._sbMs, b = document.body.classList;
    if (!b.contains('proj-rk') || !b.contains('cg-mp') || !ms) return;
    var d = read(ms); d.names = [ms.home, ms.away].map(function (t) { return String((t && (t.name || t.teamId)) || 'TBA').toUpperCase(); });
    var s = JSON.stringify(d);
    if (s === sig) return; sig = s;
    var my = ++run, now = !d.over && (d.list[d.at].map || d.list[d.at].mode) ? d.list[d.at] : null;
    var w = JSON.stringify([ms.home && ms.home.name, ms.away && ms.away.name]) + '|' + d.list.map(function (g) { return g.won; }).join();
    Promise.all([Promise.all(d.list.map(function (g) { return load(mapPic(g.map)); })), document.fonts.load("900 40px 'Refrigerator Deluxe'").catch(function () {}), document.fonts.load("700 20px 'Refrigerator Deluxe'").catch(function () {})]).then(function (r) {
      if (my !== run) return;
      var old = [].slice.call(body.children), justWon = won && won !== w && won.split('|')[0] === w.split('|')[0] && /[lr]/.test(w.split('|').pop()); won = w;
      card.classList.toggle('live', d.live);
      pages = { now: now ? nowPage(d, r[0][d.at]) : null, series: seriesPage(d, r[0]) };
      fitAll(); void card.offsetWidth;
      show(justWon || !now ? 'series' : 'now');   /* a map was just won: the series first */
      setTimeout(function () { old.forEach(function (x) { x.remove(); }); }, 520);
    });
  }
  /* comes and goes with the scoreboard */
  var back = document.getElementById('sb-scoreboard-back');
  function sync() { var v = back.classList.contains('sb-slide-in'); if (v !== on) { on = v; card.classList.toggle('in', on); if (on && pages.series) show(pages.now ? 'now' : 'series'); } }
  new MutationObserver(function () { setTimeout(sync, 0); }).observe(back, { attributes: true, attributeFilter: ['class'] }); sync();
  setInterval(update, 500);
  if (/[?&]preview=1(?:&|$)/.test(location.search)) setInterval(function () { if (pages.series) fitAll(); }, 700);   /* Edit tab: sizes change through injected CSS */
})();
