// html/js/overlay-sse-shim.js — drop-in replacement for
// `new EventSource('/overlay/events')`, used across every overlay page.
// Instead of opening its own persistent connection, it talks to the one
// SharedWorker (overlay-shared-worker.js) that holds a single real
// EventSource shared across every tab/browser-source of this origin — see
// that file for why. Exposes the same subset of the EventSource API every
// page already uses (addEventListener, .onopen, .onerror, .close()), so
// existing `sse.addEventListener('foo', fn)` call sites don't need to
// change — only the one line that used to say `new EventSource(...)`.
// Bump on every change to overlay-shared-worker.js (new KNOWN_EVENTS entry,
// logic change, etc.) — see the comment at its `new SharedWorker(...)` call
// below for why this exists. Current bump: added 'team_h2h' (Team H2H scene); before that added 'player_h2h' (Player H2H scene); before that added 'map_placement_avg' (Map Placement AVG scene); before that added 'average_placement' (Average Placement scene); before that added 'zowned_rate' (Zowned Rate scene); before that added 'team_lineup' (Team Lineup scene); before that added 'lowerthird' (Lower Thirds); before that added 'playoffs_elim_leaders' + 'playoffs_team_elims' (Playoffs Elim Leaders / Team Elims scenes); before that added 'total_team_elims' + 'group_team_elims' (Total/Group Team Elims scenes); before that 'qual_elim_leaders' (Qualifier Elim Leaders scene); before that 'team_point_percent' (Team Point Percent scene); before that 'team_map_elims' (Team Map Elims scene); before that 'group_elim_leaders' (Group Elim Leaders scene); before that 'elim_leaders' (Total Elim Leaders
// scene); before that 'elims_map' (Eliminations/Map scene), before that 'qualified_teams_1' / 'qualified_teams_2'.
const OVERLAY_WORKER_VERSION = 75; /* 75: 'tallylive' (Tally (Experimental) scores + tally source); 74: 'show' (MP 1v1 L3 links); 73: 'post_match_1v1'; 72: 'champion'; 71: 'v5_winner_l/r'; 69: added 'map_split'; 68: added 'replay'; 67: added 'caster_headliner'; 66: added 'post_map_scene'; 65: added 'end_slate'; 64: added 'todays_map'; 63: added 'tournament_format' (Tournament Format scene); 62: 'map_rotation_day' */

function createOverlaySSE() {
  if (typeof SharedWorker === 'undefined') {
    // Shouldn't happen in Chromium/CEF (what vMix and every browser this
    // system targets uses), but fall back to a direct connection rather
    // than leaving the page with no live updates at all.
    return new EventSource('/overlay/events');
  }

  const listeners = {}; // eventName -> [fn, fn, ...]
  let onopenFn = null;
  let onerrorFn = null;

  // SharedWorkers are keyed by their exact script URL — a tab that already
  // holds a running worker for that URL reuses it, even if the file on
  // disk changed, even across page reloads (it only actually respawns once
  // every tab/browser-source using the old URL has closed). That silently
  // strands any tab open from before a KNOWN_EVENTS change: it keeps
  // talking to the OLD worker, which never learned the new event name, so
  // the new feature just never fires for that tab — no error, no hint why.
  // OVERLAY_WORKER_VERSION forces a fresh worker on the next reload instead
  // of requiring every open tab/OBS browser-source to be closed at once:
  // bump it whenever overlay-shared-worker.js's KNOWN_EVENTS or logic
  // changes (see that file).
  const worker = new SharedWorker('/html/js/overlay-shared-worker.js?v=' + OVERLAY_WORKER_VERSION);
  worker.port.onmessage = (e) => {
    const msg = e.data;
    if (!msg) return;
    if (msg.type === 'sse-status') {
      if (msg.ok && typeof onopenFn === 'function') onopenFn();
      if (!msg.ok && typeof onerrorFn === 'function') onerrorFn();
    } else if (msg.type === 'sse-event') {
      (listeners[msg.event] || []).forEach((fn) => {
        try { fn({ data: msg.data }); } catch (err) {}
      });
    }
  };
  worker.port.start();

  // The worker has no way to detect a tab closing on its own (MessagePort
  // doesn't expose that) — tell it explicitly so its port list doesn't
  // accumulate dead entries over a long session with many tabs opening
  // and closing.
  window.addEventListener('beforeunload', () => {
    try { worker.port.postMessage({ type: 'disconnect' }); } catch (e) {}
  });

  return {
    addEventListener(name, fn) {
      (listeners[name] = listeners[name] || []).push(fn);
    },
    removeEventListener(name, fn) {
      if (!listeners[name]) return;
      const i = listeners[name].indexOf(fn);
      if (i !== -1) listeners[name].splice(i, 1);
    },
    set onopen(fn) { onopenFn = fn; },
    get onopen() { return onopenFn; },
    set onerror(fn) { onerrorFn = fn; },
    get onerror() { return onerrorFn; },
    // The real connection is owned by the worker, shared with every other
    // tab — one page asking to "close" it would break every other open
    // page, so this just detaches the noisier no-op: nothing to actually
    // tear down per-page (the worker/browser handle the real connection's
    // lifecycle). Existing `if (sseSource) sseSource.close();` call sites
    // stay harmless.
    close() {},
  };
}
