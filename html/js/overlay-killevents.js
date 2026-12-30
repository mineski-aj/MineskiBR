/* ── [FEATURE: killevents] — Ingame Events → Kill Events ──
   Pops a flashy lower third when a player reaches 5 kills (MERCENARY!) or 10
   kills (ULTIMATE MERCENARY!) on the CURRENT map. Kills come from the live
   Tally sheet (/api/map-mvp-players = lib/tallyRoster.js getMapPlayerKills:
   every squad on the live tab with each player's K on the current map),
   polled here twice a second; the sheet itself is read by lib/externalTally.js (POLL_MS).

   Detection rules:
   - The first poll on a page / on a new map only seeds a baseline — a page
     (re)loaded mid-map never replays old milestones. Gladiators: when the Match Board moves on to the next map while the page
     is open, kills already typed for that map do play (the board is often moved late), each one once.
   - Only the HIGHEST tier newly crossed fires (4→10 in one poll = ULTIMATE
     only), and a tier fires once per player per map even if the sheet
     briefly dips and recovers.
   - Popups queue and play one at a time: 0.9s in, 3s hold, 0.5s out.
   - Arm/disarm: the Control tab's Ingame Events → Kill Events toggle
     (featuretoggle SSE / GET /overlay/features). Disabled still tracks
     baselines silently so re-enabling mid-map doesn't flood.
   - V2 (featureToggles.killevents_v2): same detection/queue, but plays the two CODM_GBRC_KILLEVENTS webm banners with
     an HTML name/kills strip + photo timed to the webm (playV2, ingame.css "killevents V2").
   - 'ingame_event' SSE { action:'kill_test', tier, name, team, country } is the
     Control tab's "on air" test; keTest(tier) is the local-only preview.
   - Community Gladiators: EVERY new kill from 3 up pops up again, also for the same player (3, 4, 5, 6 ...), with the level of that
     number. One player has at most one popup waiting: more kills meanwhile only raise its number, so the line never piles up.
     A number that goes down plays nothing; when it stays down (LOW_MS) it counts from there. Drawn by overlay-killevents-cg.js (RISING 3-4 / RAGING 5-9 / SUPREME 10+).
     It also has FIRST BLOOD (tier 3), once per map: the player with the first kill typed on a map that had none. If kills of
     several players arrive together the sheet cannot tell who was first, so nothing plays: use the Control tab's player
     picker ('ingame_event' SSE { action:'first_blood' }). A page loaded while the only kill on the map is that first 1 still
     plays it, once (remembered in localStorage). As soon as the sheet shows the whole map at 0 again
     (tests cleared) every popup is ready again. Waiting popups follow the sheet: kills are kept up to date,
     and one that was corrected below its level is dropped. ── */

(function killEvents() {
  var scene = document.getElementById('scene');
  var isPreviewFrame = /[?&]preview=1(?:&|$)/.test(window.location.search);

  var TIERS = [
    { tier: 2, kills: 10, title: 'ULTIMATE MERCENARY!' },
    { tier: 1, kills: 5,  title: 'MERCENARY!' },
  ];
  var CG_TIERS = TIERS.concat({ tier: 0.5, kills: 3 });   /* Gladiators only: RISING GLADIATOR */
  var IN_MS = 900, HOLD_MS = 3000, OUT_MS = 500;
  var POLL_MS = 500, CLEAR_POLLS = 1, GAP_MS = 400;   /* GAP_MS: clear screen between two Gladiators popups */

  /* ── DOM (every piece independently positionable — see ingame.css) ── */
  var root = document.createElement('div');
  root.id = 'ke-root';
  root.innerHTML =
    '<div id="ke-glow" class="ke-el"></div>' +
    '<div id="ke-bar" class="ke-el"></div>' +
    '<div id="ke-accent" class="ke-el"></div>' +
    '<div id="ke-shine" class="ke-el"></div>' +
    '<img id="ke-photo" class="ke-el" src="" alt="">' +
    '<div id="ke-title" class="ke-el ke-flex"><span></span></div>' +
    '<div id="ke-name" class="ke-el ke-flex"><span></span></div>' +
    '<div id="ke-team" class="ke-el ke-flex"><span></span></div>' +
    '<div id="ke-kills-num" class="ke-el ke-flex"><span></span></div>' +
    '<div id="ke-kills-label" class="ke-el ke-flex"><span>ELIMS</span></div>' +
    '<div id="ke-flash" class="ke-el"></div>' +
    '<div id="ke-sparks"></div>';
  scene.appendChild(root);

  /* ── V2 DOM (webm banners — see ingame.css "killevents V2") ── */
  var root2 = document.createElement('div');
  root2.id = 'ke2-root';
  root2.innerHTML =
    '<div id="ke2-strip" class="ke2-el"></div>' +
    '<video id="ke2-video-1" src="/assets/ingame/CODM_GBRC_KILLEVENTS_Mercenary%20Event.webm" muted playsinline preload="auto"></video>' +
    '<video id="ke2-video-2" src="/assets/ingame/CODM_GBRC_KILLEVENTS_Ultimate%20Mercenary.webm" muted playsinline preload="auto"></video>' +
    '<img id="ke2-photo" class="ke2-el" src="" alt="">' +
    '<div id="ke2-name" class="ke2-el ke2-flex"><span></span></div>' +
    '<div id="ke2-kills" class="ke2-el ke2-flex"><span></span></div>';
  scene.appendChild(root2);
  /* The webm timeline (measured from the alpha channel): wipes in 0→0.6s, holds, wipes out 4.38→4.95s, 5.1s total. */
  var WEBM_OUT_AT = 4380, WEBM_END = 5000;
  function $(id) { return document.getElementById(id); }
  function txt(id) { return $(id).querySelector('span'); }

  function fit(boxId, max, min) {
    var box = $(boxId), sp = txt(boxId), size = max;
    box.style.fontSize = size + 'px';
    while (sp.scrollWidth > box.clientWidth - 4 && size > min) box.style.fontSize = (--size) + 'px';
  }

  /* one part of a /photos/ link: photo folders and files are stored without the characters Windows does not allow (NRX 4:13 -> NRX 413) */
  function photoPart(n) { return encodeURIComponent(String(n == null ? '' : n).replace(/[<>:"|?*]/g, '')); }
  /* Probe the player's photo first. No photo file (or no team) = .ke-nophoto, which slides the
     title/name/team into the space the photo would have taken (see ingame.css) instead of
     showing a placeholder silhouette. cb(hasPhoto) */
  function photoFor(p, cb, imgId) {
    var img = $(imgId || 'ke-photo');
    if (!p.team || !p.name) { img.style.display = 'none'; return cb(false); }
    var url = '/photos/FRONT/' + photoPart(p.team) + '/' + photoPart(p.name) + '.png?v=20261227b'; // bump when photos are re-cut (1-day image cache)
    var probe = new Image(), done = false;
    function end(ok) {
      if (done) return; done = true;
      if (ok) { img.style.display = ''; img.src = url; } else img.style.display = 'none';
      cb(ok);
    }
    probe.onload = function () { end(true); };
    probe.onerror = function () { end(false); };
    setTimeout(function () { end(false); }, 1500);   // a hung request must not block the popup
    probe.src = url;
  }

  function sparks(tier) {
    var wrap = $('ke-sparks'); wrap.innerHTML = '';
    var n = tier === 2 ? 28 : 16;
    for (var i = 0; i < n; i++) {
      var s = document.createElement('div');
      s.className = 'ke-spark';
      var a = Math.random() * Math.PI * 2, d = 120 + Math.random() * (tier === 2 ? 420 : 300);
      s.style.setProperty('--dx', Math.round(Math.cos(a) * d * 1.6) + 'px');
      s.style.setProperty('--dy', Math.round(Math.sin(a) * d * .7) + 'px');
      s.style.animationDelay = Math.round(Math.random() * 120) + 'ms';
      wrap.appendChild(s);
    }
  }

  /* ── playback queue ── */
  var queue = [], playing = false, timers = [], watchdog = null, gap = null;
  function later(fn, ms) { var t = setTimeout(fn, ms); timers.push(t); return t; }
  function clearTimers() { timers.forEach(clearTimeout); timers = []; }

  function play(item, hold) {
    playing = true;
    clearTimeout(gap);
    var def = TIERS.filter(function (t) { return t.tier === item.tier; })[0] || TIERS[1];
    clearTimeout(watchdog);
    if (isCg()) {                             /* Community Gladiators: its own popup, no V1/V2 */
      watchdog = setTimeout(function () { if (playing && !hold) { console.warn('[killevents cg] watchdog reset'); finish(); } }, window.cgKill.MAX_MS);
      window.cgKill.play(item, hold, finish);
      return;
    }
    if (item.v2 != null ? item.v2 : v2) { playV2(item, def, hold); return; }
    /* Safety net: whatever goes wrong mid-popup, never stay "playing" forever (that would
       silently swallow every later milestone). */
    if (!hold) watchdog = setTimeout(function () { if (playing) { console.warn('[killevents] watchdog reset'); finish(); } }, IN_MS + HOLD_MS + OUT_MS + 4000);
    photoFor(item, function (hasPhoto) {
      if (!playing) return;                   // cancelled (keTest/finish) while probing
      try {
      root.className = 'ke-on ke-t' + def.tier + (hasPhoto ? '' : ' ke-nophoto');
      txt('ke-title').textContent = def.title;
      txt('ke-name').textContent = item.name || '';
      txt('ke-team').textContent = (item.country ? item.country + ' - ' : '') + (item.team || '');
      txt('ke-kills-num').textContent = String(item.kills != null ? item.kills : def.kills);
      void root.offsetWidth;                  // real layout before measuring
      fit('ke-title', 78, 36); fit('ke-name', 36, 18); fit('ke-team', 26, 14);
      root.classList.add('ke-in');
      later(function () { sparks(def.tier); }, 450);
      if (hold) return;                       // Edit-tab demo: stay on screen
      later(function () { root.classList.add('ke-out'); }, IN_MS + HOLD_MS);
      later(finish, IN_MS + HOLD_MS + OUT_MS);
      } catch (e) { console.error('[killevents] play failed', e); finish(); }
    });
  }
  /* ── V2: webm banner + strip/photo/name/kills timed to the webm ── */
  function stopVideos() {
    [1, 2].forEach(function (n) { var v = $('ke2-video-' + n); try { v.pause(); v.currentTime = 0; } catch (e) {} });
  }
  function playV2(item, def, hold) {
    watchdog = setTimeout(function () { if (playing) { console.warn('[killevents v2] watchdog reset'); finish(); } }, WEBM_END + 4000);
    photoFor(item, function (hasPhoto) {
      if (!playing) return;                   // cancelled while probing
      try {
        var vid = $('ke2-video-' + def.tier);
        root.className = '';
        root2.className = 'ke2-on ke2-t' + def.tier + (hasPhoto ? '' : ' ke2-nophoto');
        txt('ke2-name').textContent = item.name || '';
        txt('ke2-kills').textContent = (item.kills != null ? item.kills : def.kills) + ' KILLS';
        void root2.offsetWidth;                 // real layout before measuring
        fit('ke2-name', 36, 16); fit('ke2-kills', 43, 20);
        var started = false;
        function start() {                      // HTML timeline starts exactly when the webm's first frame does
          if (started || !playing) return; started = true;
          root2.classList.add('ke2-in');
          if (hold) return;                     // Edit-tab demo: stay on screen
          later(function () { root2.classList.add('ke2-out'); }, WEBM_OUT_AT);
          later(finish, WEBM_END);
        }
        try { vid.currentTime = hold ? 2.5 : 0; } catch (e) {}
        if (hold) { start(); try { vid.pause(); } catch (e) {} return; }
        var pr = vid.play();
        if (pr && pr.then) pr.then(start, start); else start();
        later(start, 900);                      // never wait forever on a stalled decode
      } catch (e) { console.error('[killevents v2] play failed', e); finish(); }
    }, 'ke2-photo');
  }
  function finish() {
    clearTimers();
    clearTimeout(watchdog);
    root.className = '';
    root2.className = '';
    if (window.cgKill) window.cgKill.stop();
    stopVideos();
    $('ke-sparks').innerHTML = '';
    clearTimeout(gap);
    if (isCg()) { gap = setTimeout(function () { playing = false; if (queue.length) play(queue.shift()); }, GAP_MS); return; }
    playing = false;
    if (queue.length) play(queue.shift());
  }
  function cgLevel(k) { return CG_TIERS.filter(function (tr) { return k >= tr.kills; })[0]; }
  function isCg() { return !!window.cgKill && document.body.classList.contains('proj-cg'); }
  function enqueue(item) {
    /* the same player is still waiting: his popup keeps its place and gets the new number */
    if (isCg() && item.tier !== 3 && !item.test) {
      var w = queue.filter(function (q) { return q.name === item.name && q.team === item.team && q.tier !== 3 && !q.test; })[0];
      if (w) { w.kills = item.kills; w.tier = item.tier; return; }
    }
    if (playing) queue.push(item); else play(item);
  }

  /* ── arm / disarm ── */
  var enabled = true, v2 = false;   /* v2: Control tab → Kill Events → V2 toggle (featureToggles.killevents_v2, default off) */
  fetch('/overlay/features', { cache: 'no-store' }).then(function (r) { return r.json(); })
    .then(function (d) { enabled = !(d && d.killevents === false); v2 = !!(d && d.killevents_v2 === true); }).catch(function () {});

  /* ── milestone detection ── */
  var baseSheet = null, baseNo = 0, shownOn = {}, shown = {}, low = {}, LOW_MS = 3000;   /* shownOn: what was shown on each map, so moving back and forth never plays it again */
  var baseMap = null, last = {}, fired = {}, fbDone = true, zeroPolls = 0, hadKills = false, memFb = '';   /* hadKills: only a map that had kills can be "cleared" */
  /* the map whose first blood this browser already showed: survives a page reload */
  function fbSeen(v) {
    if (v != null) { memFb = v; try { localStorage.setItem('ke_first_blood', v); } catch (e) {} }
    try { return localStorage.getItem('ke_first_blood') || memFb; } catch (e) { return memFb; }
  }
  var pollSeq = 0, pollBusy = 0;   /* one request at a time, so a late answer can never overwrite a newer one; a hung one is given up after 3s */
  function poll() {
    if (pollBusy && Date.now() - pollBusy < 3000) return;
    var seq = ++pollSeq; pollBusy = Date.now();
    fetch('/api/map-mvp-players', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      if (seq !== pollSeq) return;
      pollBusy = 0;
      if (!d || !d.teams || !d.teams.length) return;
      var mapKey = (d.sheet || '') + '|' + (d.map || '');
      var seeding = baseMap !== mapKey;
      var onward = seeding && isCg() && baseSheet === d.sheet && baseNo > 0 && Number(d.map) === baseNo + 1, back = !!shownOn[mapKey];
      if (seeding) { baseMap = mapKey; baseSheet = d.sheet; baseNo = Number(d.map) || 0; last = {}; low = {}; fired = {}; shown = shownOn[mapKey] = (onward && shownOn[mapKey]) || {}; if (isCg()) queue = []; }
      {   /* first blood: followed from the first poll (the project may not be known yet), only plays in Gladiators */
        var scorers = [];
        d.teams.forEach(function (t) { t.players.forEach(function (p) { if (p.kills > 0) scorers.push({ t: t, p: p }); }); });
        zeroPolls = scorers.length ? 0 : zeroPolls + 1;
        if (scorers.length || seeding) hadKills = scorers.length > 0;
        /* page (re)loaded while the very first kill is the only one on the map: still play it (next poll), unless it was shown already */
        if (onward && !d.mp && !back && fbSeen() !== mapKey) fbDone = false;   /* looked at on the next poll */
        else if (seeding) fbDone = !!d.mp || (scorers.length > 0 && !(scorers.length === 1 && scorers[0].p.kills === 1 && fbSeen() !== mapKey));
        else if (zeroPolls >= CLEAR_POLLS && hadKills && !d.mp && isCg()) { hadKills = false; last = {}; fired = {}; low = {}; shown = shownOn[mapKey] = {}; fbDone = false; fbSeen(''); }   /* map cleared in the sheet (tests): start over */
        else if (!fbDone && scorers.length) {
          fbDone = true;
          if (scorers.length > 1) console.warn('[killevents] first blood unclear:', scorers.length, 'players got kills at once');
          else if (enabled && isCg()) { fbSeen(mapKey); enqueue({ tier: 3, name: scorers[0].p.name, team: scorers[0].t.name, country: scorers[0].t.region, kills: 1, solo: /solo/i.test(d.sheet || '') }); }
        }
      }
      var cg = isCg() && !d.mp;
      d.teams.forEach(function (t) {
        t.players.forEach(function (p) {
          var key = t.name + '||' + p.name, prev = last[key], k = p.kills || 0;
          last[key] = k;
          if ((seeding && !onward) || (prev == null && !onward)) {
            // baseline: whatever tier they're already past counts as "seen"
            shown[key] = Math.max(shown[key] || 0, k);
            TIERS.forEach(function (tr) { if (k >= tr.kills) fired[key] = Math.max(fired[key] || 0, tr.tier); });
            return;
          }
          if (cg) {   /* shown = the highest number that already had its popup */
            queue = queue.filter(function (q) {
              if (q.tier === 3 || q.test || q.name !== p.name || q.team !== t.name || k >= q.kills) return true;
              shown[key] = k;   /* corrected in the sheet before it was shown */
              if (!cgLevel(k)) return false;
              q.kills = k; q.tier = cgLevel(k).tier; return true;
            });
            if (k > 0 && k < (shown[key] || 0)) {
              if (!low[key] || low[key].k !== k) low[key] = { k: k, at: Date.now() };
              else if (Date.now() - low[key].at >= LOW_MS) { shown[key] = k; delete low[key]; }
            } else delete low[key];
            var level = cgLevel(k);
            if (!level || k <= (shown[key] || 0)) return;
            shown[key] = k;
            if (!enabled) return;
            console.log('[killevents] kill', k, t.name, p.name);
            enqueue({ tier: level.tier, name: p.name, team: t.name, country: t.region, kills: k, solo: /solo/i.test(d.sheet || '') });
            return;
          }
          var hit = TIERS.filter(function (tr) { return k >= tr.kills && tr.tier > (fired[key] || 0); })[0];
          if (!hit) return;
          fired[key] = hit.tier;
          if (!enabled) return;
          console.log('[killevents] milestone', hit.tier, t.name, p.name, k);
          enqueue({ tier: hit.tier, name: p.name, team: t.name, country: t.region, kills: k, solo: /solo/i.test(d.sheet || '') });
        });
      });
    }).catch(function (e) { if (seq === pollSeq) pollBusy = 0; console.warn('[killevents] poll failed', e); });
  }
  if (!isPreviewFrame) { setInterval(poll, POLL_MS); poll(); }

  /* ── SSE (live pages only — a preview frame stays isolated from real broadcast) ── */
  if (!isPreviewFrame) {
    var sse = createOverlaySSE();
    sse.addEventListener('featuretoggle', function (e) {
      try { var d = JSON.parse(e.data); if (d.feature === 'killevents') enabled = !!d.enabled; else if (d.feature === 'killevents_v2') v2 = !!d.enabled; } catch (err) {}
    });
    sse.addEventListener('ingame_event', function (e) {
      try {
        var d = JSON.parse(e.data);
        if (d.action === 'first_blood' && isCg()) { fbDone = true; hadKills = false; if (baseMap) fbSeen(baseMap); enqueue({ tier: 3, name: d.name, team: d.team, country: d.country, kills: 1, solo: !!d.solo }); }
        if (d.action === 'kill_test') enqueue(Object.assign({ tier: d.tier === 2 || (d.tier === 0.5 && isCg()) ? d.tier : 1, name: d.name, team: d.team, country: d.country, kills: d.kills, test: true, solo: !!d.name && d.name === d.team }, d.name === 'Player One' ? sample() : {}));
      } catch (err) {}
    });
  }

  /* ── local test hooks (Control-tab Preview buttons / Edit tab) ── */
  var SAMPLE = { name: 'IVY VoìdGIZY', team: 'POISON IVY GIZY', country: 'PH' };
  function sample() { return isCg() ? window.cgKill.SAMPLE : SAMPLE; }
  /* forceV2: the preview iframe skips SSE, so the dashboard passes its own V2 toggle state in (true/false); omitted = this page's own. */
  window.keTest = function (tier, player, forceV2) {
    var t = tier === 2 || ((tier === 3 || tier === 0.5) && isCg()) ? tier : 1;
    clearTimers(); queue = []; root.className = ''; root2.className = ''; stopVideos(); playing = false;
    play(Object.assign({ tier: t, kills: t === 3 ? 1 : t === 2 ? 10 : t === 0.5 ? 3 : 5, v2: forceV2 == null ? null : !!forceV2 }, sample(), player || {}));
  };
  /* Edit tab: frozen on screen (no out) so the pieces can be dragged around. */
  window.keShowDemo = function () {
    clearTimers(); queue = []; root.className = ''; root2.className = ''; stopVideos(); playing = false;
    play(Object.assign({ tier: 1, kills: 5, v2: false }, sample()), true);
  };
  /* Edit tab (V2): frozen on the webm's hold frame. Tier 2 = Ultimate, tier 1 = Mercenary. */
  window.keShowDemoV2 = function (tier) {
    clearTimers(); queue = []; root.className = ''; root2.className = ''; stopVideos(); playing = false;
    play(Object.assign({ tier: tier === 1 ? 1 : 2, kills: tier === 1 ? 5 : 10, v2: true }, SAMPLE), true);
  };
  window.keShowDemoV2Merc = function () { window.keShowDemoV2(1); };

  /* Per-element position/size overrides saved from the dashboard Edit tab. */
  fetch('/api/overlay-styles?file=ingame_events', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (styles) {
    if (!styles || !Object.keys(styles).length) return;
    var css = Object.keys(styles).map(function (sel) {
      return sel + '{' + Object.keys(styles[sel]).filter(function (p) { return p !== 'asset'; }).map(function (p) {
        return (p === 'fontSize' ? 'font-size' : p) + ':' + styles[sel][p] + ' !important';
      }).join(';') + '}';
    }).join('\n');
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  }).catch(function () {});
})();
