/* ── overlay-killevents-cg.js — Kill Events popup, Community Gladiators look (frost + navy KV).
     RISING GLADIATOR  = 3 or 4 kills on the current map (tier 0.5, steel)
     RAGING GLADIATOR  = 5 to 9 kills on the current map (tier 1, navy)
     SUPREME GLADIATOR = 10 kills and up               (tier 2, snow)
     FIRST BLOOD       = first kill of the map         (tier 3, sky)
   Each one has its own entrance with the Winter Cup crest, snow and ice:
     FIRST BLOOD: crest frozen in an ice slab that slams down, cracks and is cut in half by a red slash (no spinning)
     RISING: crest comes up behind the bar like a winter sun, aurora, rank-up arrows, snow going up (no spinning)
     RAGING: spinning ice medallion thrown across like a blade into a blizzard
     SUPREME: medallion pulls the snow in, bursts, grows ice crystals and stays on top as a spinning crown
   All movement is CSS; LEAD is how long the entrance plays before the panels open (CSS --d).
   Only draws. Detection, queue, on/off toggle and test buttons stay in overlay-killevents.js, which calls
   window.cgKill.play(item, hold, done) while this project is active. CSS: "kill events (Community Gladiators)" in ingame.css. ── */
(function () {
  var TITLE = { 0.5: 'RISING GLADIATOR', 1: 'RAGING GLADIATOR', 2: 'SUPREME GLADIATOR', 3: 'FIRST BLOOD' }, HOLD = { 0.5: 3000, 1: 4000, 2: 5000, 3: 4000 }, IN_MS = 1000, OUT_MS = 500;
  var LEAD = { 0.5: 300, 1: 160, 2: 880, 3: 420 };
  var root = document.createElement('div');
  root.id = 'cgk-root';
  root.innerHTML =
    '<div id="cgk-fxb"></div><div id="cgk-box"></div><div id="cgk-line"></div><img id="cgk-emblem" src="/projects/community-gladiators/assets/Replay/logo.png" alt="">' +
    '<div id="cgk-photo"><img alt=""></div>' +
    '<div id="cgk-title" class="cgk-t"><span></span></div><div id="cgk-name" class="cgk-t"><span></span></div>' +
    '<div id="cgk-logo"><img alt=""></div><div id="cgk-team" class="cgk-t"><span></span></div>' +
    '<div id="cgk-kills" class="cgk-t"><span><b></b><i>KILLS</i></span></div>' +
    '<div id="cgk-flash"></div><div id="cgk-shards"></div><div id="cgk-fxf"></div>' +
    '<div id="cgk-hero"><div class="cgk-coin g2"></div><div class="cgk-coin g1"></div><div class="cgk-coin"></div></div>';
  document.getElementById('scene').appendChild(root);
  var photo = root.querySelector('#cgk-photo img'), logo = root.querySelector('#cgk-logo img'), count = root.querySelector('#cgk-kills b'), unit = root.querySelector('#cgk-kills i');
  var turn = 0, timers = [];
  function later(fn, ms) { timers.push(setTimeout(fn, ms)); }
  function stop() { turn++; timers.forEach(clearTimeout); timers = []; root.className = ''; ['cgk-shards', 'cgk-fxb', 'cgk-fxf'].forEach(function (id) { document.getElementById(id).innerHTML = ''; }); }

  /* photo folders and files are stored without the characters Windows does not allow (NRX 4:13 -> NRX 413) */
  function part(n) { return encodeURIComponent(String(n == null ? '' : n).replace(/[<>:"|?*]/g, '')); }
  /* first picture that loads; '' when none does within 2.5s */
  function firstOf(urls) {
    return new Promise(function (ok) {
      var i = 0, t = setTimeout(function () { ok(''); }, 2500);
      (function next() {
        if (i >= urls.length) { clearTimeout(t); return ok(''); }
        var im = new Image(), u = urls[i++];
        im.onload = function () { clearTimeout(t); ok(u); };
        im.onerror = next;
        im.src = u;
      })();
    });
  }
  function put(id, text) {
    /* the font has no reversed E: draw it as a mirrored E so it matches the other letters */
    root.querySelector('#' + id + ' span').innerHTML = String(text || '').toUpperCase()
      .replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; })
      .replace(/[\u018e\u01dd]/g, '<b style="display:inline-block;font-weight:inherit;transform:scaleX(-1)">E</b>');
  }
  function fit(id, max, min) {
    var box = root.querySelector('#' + id), sp = box.querySelector('span'), z = max;
    box.style.fontSize = z + 'px';
    while (sp.offsetWidth > box.clientWidth - 24 && z > min) box.style.fontSize = (--z) + 'px';
  }
  function rnd(a, b) { return a + Math.random() * (b - a); }
  /* one particle: css = plain styles, vars = values its keyframes read */
  function bit(layer, cls, css, vars) {
    var e = document.createElement('div');
    e.className = cls;
    Object.keys(css).forEach(function (k) { e.style[k] = css[k]; });
    Object.keys(vars || {}).forEach(function (k) { e.style.setProperty(k, vars[k]); });
    document.getElementById(layer).appendChild(e);
  }
  function px(n) { return Math.round(n) + 'px'; }
  function shards(n, reach, delay) {
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2, d = rnd(150, reach), z = px(rnd(9, 28));
      bit('cgk-shards', 'cgk-shard' + (i % 4 ? '' : ' cgk-tint'), { width: z, height: z, animationDelay: px(delay + rnd(0, 80)).replace('px', 'ms') },
        { '--x': px(Math.cos(a) * d * 1.6), '--y': px(Math.sin(a) * d * .62 - 40), '--r': Math.round(rnd(-300, 300)) + 'deg' });
    }
  }
  /* falling / rising / blowing snow that keeps going while the popup is on screen */
  function snow(n, delay, make) {
    for (var i = 0; i < n; i++) {
      var o = make(i), z = px(o.z);
      bit('cgk-fxf', 'cgk-drift ' + (o.flake ? 'cgk-flake' : 'cgk-dot' + (i % 5 ? '' : ' cgk-tint')),
        { left: px(o.l), top: px(o.t), width: z, height: z, animationDuration: Math.round(o.dur) + 'ms', animationDelay: Math.round(delay + rnd(0, o.dur)) + 'ms' },
        { '--x': px(o.x), '--y': px(o.y), '--r': Math.round(rnd(-360, 360)) + 'deg' });
    }
  }
  function cracks(delay) {
    var ns = 'http://www.w3.org/2000/svg', g = document.createElementNS(ns, 'svg');
    g.id = 'cgk-crack'; g.setAttribute('viewBox', '-300 -200 600 400');
    for (var i = 0; i < 13; i++) {
      var a = i / 13 * Math.PI * 2 + rnd(-.18, .18), len = rnd(150, 330), pts = ['0,0'];
      for (var k = 1; k <= 6; k++) { var q = a + rnd(-.2, .2); pts.push(Math.round(Math.cos(q) * len * k / 6 * 1.3) + ',' + Math.round(Math.sin(q) * len * k / 6 * .62)); }
      var p = document.createElementNS(ns, 'polyline');
      p.setAttribute('points', pts.join(' ')); p.setAttribute('pathLength', '1');
      if (i % 3 === 0) p.setAttribute('class', 'c');
      p.style.animationDelay = Math.round(delay + rnd(0, 60)) + 'ms';
      g.appendChild(p);
    }
    document.getElementById('cgk-fxf').appendChild(g);
  }
  function effects(tier) {
    var i;
    if (tier === 3) {                                /* FIRST BLOOD: ice slab, cut in half */
      bit('cgk-fxf', 'cgk-half a', {}); bit('cgk-fxf', 'cgk-half b', {});
      cracks(200); bit('cgk-fxf', 'cgk-cut', {}); shards(40, 420, 560);
      snow(24, 1100, function () { return { l: rnd(620, 1480), t: rnd(770, 880), x: rnd(-50, 50), y: rnd(130, 200), z: rnd(5, 11), dur: rnd(2200, 3400) }; });
    } else if (tier === 0.5) {                       /* RISING: everything goes up */
      [[890, 220, 0], [1010, 260, 500], [1130, 240, 1100], [1240, 250, 300]].forEach(function (p) { bit('cgk-fxb', 'cgk-aurora', { left: px(p[0]), width: px(p[1]), animationDelay: 250 + p[2] * .3 + 'ms', animationDuration: 1900 + p[2] + 'ms' }); });
      bit('cgk-fxb', 'cgk-sun', {});
      [120, 250, 380].forEach(function (ms) { bit('cgk-fxf', 'cgk-up', { animationDelay: ms + 'ms' }); });
      for (i = 0; i < 40; i++) bit('cgk-fxf', 'cgk-drift ' + (i % 3 ? 'cgk-dot' : 'cgk-flake'), { left: px(rnd(640, 1470)), top: px(rnd(980, 1064)), width: px(i % 3 ? 9 : 24), height: px(i % 3 ? 9 : 24), animationDuration: Math.round(rnd(700, 1000)) + 'ms', animationDelay: Math.round(rnd(0, 420)) + 'ms', animationIterationCount: 1 }, { '--x': px(rnd(-70, 70)), '--y': px(rnd(-320, -150)), '--r': '90deg' });
      snow(30, 700, function (k) { var f = k % 3 === 0; return { l: rnd(f ? 880 : 620, 1480), t: f ? rnd(820, 850) : rnd(960, 1060), x: rnd(-40, 40), y: f ? rnd(-130, -70) : rnd(-280, -170), z: f ? rnd(18, 30) : rnd(4, 9), flake: f, dur: rnd(1800, 3000) }; });
    } else if (tier === 1) {                         /* RAGING: thrown blade, then a sideways blizzard */
      [[896, 90], [946, 170], [1004, 250]].forEach(function (s) { bit('cgk-fxf', 'cgk-slash', { top: px(s[0]), animationDelay: s[1] + 'ms' }); });
      for (i = 0; i < 46; i++) {
        var len = rnd(40, 150), dur = rnd(420, 820);
        bit('cgk-fxf', 'cgk-streak' + (i % 5 ? '' : ' cgk-tint'), { left: px(rnd(600, 1000)), top: px(i < 26 ? rnd(770, 862) : rnd(862, 1064)), width: px(len), animationDuration: Math.round(dur) + 'ms', animationDelay: Math.round(300 + rnd(0, dur)) + 'ms' }, { '--x': px(rnd(340, 480)), '--y': px(rnd(10, 46)), '--r': '5deg', '--o': i < 26 ? '.95' : '.55' });
      }
      snow(16, 400, function () { return { l: rnd(600, 900), t: rnd(760, 822), x: rnd(420, 600), y: rnd(0, 18), z: rnd(16, 28), flake: true, dur: rnd(700, 1200) }; });
    } else {                                         /* SUPREME: gather, burst, crystals, crown */
      for (i = 0; i < 34; i++) { var a = Math.random() * Math.PI * 2, d = rnd(210, 400); bit('cgk-fxf', 'cgk-pull ' + (i % 2 ? 'cgk-flake' : 'cgk-dot' + (i % 4 ? '' : ' cgk-tint')), { left: '1176px', top: '788px', width: i % 2 ? '26px' : '10px', height: i % 2 ? '26px' : '10px', animationDelay: Math.round(rnd(0, 160)) + 'ms' }, { '--x': px(Math.cos(a) * d), '--y': px(Math.sin(a) * d * .55), '--r': '400deg' }); }
      bit('cgk-fxb', 'cgk-rays', { animationDelay: '300ms' });
      bit('cgk-fxf', 'cgk-ring', { top: '680px', animationDelay: '870ms' });
      shards(44, 460, 870);
      for (i = 0; i < 25; i++) { var mid = Math.abs(i - 12) / 12, h = (i % 2 ? rnd(24, 44) : rnd(48, 74)) + (1 - mid) * 36; bit('cgk-fxb', 'cgk-spike', { left: px(884 + i * 24.5), width: px(rnd(24, 40)), height: px(h), animationDelay: Math.round(1000 + mid * 260 + rnd(0, 60)) + 'ms' }, { '--r': Math.round((i - 12) * 1.6 + rnd(-5, 5)) + 'deg' }); }
      snow(34, 1200, function (k) { var f = k % 2 === 0; return { l: rnd(f ? 880 : 620, 1480), t: f ? rnd(690, 750) : rnd(750, 850), x: rnd(-60, 60), y: f ? rnd(60, 90) : rnd(150, 230), z: f ? rnd(18, 30) : rnd(5, 9), flake: f, dur: rnd(2000, 3200) }; });
      for (i = 0; i < 7; i++) bit('cgk-fxf', 'cgk-glint', { left: px(rnd(890, 1450)), top: px(rnd(832, 858)), width: '44px', height: '44px', animationDelay: Math.round(1500 + i * 330) + 'ms' });
    }
  }
  function countUp(n, my) {
    var t0 = Date.now();
    (function tick() {
      if (my !== turn) return;
      var k = Math.min(1, (Date.now() - t0) / 500);
      count.textContent = String(Math.max(1, Math.round(n * k)));
      if (k < 1) setTimeout(tick, 30);
    })();
  }

  /* item: { tier, name, team, kills, solo }. hold = stay on screen (Edit tab). done() runs once, after it left the screen. */
  function play(item, hold, done) {
    stop();
    var my = turn, tier = TITLE[item.tier] ? item.tier : 1, kills = item.kills != null ? item.kills : (tier === 2 ? 10 : tier === 0.5 ? 3 : 5), v = '?v=20261228';
    var folder = item.solo ? 'SOLO' : item.team;
    Promise.all([
      firstOf(['/photos/FRONT/' + part(folder) + '/' + part(item.name) + '.png' + v, '/photos/placeholder.png']),
      item.solo ? '' : firstOf(['/logos/' + part(item.team) + '.png']),
      document.fonts ? Promise.race([document.fonts.load("900 80px 'Refrigerator Deluxe'").catch(function () {}), new Promise(function (r) { setTimeout(r, 1500); })]) : 0,
    ]).then(function (r) {
      if (my !== turn) return;                       /* cancelled while loading */
      photo.src = r[0]; photo.style.visibility = r[0] ? '' : 'hidden';
      if (r[1]) logo.src = r[1];
      put('cgk-title', TITLE[tier]); put('cgk-name', item.name); put('cgk-team', item.solo ? '' : item.team);
      count.textContent = tier === 3 ? '1ST' : String(kills);
      unit.textContent = tier === 3 ? 'KILL' : 'KILLS';
      root.className = 'cgk-on cgk-t' + (tier === 0.5 ? 0 : tier) + (item.solo ? ' cgk-solo' : '') + (r[1] ? '' : ' cgk-nologo');
      root.style.setProperty('--d', LEAD[tier] + 'ms');
      void root.offsetWidth;                         /* real layout before measuring */
      fit('cgk-title', 84, 40); fit('cgk-name', 50, 20); fit('cgk-team', 28, 14); fit('cgk-kills', 92, 40);
      effects(tier);
      root.classList.add('cgk-in');
      if (hold) return;
      if (tier !== 3) later(function () { countUp(kills, my); }, LEAD[tier] + 660);
      later(function () { root.classList.add('cgk-out'); }, LEAD[tier] + IN_MS + HOLD[tier]);
      later(function () { stop(); if (done) done(); }, LEAD[tier] + IN_MS + HOLD[tier] + OUT_MS);
    }).catch(function (e) { console.error('[killevents cg]', e); if (my === turn) { stop(); if (done) done(); } });
  }
  window.cgKill = { play: play, stop: stop, MAX_MS: LEAD[2] + IN_MS + HOLD[2] + OUT_MS + 5000, SAMPLE: { name: 'YKBM RINKA JA', team: 'YOKOBOMU SHOGUN JA', country: 'PH' } };
})();
