/* ── overlay-pov1v1.js — MP 1v1 player card (Community Gladiators): IGN of the player being watched above his side on
   the left, the map (picture, name, mode) on the right; the photos are on the score plate (overlay-scoreboard.js). Everything it shows comes from /overlay/pov1v1/state (routes/pov1v1.js has the links);
   CSS: "MP 1v1: player card" in ingame.css. ── */
(function () {
  /* Turned off for now (28 Dec 2026): the card never shows, whatever Companion or the dashboard presses. The comment L3 uses this
     corner instead (#cs-tag in LowerThirds.html). To bring it back: false here and POV_CARD_OFF in dashboard.html, and move #cs-tag up again. */
  var CARD_OFF = true;
  var card = document.createElement('div');
  card.id = 'cg-pov';
  card.innerHTML = '<div id="cg-pov-name"><span></span></div><div id="cg-pov-side"><span></span></div><div id="cg-pov-pic"></div>' +
    '<div id="cg-pov-shade"></div><div id="cg-pov-map"><span></span></div><div id="cg-pov-mode"><span></span></div>';
  document.getElementById('scene').appendChild(card);
  var pic = card.querySelector('#cg-pov-pic');
  var last = '', turn = 0, seen = '', shownNow = {};

  function fit(id, text, max, min, room) {
    var box = document.getElementById(id), sp = box.querySelector('span'), z = max;
    sp.textContent = text; sp.style.fontSize = z + 'px';
    while (sp.offsetWidth > box.clientWidth - room && z > min) sp.style.fontSize = (--z) + 'px';
  }
  /* map name -> its picture (assets/Maps); a map without one shows plain navy */
  function mapPic(name) {
    var slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (slug === 'nuketown') slug = 'nuketown_russia';
    return slug ? '/projects/community-gladiators/assets/Maps/' + slug + '.png' : '';
  }
  function load(src) {
    return new Promise(function (ok) {
      var i = new Image();
      i.onload = function () { ok(src); };
      i.onerror = function () { ok(''); };
      if (!src) return ok('');
      i.src = src;
      setTimeout(function () { ok(src); }, 1500);
    });
  }
  /* only the parts that really change fade: a player switch leaves the map picture and its text standing still */
  function out(s) {
    ['name', 'label', 'map', 'mode'].forEach(function (k) {
      if (!s || s[k] !== shownNow[k]) card.classList.toggle('out-' + k, !!s);
    });
  }
  function paint(s, src, sig) {
    last = sig; shownNow = s;                                         /* only what is really on the card counts as done */
    var bg = src ? 'url("' + src + '")' : '';
    if (pic.dataset.bg !== bg) { pic.dataset.bg = bg; pic.style.backgroundImage = bg; }
    /* same colours as the game: left player = blue, right player = yellow, attacking or defending.
       Modes without attacker / defender: blue side = blue, the other side = yellow */
    card.setAttribute('data-color', s.side === 'red' || (s.side !== 'blue' && s.player === 2) ? 'yellow' : 'blue');
    fit('cg-pov-name', s.name.toUpperCase(), 38, 14, 22);
    fit('cg-pov-side', s.label, 42, 16, 30);
    fit('cg-pov-mode', s.mode.toUpperCase(), 25, 11, 24);
    fit('cg-pov-map', s.map.toUpperCase(), 42, 14, 24);
  }
  function apply(s) {
    if (s && s.label === 'RED SIDE') s.label = 'YELLOW SIDE';   /* the game has no red side */
    var show = !!(!CARD_OFF && s && s.enabled && s.shown && s.name), my = ++turn;
    if (!show) { card.classList.remove('pov-on'); out(null); last = ''; return; }
    var sig = JSON.stringify([s.name, s.player, s.side, s.mode, s.map]);
    if (sig === last && card.classList.contains('pov-on')) { out(null); return; }
    var font = document.fonts ? document.fonts.load("900 40px 'Refrigerator Deluxe'").catch(function () {}) : null;
    Promise.all([load(mapPic(s.map)), font]).then(function (r) {
      if (my !== turn) return;                          /* a newer press already took over */
      if (!card.classList.contains('pov-on')) { paint(s, r[0], sig); void card.offsetWidth; card.classList.add('pov-on'); return; }
      out(s);                   /* on air: quick fade out, change, fade in */
      setTimeout(function () {
        if (my !== turn) return;                         /* the newer press fades it back in */
        paint(s, r[0], sig);
        out(null);
      }, 200);
    });
  }
  function refresh() {
    fetch('/overlay/pov1v1/state', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(apply).catch(function () {});
  }
  createOverlaySSE().addEventListener('ingame_event', function (e) {
    try { var d = JSON.parse(e.data); if (d.action === 'pov1v1') apply(d); } catch (err) {}
  });
  refresh();
  /* new match, next game or another mode on the Match Board: ask the server again */
  setInterval(function () {
    var m = window._sbMs; if (!m) return;
    var k = JSON.stringify([m.mode, m.game, m.games, m.home && m.home.name, m.away && m.away.name]);
    if (k !== seen) { if (seen) refresh(); seen = k; }
  }, 1000);
})();
