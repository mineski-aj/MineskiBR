/* ── overlay-pov1v1.js — MP 1v1 player card (Community Gladiators): photo of the player being watched on the left, his
   IGN and side on the right. Everything it shows comes from /overlay/pov1v1/state (routes/pov1v1.js has the links);
   CSS: "MP 1v1: player card" in ingame.css. ── */
(function () {
  var card = document.createElement('div');
  card.id = 'cg-pov';
  card.innerHTML = '<div id="cg-pov-bg"></div><div id="cg-pov-photo"><img alt=""></div>' +
    '<div id="cg-pov-info"><div id="cg-pov-name"><span></span></div><div id="cg-pov-mode"><span></span></div><div id="cg-pov-map"><span></span></div>' +
    '<div id="cg-pov-side"><span></span></div></div>';
  document.getElementById('scene').appendChild(card);
  var img = card.querySelector('img'), PLACEHOLDER = '/photos/placeholder.png';
  var last = '', turn = 0, seen = '';

  function fit(id, text, max, min, room) {
    var box = document.getElementById(id), sp = box.querySelector('span'), z = max;
    sp.textContent = text; sp.style.fontSize = z + 'px';
    while (sp.offsetWidth > box.clientWidth - room && z > min) sp.style.fontSize = (--z) + 'px';
  }
  function load(src) {
    return new Promise(function (ok) {
      var i = new Image();
      i.onload = function () { ok(src); };
      i.onerror = function () { ok(PLACEHOLDER); };
      i.src = src || PLACEHOLDER;
      setTimeout(function () { ok(src || PLACEHOLDER); }, 1500);
    });
  }
  function paint(s, src, sig) {
    last = sig;                                         /* only what is really on the card counts as done */
    img.src = src;
    /* attacker / defender: the player keeps his own colour (1 = blue, 2 = red), also after Swap sides */
    card.setAttribute('data-color', /^(blue|red)$/.test(s.side) ? s.side : s.player === 2 ? 'red' : 'blue');
    fit('cg-pov-name', s.name.toUpperCase(), 50, 18, 20);
    fit('cg-pov-side', s.label, 44, 18, 16);
    fit('cg-pov-mode', s.mode.toUpperCase(), 22, 11, 12);
    fit('cg-pov-map', s.map.toUpperCase(), 22, 11, 12);
  }
  function apply(s) {
    var show = !!(s && s.enabled && s.shown && s.name), my = ++turn;
    if (!show) { card.classList.remove('pov-on', 'pov-swap'); last = ''; return; }
    var sig = JSON.stringify([s.name, s.player, s.side, s.mode, s.map, s.photo]);
    if (sig === last && card.classList.contains('pov-on')) { card.classList.remove('pov-swap'); return; }
    var font = document.fonts ? document.fonts.load("900 40px 'Refrigerator Deluxe'").catch(function () {}) : null;
    Promise.all([load(s.photo), font]).then(function (r) {
      if (my !== turn) return;                          /* a newer press already took over */
      if (!card.classList.contains('pov-on')) { paint(s, r[0], sig); void card.offsetWidth; card.classList.add('pov-on'); return; }
      card.classList.add('pov-swap');                   /* on air: quick fade out, change, fade in */
      setTimeout(function () {
        if (my !== turn) return;                         /* the newer press fades it back in */
        paint(s, r[0], sig);
        card.classList.remove('pov-swap');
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
