# MineskiBR — instruction manual

MLBB (Mobile Legends: Bang Bang) esports broadcast overlay system. Each
overlay is a browser-source HTML page (OBS reads it), driven by live game
data and controlled from a central dashboard. This file is the onboarding
doc for a fresh `/clear`'d conversation — read it before touching anything.

## Running it

```
node server.js        # or: npm start
```
Default port 3000 (autoPort in `.claude/launch.json`). Dashboard is at
`/html/dashboard.html`; individual overlay pages are served under `/html/`.

**`routes/*.js` and `lib/*.js` are NOT hot-reloaded — a server restart is
required before those changes take effect.** `html/*.html` changes take
effect on the next page load with no restart needed, which is easy to
conflate since most day-to-day work is HTML/CSS/JS-in-`<script>` edits to
the overlay pages themselves. If you edit a route or a `lib/` file, say so
explicitly and confirm before restarting — this is usually a server the
user started from their own terminal (not one this session spawned), so
don't kill/relaunch it silently. Concretely bit us: editing a shared
`*_api_url.json` file's on-disk *shape* (see "API Mode" below) while the
old route code was still loaded meant the GET endpoints briefly served the
raw new shape (`{live,web,debug}`) instead of the `{url}` contract every
caller expected, until the restart actually happened.

## Map

- `server.js` — Express app entrypoint, mounts everything in `routes/`.
- `routes/*.js` — API endpoints (match state, positions, fights, overlay
  styles, dashboard data, etc).
- `html/Fullscreen.html` — the main scoreboard/scene overlay (this is the file
  that gets extended with new "scenes" — MVP Highlights, MVP Scene, Final
  Team, Waiting Lobby, Team Line-Up, Casters, Hosts, Standings...).
- `html/LowerThirds.html` — lower thirds and other "tag" overlays (small,
  self-contained broadcast graphics that sit on top of the main feed —
  e.g. Map Selection) as opposed to `Fullscreen.html`'s full-screen scenes.
  Same 1920x1080 transparent-canvas broadcast-overlay conventions as
  `Fullscreen.html` (see "Scene architecture" below), but each tag is much
  smaller and simpler than a full scene, and multiple tags can in
  principle be on screen at once since they don't share `Fullscreen.html`'s
  mutually-exclusive `activeFeature` slot. New tags get added here.
- `html/ledoverlay.html` — the Grand Finals **LED wall** page (not a
  1920x1080 broadcast overlay — see "LED overlay" below for its own
  canvas/scale rules). Two scenes: **Ingame LED** (standings cards) and
  **Team Introduction**. Routes in `routes/led.js`, per-stage squad
  arrangement in `lib/ledTable.js`, the 10 intro squads in `lib/ledIntro.js`.
- `html/dashboard.html` — control panel: SHOW/HIDE/PREVIEW buttons per
  feature, plus the **Edit tab** (drag/resize/font-size editor for every
  overlay element, persisted to `overlay_styles.json` via
  `routes/overlayStyles.js`).
- `html/match-dashboard.html`, `html/map-selection-dashboard.html`,
  `html/standings-dashboard.html` — Match Board / Map Selection /
  Standings tabs, each a static always-mounted iframe inside
  `dashboard.html` (see "Dashboard architecture" below for why they
  share a connection budget and must use `html/js/relay-client.js`
  instead of their own `EventSource`, not just for these three but for
  any future tab of the same kind).
- `html/js/overlay-shared-worker.js` + `html/js/overlay-sse-shim.js` —
  the ONE real `/overlay/events` connection for the entire browser,
  shared across every overlay page via `SharedWorker` (see "Dashboard
  architecture" below). Every overlay page's own SSE connection
  (`dashboard.html`, `Fullscreen.html`, `ENTVC.html`, `LowerThirds.html`,
  `Draft.html`, `DraftIndex.html`, `ingame.html`) goes through
  this — use `createOverlaySSE()` for any new page, never
  `new EventSource(...)` directly.
- `heromvp/`, `herohighlights/`, `hero/`, `items/`, `role/`, `logos/`,
  `emblem/`, `photos/`, `hires/` — image asset folders, one per asset type
  (see naming conventions below).
- `*.json` at repo root (`match_state.json`, `positions_live.json`,
  `overlay_styles.json`, `mainroster.json`, etc) — live state files the
  routes read/write; not meant to be hand-edited.
- `/Users/ajsarmiento/.claude/projects/-Users-ajsarmiento/memory/` — my
  cross-project memory. Check `reference_mlbb_api.md` for the live
  main-info API shape, and the `feedback_*` files for standing UI rules
  (animation timing, feature-toggle state, fetch caching) that apply here.

## Dashboard architecture — tabs, iframes, and the connection budget

`html/dashboard.html` is one page with several `.page` divs (Match
Board, Map Selection, Standings, Sponsors, Dynamic, Control,
Edit, Settings), switched by CSS class toggling on click — **not** by
navigating away, so most of them stay mounted (scripts still running)
for the entire life of the dashboard tab:

- **Always-mounted, by design** — Match Board (`match-dashboard.html`),
  Map Selection (`map-selection-dashboard.html`), Standings
  (`standings-dashboard.html`) each sit in a static `<iframe>` in the
  markup and are never torn down when you switch tabs, so their live
  state keeps syncing in the background.
- **Released on navigate-away** — the Control tab's `#preview-iframe`
  and the Edit tab's `#edit-iframe` show "whatever is currently
  selected/being edited", not a fixed thing, so their `src` resets to
  `about:blank` the moment you switch to a different top-level tab
  (the `tabBtns` click handler). Returning to Edit reloads the
  last-picked config automatically; returning to Control needs a fresh
  sidebar click.

**To actually unload an iframe (stop it running, not just hide it),
set `src = 'about:blank'`, never `src = ''`.** An empty string is not
"no document" — the browser resolves it relative to the current page
and the iframe silently loads the *parent page itself*, recursively.
This is a real, easy-to-miss bug: it renders identically (invisible,
since it's normally overlaid or covered anyway) but the parent page's
entire JS keeps running nested inside the iframe, doing whatever that
page does when loaded standalone. Always `about:blank`.

**Why this matters — the browser's per-host connection cap.** Plain
HTTP/1.1 (this server, no HTTP/2) caps a browser at ~6 concurrent
connections to one host. Every persistent `EventSource` an
always-mounted tab holds open permanently occupies one of those 6
slots for as long as the dashboard tab stays open. Add Control/Edit's
own connection on top and it's easy to hit the ceiling — when that
happens, the 7th+ request from that tab (including the tab's own
refresh) just queues forever with no error, which reads as "the whole
dashboard hangs, only fixable by closing and reopening the tab". This
actually happened: adding the Map Selection tab (a 4th always-mounted
SSE connection, plus a redundant 5th it briefly opened by mistake) ate
the safety margin that used to absorb Control+Edit's own connections,
and locked the dashboard up after a few tab switches.

**First fix tried (superseded, keep reading) — one shared connection
per backend channel, held by dashboard.html's own parent page, not by
each of its iframes.** `dashboard.html` opened 3 fixed `EventSource`
connections itself (`/match/events`, `/mapselection/events`,
`/standings/events`) and relayed data down to whichever iframe(s)
needed it via `postMessage` (`html/js/relay-client.js`'s
`connectRelay(...)` on the iframe side; `dashboard.html`'s
`relayCache`/`relayIframeIds`/`relaySend` on the parent side — these
still exist and still work, see below). This capped the
*always-mounted-within-the-dashboard-tab* connection count at a fixed
low number — **but it only helped connections inside one page.** It
did nothing for the case that actually matters most in production:
**vMix (or a normal browser) loading several SEPARATE overlay pages as
independent browser sources/tabs at once** — `Fullscreen.html`,
`ENTVC.html`, `ingame.html`, `LowerThirds.html`, `Draft.html`, etc.
The 6-connections-per-host cap is shared across the **whole browser**,
not per-tab/per-source, so each of those pages still opened its own
`EventSource('/overlay/events')`, and opening even a handful of them
side by side reproduced the exact same hang — this is what actually
happened: dashboard.html open on the control PC plus a single
`Fullscreen.html` tab was enough to exhaust the pool.

**The real fix — a `SharedWorker` holding the ONE real connection for
the entire browser, no matter how many overlay pages are open.** A
`SharedWorker` is a browser feature where one script instance is
automatically shared across every tab/window of the same origin.
`html/js/overlay-shared-worker.js` is that script: it holds the single
real `EventSource('/overlay/events')` and rebroadcasts every named
event to every connected page over `postMessage`.
`html/js/overlay-sse-shim.js` is the client-side half —
`createOverlaySSE()` returns an object exposing the same subset of the
`EventSource` API every page already used (`addEventListener`,
`.onopen`, `.onerror`, `.close()`), backed by the worker instead of a
real connection, so **no page's existing `sse.addEventListener('foo',
fn)` call sites needed to change** — only the one line that used to
say `new EventSource('/overlay/events')` became
`createOverlaySSE()`. Migrated: `dashboard.html`, `Fullscreen.html`,
`ENTVC.html`, `LowerThirds.html`, `Draft.html`, `DraftIndex.html`, and
`html/js/overlay-debug.js` (ingame.html's shared SSE block).
Verified live: opening all 7 of those simultaneously in one browser
produces exactly **one** `GET /overlay/events` request server-side,
regardless of how many are open.

**Not yet migrated — `html/fights.html` and
`html/heart_stopping_moment_v14.html`.** Both use non-standard
connection patterns (an explicit `host`/`baseUrl` variable instead of
same-origin, plus their own manual reconnect-on-error logic) that need
individual verification of same-origin assumptions before swapping in
the shim — deliberately deferred rather than migrated blind.

**dashboard.html's own internal relay (previous section) still
exists and composes with this cleanly** — `dashboardSSE` is now itself
a `createOverlaySSE()` shim instead of a raw `EventSource`, so its
`relayIframeIds`/`relaySend` system for Match Board/Map
Selection/Standings keeps working unchanged, just riding on the shared
worker's one connection instead of a dedicated one. Layer boundary:
the **SharedWorker** solves "how many real connections exist across
the whole browser" (always exactly 1 now); dashboard.html's **own
relay** solves a separate, narrower problem — fanning a single page's
one connection out to its own several always-mounted iframes via
`postMessage`, which the SharedWorker doesn't replace.

**If you add a brand-new overlay page that needs live SSE data, do
NOT give it its own `new EventSource(...)`.** Include
`html/js/overlay-sse-shim.js` and call `createOverlaySSE()` instead —
same for any NEW named event: add it to `KNOWN_EVENTS` in
`html/js/overlay-shared-worker.js` (EventSource requires an explicit
`addEventListener(name, ...)` per named event, so the worker has to
know every name up front; there's no generic "any event" API) or it
will silently never reach any page no matter how many
`addEventListener('yourNewEvent', ...)` calls exist client-side.

**Whenever you add a name to `KNOWN_EVENTS` (or otherwise change
`overlay-shared-worker.js`), you MUST also bump
`OVERLAY_WORKER_VERSION` in `html/js/overlay-sse-shim.js`.**
`SharedWorker`s are reused by exact script URL — a tab/OBS
browser-source that's been open since before your change is still
talking to the OLD worker instance in memory, which never learned
the new event name, no matter how many times that tab is refreshed
or how correct routes/overlay.js and the client listener are.
`OVERLAY_WORKER_VERSION` is a cache-busting query param
(`?v=N`) on the worker's URL specifically so a plain page reload is
enough to pick up a fresh worker — skip the bump and the only fix
left is closing every single tab/browser-source on the whole origin
at once. This exact bug shipped once (Post 4 Key's Control-tab
toggle and Edit-tab preview both looked completely broken — right
server route, right client code, stale worker) and cost a full extra
round trip to diagnose, so treat it as a required step, not an
afterthought, when adding a feature to this server.

**Before calling a new feature done, verify the Control-tab
toggle button AND the SSE round-trip actually work — not just that
the server route returns 200.** `curl`ing `/overlay/<key>/show` only
proves the route exists; it says nothing about whether a connected
Fullscreen.html tab actually reacts, because that hop goes through the
SharedWorker described above. Test it properly: load the page fresh
(a brand-new Playwright/browser context has no stale worker to hide
behind), click the real Control-tab toggle button, and confirm a
*separate* tab/page picks up the change — the Post 4 Key bug above
looked fine under `curl` and only showed up when someone actually
pressed the button in a real, already-open browser tab.

## ENTVC.html — the EN broadcast mirror of Waiting TVC/Lobby

`html/ENTVC.html` is a separate, mostly-duplicate copy of `Fullscreen.html`'s
Waiting Screen TVC, Waiting Lobby, Today's Schedule, Tomorrow's Schedule,
and Standings scenes, used for the English-language broadcast. It shares
`Fullscreen.html`'s scene architecture, `showSceneVideo`/SSE wiring, and
helpers like `msToMatchRows`/`buildTsMatches` almost byte-for-byte.

**Standing rule: any change to Waiting TVC content in `Fullscreen.html` — new
features, CSS/animation fixes, graphics swaps, tunable settings,
anything, including future updates not yet made — must be mirrored
into `ENTVC.html` too. Waiting Lobby is NOT covered by this rule —
despite ENTVC.html also having its own copy of that scene, edits to
Waiting Lobby stay Fullscreen.html-only unless the user separately asks for
ENTVC.html to be updated too (confirmed explicitly after the
Waiting Lobby `redcorner.webm` accent was mirrored in by mistake). The
other deliberate exception is EN Casters positioning: it uses its own
`ws-encasters`-prefixed selectors and its own dashboard Edit config
(`entvc_encasters`), independent of the regular Casters panel,
precisely so it CAN be positioned differently per broadcast — don't
fold it into the mirroring rule either.**

How the mirroring actually happens, two different ways depending on
what changed:
- **Position/size edits** (dashboard Edit tab drag/resize) — automatic,
  no extra work needed. Both files write to and read from the SAME
  `overlay_styles.json` bucket (`styleFile: 'fullscreen'`) for any selector
  that exists identically in both files' DOM — see
  `routes/overlayStyles.js`. A selector that only exists in one file
  (like EN Casters' `ws-encasters-slot-*`) only ever affects that file.
- **Everything else** (new JS features, CSS/animation fixes, new
  tunable settings, structural HTML changes) — must be hand-ported to
  both files, since they're independent `<script>` blocks, not shared
  modules. When asked to change one, check whether the same code exists
  in the other and update both. For a new shared *tunable* value (not a
  position/size), follow the small-dedicated-JSON-file-and-route
  pattern already used for `credits_speed.json` (`/api/credits-speed`)
  — both files fetch the same endpoint fresh each time the scene is
  shown, so tuning it once (from either file's Edit panel) affects
  both.

## Working from pasted design-tool CSS

The user often pastes CSS blocks exported from a design tool (layer
names like `.Layer_10`, `.Rectangle_2_copy`, `.Triangle_1_copy_2`) to
spec out a new overlay element's placement. **Extract only `left`,
`top`, `width`, and `height` (the position/size) from each block —
ignore everything else in it**: `background-color`/`background-image`
values, `z-index`, border-radius, etc. are placeholder/export noise
from the design tool, not real styling intent (the actual background
is almost always a real asset the user names separately, e.g. "this
container's background is `mapselectblue.png`"; the placeholder fill
color in the pasted CSS is not that asset's color). Nesting matters
though: when the user says "inside this container, .Foo goes here",
`.Foo`'s `left`/`top` are relative to that parent container, not the
overall 1920x1080 canvas — build it as a positioned child, not another
absolute-to-canvas sibling.

## Scene architecture (how every overlay page is built)

Each "scene" (MVP Highlights, MVP Scene, Final Team, etc.) is one
full-screen container in `Fullscreen.html`:

```html
<div id="foo-page">
  ...scene's own elements, each absolutely positioned...
</div>
```
```css
#foo-page {
  position: absolute; top: 0; left: 0; width: 1920px; height: 1080px;
  display: none; overflow: hidden;
  background: transparent;   /* #scene-video shows through underneath */
  opacity: 0; transition: opacity 400ms ease;
}
#foo-page.foo-on { display: block; }
#foo-page.foo-visible { opacity: 1; }
```

Show/hide is a two-class dance (matches the 400ms CSS transition):

```js
async function showFooScene() {
  const dataPromise = fooFetchData();
  await transitionTo('foo');                 // hands off to shared bg video
  const data = await dataPromise;
  if (activeFeature !== 'foo') return;        // guard: superseded mid-await
  fooApply(data);
  await preloadMedia(fooPage.querySelectorAll('img, video'), 1500);
  if (activeFeature !== 'foo') return;
  showSceneVideo('foo');
  fooPage.classList.add('foo-on');
  void fooPage.offsetWidth;                   // force reflow before opacity
  fooPage.classList.add('foo-visible');
}
function hideFooScene() {
  activeFeature = null;
  fooPage.classList.remove('foo-visible');
  return new Promise(resolve => setTimeout(() => {
    fooPage.classList.remove('foo-on');
    hideSceneVideo();
    resolve();
  }, 420));
}
```

Never hide on `animationend` — use the `setTimeout` + `activeFeature`
guard pattern above (see memory: `feedback_overlay_animations.md`).

## The #1 rule: every element is independently editable

**Every visual piece — image, video, text — gets its own id/class, its
own absolute CSS position, and is never nested inside a shared
positioning wrapper**, so it can be dragged/resized on its own from the
dashboard Edit tab. Don't group a label with its value, or a background
video with the image in front of it, unless you explicitly want them to
move together.

To make a new element editable from the dashboard, THREE things must all
reference the exact same selector string — miss one and the row is dead
(this exact bug shipped once: `#mv-box`/`#mv-kda-col` etc. were registered
in `MV_ELEMENTS` but didn't exist in the DOM, so those Edit rows did
nothing):

1. **The DOM**, in `Fullscreen.html` — the real `id="..."` or `class="..."`.
2. **`..._DEFAULTS`** object, in `dashboard.html` — starting
   `{ left, top, width, height }` (add `fontSize` for text) keyed by that
   same CSS selector (`'#foo-el'` or `'.foo-el'`).
3. **`..._ELEMENTS`** array, in `dashboard.html` — `{ group, id, name }`
   where `id` is again that same selector, `name` is the human label shown
   in the Edit sidebar, and `group` is a heading string.

`group` is not cosmetic-only: selecting a group and nudging with arrow
keys moves every element sharing that `group` string together. Give an
element its own unique `group` value unless you *want* it tied to its
siblings (e.g. a title + subtitle that should always move as a pair is
fine to group; a background video and the photo drawn on top of it is
not).

Then wire the new config into `EDIT_CONFIGS` in `dashboard.html`:
```js
fullscreen_foo: {
  label: 'Foo Scene · Fullscreen', file: 'Fullscreen.html', styleFile: 'fullscreen',
  defaultsKey: 'sb_edit_defaults_fullscreen_foo',
  elements: FOO_ELEMENTS, defaults: FOO_DEFAULTS,
  showFn: 'showFooScene',
},
```

## Adding a local debug SHOW/HIDE/PREVIEW card (inside `Fullscreen.html` itself)

`Fullscreen.html` has its own on-page debug bar (toggle with the `` ` ``
key) for testing a scene without touching the network — its buttons call
the local JS functions directly, bypassing SSE entirely:

```html
<div class="feature-card">
  <div class="feature-card-label">Foo Scene</div>
  <div class="feature-card-btns">
    <button class="dbg-btn show" onclick="showFooScene()">▶ SHOW</button>
    <button class="dbg-btn hide" onclick="hideFooScene()">■ HIDE</button>
    <button class="dbg-btn preview" id="preview-foo" onclick="toggleLocalPreview('foo', this)">◈ PREVIEW</button>
  </div>
</div>
```
Also add `'foo'` to `toggleLocalPreview`'s and `window.previewTrigger`'s
if-chains in `Fullscreen.html` so the preview button actually maps to
`showFooScene()`. **This card is local-only** — it does nothing for other
open tabs or OBS. For real remote control, see the next section.

Also check `dashboard.html`'s live-state-on-open logic (memory:
`feedback_feature_toggle_state.md`) if a card has an enable/disable
toggle — it must read real server state, never assume "Enabled".

## Live control (SSE) — wiring a feature into the real dashboard

This is the part that actually lets you click SHOW/HIDE in
`dashboard.html`'s **Control tab** and have every open `Fullscreen.html`
tab/OBS-browser-source react at once. It's a 6-layer chain and every
layer must use the exact same feature key (e.g. `'foo'`) or the chain
silently breaks at that link:

**1. Server route + broadcast — `routes/overlay.js`.** One `show` and one
`hide` route. Both flip `state.fullscreenScene.activeFeature` (so a
freshly-loaded tab can restore it) and write an SSE event named after the
feature key to every connected client in `state.overlayClients`:
```js
router.get('/overlay/foo/show', (req, res) => {
  state.fullscreenScene.activeFeature = 'foo';
  state.overlayClients.forEach(c => { try { c.write('event: foo\ndata: {"action":"show"}\n\n'); } catch {} });
  res.set({ "Cache-Control": "no-store" }).json({ ok: true, action: "show" });
});
router.get('/overlay/foo/hide', (req, res) => {
  state.fullscreenScene.activeFeature = null;
  state.overlayClients.forEach(c => { try { c.write('event: foo\ndata: {"action":"hide"}\n\n'); } catch {} });
  res.set({ "Cache-Control": "no-store" }).json({ ok: true, action: "hide" });
});
```
No new SSE endpoint needed — every scene shares the one persistent
connection at `GET /overlay/events` (`state.overlayClients`, heartbeat
every 15s). `GET /overlay/fullscreen-scene` returns `state.fullscreenScene` as-is;
you don't need to touch it unless the new feature needs extra fields
beyond `activeFeature`.

**2. Client SSE listener — `Fullscreen.html`'s `connectSSE()`.** Add a
listener for the same event name:
```js
sseSource.addEventListener('foo', (e) => {
  const msg = JSON.parse(e.data);
  if (msg.action === 'show') {
    document.getElementById('config-bar').classList.remove('debug-open');
    setTimeout(showFooScene, 100);
  } else if (msg.action === 'hide') hideActiveFeature();
});
```

**3. Hide dispatch — `Fullscreen.html`'s `hideActiveFeature()`.** Add one line
so hiding "whatever is currently active" reaches your scene:
```js
if (prev === 'foo') return hideFooScene();
```

**4. Restore-on-load — `Fullscreen.html`'s `restoreScene()`.** Add one line so
a tab that (re)loads mid-broadcast comes up already showing the active
feature instead of blank:
```js
else if (scene.activeFeature === 'foo') showFooScene();
```

**5. Dashboard Control-tab button — `dashboard.html`'s `OVERLAYS` array**,
inside the `id: 'fullscreen'` entry's `features` list. Adding this entry
generates the real SHOW/HIDE buttons on the Control tab, which just
`fetch()` the two routes from step 1:
```js
{ name: 'Foo Scene', show: '/overlay/foo/show', hide: '/overlay/foo/hide' },
```

**6. Dashboard "Showing" indicator — `dashboard.html`'s
`FULLSCREEN_ACTIVE_FEATURE_MAP`.** A *separate* map from step 5 — easy to
forget because step 5 alone is enough to make SHOW/HIDE work, so nothing
looks broken. This map is what the Control-tab toggle button reads to
decide `'● Showing'` vs `'○ Hidden'`; the key is auto-extracted from the
show URL (`feat.show.split('/')[2]`), so it must match exactly:
```js
foo: 'foo',   // add alongside mvp: 'mvp', final_team: 'finalteam', etc.
```
Skip this and SHOW/HIDE both work fine, but the toggle button silently
never flips to "Showing" — no error, just a permanently-wrong indicator
(exactly what happened when Credit Reel first shipped).

If a feature only ever needs to be triggered from within `Fullscreen.html`
itself (no cross-tab/remote control), you can skip this whole section and
use only the local debug card above. If it needs to work from the real
dashboard on a different machine than the OBS tab, you need all 6 steps.

## Simpler show/hide — the checkOverlays pattern

Not every show/hide feature needs the full 6-layer fullscreen-scene wiring
above — that's specifically for scenes that share Fullscreen.html's mutually
exclusive `activeFeature` slot. For a single independent on/off panel
(Draft.html's whole-scene toggle; ingame.html's scoreboard,
player UI, item-check, emblem-check, gold-diff-check, and the four
side-*-checks), use this simpler pattern instead:

1. **Server state** — one boolean per key in `state.checkOverlays`
   (`lib/state.js`), regardless of which overlay page it belongs to.
2. **Server routes** — `GET /overlay/<key>/show` and `/hide` in
   `routes/overlay.js`, each flipping `state.checkOverlays[key]` and
   broadcasting a named SSE event (see itemcheck/emblemcheck/
   golddiffcheck for the pattern). The four side-*-check panels share
   ONE event name (`sidecheck`) with a `check` field naming the panel
   instead of one event per panel — do that when you have a family of
   near-identical panels, not for a one-off feature.
3. **Restore-on-load** — `GET /overlay/check-overlays` returns the
   whole `state.checkOverlays` object as-is; both the overlay page and
   the dashboard fetch it once on load instead of guessing.
4. **Client listener** — in the overlay's own JS (or
   `overlay-debug.js`'s shared SSE block for ingame.html),
   `sse.addEventListener('<key>', ...)` toggling a CSS class that
   drives the animation.
5. **Dashboard control** — add `{ name, key }` to that overlay's
   `checkToggles` array in `dashboard.html`'s `OVERLAYS` entry. This
   auto-generates the toggle button AND both copy-route buttons next to
   it — no per-feature dashboard code needed. For a single whole-scene
   toggle with no "family" of panels, use the plain `show`/`hide` fields
   on the `OVERLAYS` entry instead (see `draft` and `draftindex`) — same
   copy-button behavior, just Show/Hide buttons instead of one on/off
   toggle.

**Default state matters for restore-on-load.** If a feature is normally
*on* (scoreboard, player UI, Draft's whole scene), default its CSS to
the SHOWN position with no modifier class, and only add a "hidden"
class once told to hide. Do it the other way around — CSS hidden by
default, "shown" class added once the restore-fetch resolves — and
every page load flashes blank for the length of that fetch. This bit
Draft.html and player-ui the first time they were wired up.

**A hide animation must clear the WHOLE box, not just one element in
it.** `#scoreboard-overlay` is a single 1920×1080 layer holding the top
HUD bar AND the map box (which sits as low as top:210px) AND the
sponsor loop — `translateY(-130px)` was tuned only for the top bar, so
the map box stayed on-screen after "hiding". The fix was
`translateY(-1080px)` — the layer's own full height, guaranteed to
clear everything inside it regardless of where any individual child
sits. When adding a new child element to an existing show/hide layer,
re-check that the hide transform still clears its lowest point — don't
assume the old offset still works.

### Universal "hide all in a group" buttons

To add a single button that hides several independent panels at once
(e.g. `Hide Bottom Overlays` for item-check/emblem-check/gold-diff-check
/fight-recap, `Hide Side Overlays` for all four side-*-checks): add ONE
new route in `routes/overlay.js` that flips every key's state and
re-broadcasts each panel's OWN existing event name/payload shape — do
NOT invent a new event for this. Zero client-side changes are needed,
since each panel already has a listener for its own event; the
"universal" button is purely a server-side fan-out. Wire it into the
dashboard via `extraActions` (auto-gets a copy button), not
`checkToggles` — that's for individual on/off state, this is a
fire-and-forget action with no "showing/hidden" indicator of its own.

### The dashboard must live-sync via SSE too — this is the part that bit us

`dashboard.html` keeps its own local cache of every toggle's state
(`featureStates`, `checkOverlayStates`, `fullscreenSceneState`) so a button
can show "● Showing"/"○ Hidden" without re-fetching on every render. The
first version of this only updated that cache when the dashboard's OWN
button was clicked (an optimistic local flip on click) — so a universal
hide button, another dashboard tab, or a raw curl call would change the
real server state while the dashboard's indicator kept showing the
stale value forever, until a full page reload.

The fix: `dashboard.html` opens its own `EventSource('/overlay/events')`
(`dashboardSSE`, declared right after `toggleFullscreenFeature`) and listens
for every toggle-relevant event, updating the cached state + button
straight from the SSE payload instead of from whichever button was
clicked. **Any new show/hide feature you add MUST get a matching
listener added to this same `dashboardSSE` block**, or its toggle button
will silently drift out of sync the exact same way — no error, it'll
just be wrong forever after the first change that didn't come from that
button. The click handlers (`toggleFeature`, `toggleCheckOverlay`,
`toggleFullscreenFeature`) no longer flip local state at all — they only
fire the request and let the SSE echo-back update the UI.

## `ingame.html` — modular per-feature files, two very different feature shapes

Unlike `Fullscreen.html` (one giant file/script), `ingame.html` is a
thin HTML shell that loads one `<script>` per feature —
`overlay-lvl15.js`, `overlay-items.js`, `overlay-trinity.js`,
`overlay-swap.js`, `overlay-conceal.js`, `overlay-killevents.js`,
`overlay-objectivespawn.js`, `overlay-fights.js`, `overlay-itemcheck.js`,
`overlay-emblemcheck.js`, `overlay-golddiffcheck.js`,
`overlay-sidecheck-core.js` + 4 `overlay-side*check.js` variants,
`overlay-playerui.js` — plus two shared files every feature depends on:
`overlay-core.js` (state, the polling engine, item/role data tables) and
`overlay-debug.js` (the on-page debug bar, the one real SSE connection,
and — today — most features' actual auto-trigger *detection* logic, even
though each feature has its own file for everything else). New features
get their own new `.js` file, included as one more `<script>` tag in
`ingame.html`.

There are **two unrelated feature shapes** here — figure out which one a
new feature is before wiring anything, since they don't share a
checklist:

**Shape 1 — a persistent on/off panel** (Item Check, Emblem Check,
Gold Diff Check, the four side-\*-checks, Scoreboard, Player UI). This is
just the **checkOverlays pattern** documented above, nothing new: a
`state.checkOverlays[key]` boolean, `/overlay/<key>/show|hide` routes, an
SSE listener in `overlay-debug.js`'s IIFE at the bottom, a `checkToggles`
entry in `dashboard.html`. The only `ingame.html`-specific
convention is naming: each panel's build/animate functions share a
short prefix matching its abbreviation (`icBuildPanel`/`icAnimateIn`/
`icAnimateOut` for **i**tem**c**heck, `eccBuildPanel`/`eccAnimateIn`/
`eccAnimateOut` for **e**mblem-**c**heck-**c**heck, `gdcAnimateIn` for
**g**old**d**iff**c**heck, etc.) — follow it so a new panel's functions
are predictable from its abbreviation. The four side-checks additionally
share ONE SSE event (`sidecheck`, with a `check` field) via
`SIDE_CHECK_HANDLERS` in `overlay-debug.js` instead of one event each —
add your panel there, don't invent a new event.

**Shape 2 — an automatic per-player reactive effect** (Level 15, Item
Pickup, Trinity, Quick Swap, Conceal, Kill Events, Objective Spawn).
These aren't manually shown/hidden — they **fire on their own** when
`masterPoll()` (runs every 1s, `overlay-core.js`) notices something in
the live game-data poll, are individually **armable/disarmable** from
the dashboard (so a caster can turn off "Item Pickup" without turning
off the whole overlay), and are **queued** rather than dropped if
another effect is already animating for that same player. This is the
part of the file that's easy to half-wire, since it has more moving
parts than a simple show/hide toggle:

1. **Arm/disarm toggle** — add your feature's key to `VALID_FEATURES` in
   `routes/overlay.js` (`GET /overlay/feature/:feature/:action`, a single
   generic route shared by every feature — you do NOT add a new route),
   add its default to `featureEnabled` in `overlay-core.js`, and add
   `{ name, feature }` to `dashboard.html`'s `featureToggles` array (a
   flat "● Enabled"/toggle list, separate from `checkToggles`). **The SSE
   side is already generic and needs no new listener** —
   `overlay-debug.js`'s existing `sse.addEventListener('featuretoggle', ...)`
   updates `featureEnabled[d.feature]` for ANY key already present in that
   object, so skipping this step entirely (forgetting to add the
   `featureEnabled` default) is what actually breaks — the toggle button
   will exist and looks like it works, but the object it's writing into
   was never listening for that key.
2. **Detection logic** — a block inside `registerPollHandler(function(data)
   {...})` in `overlay-debug.js` (today, all features' detection lives in
   this one shared handler, not split per-file) that compares this poll's
   data against the previous poll's (`prevLevel`, `prevEquipState`,
   `prevTotalDamage`, `prevBlessingGold` — add your own `prevXxx` object
   for whatever you're diffing) and decides whether to fire, gated behind
   `featureEnabled.yourFeature`.
3. **The per-player trigger function itself** — follow
   `triggerLvl15(i, ...)` in `overlay-lvl15.js` as the reference shape
   exactly, it's the smallest complete example:
   - Guard re-entrancy: `if (isPlayingYourFeature[i]) return;` then set it
     `true`.
   - A `cleanup()` closure (guarded by a local `cleanedUp` flag so it only
     ever runs once) that resets the visual state, sets
     `isPlayingYourFeature[i] = false`, and **calls `playNextQueued(i)`**
     — skip this call and anything queued behind your effect for that
     player never fires, silently, forever.
   - A safety-net `setTimeout(cleanup, <a bit longer than the animation>)`
     alongside the normal animation-driven path to `cleanup()` — belt and
     suspenders in case the normal path never fires for some reason.
4. **Wire it into the shared mutual-exclusion system** — add
   `isPlayingYourFeature = {}` and `yourFeatureQueue = {}` (both
   per-player objects, alongside the existing `isPlayingTrinity`/
   `trinityQueue` etc. in `overlay-core.js`), add your feature to the
   OR-chain in `isAnyPlaying(i)`, and add an `else if` branch to
   `playNextQueued(i)` checking `yourFeatureQueue[i] && !isPlayingYourFeature[i]`.
   Miss this and your effect can visually stack on top of another one
   still playing for the same player instead of queueing politely behind
   it.
5. **Debug bar** — a `▶ Pn` button per player in `overlay-debug.js`'s
   loop (same shape as the existing Level 15/Item/Trinity/Swap loops),
   plus a `<div id="tab-yourfeature">`/`<button data-tab="yourfeature">`
   pair in `ingame.html`'s debug area markup.
6. **Preview Tester** (`previewDebugTester: true` on the dashboard's
   `ingame_scoreboard` entry) — the "Player / Feature / ▶ Test" widget calls
   `window.iframeTest(playerIdx, feature)`, which is its own manually
   maintained `if (feature === '...')` dispatch chain in
   `overlay-debug.js` — same silent-no-op risk as `previewTrigger`
   elsewhere in this codebase if you forget to add your feature's branch
   here too.
7. Sanity-check + syntax-validate + live-verify as usual (see the Master
   checklist below) — additionally confirm from a real poll tick (not
   just the debug button) that your feature actually fires, since the
   debug button bypasses `masterPoll()`'s detection logic entirely and
   proves nothing about step 2.

`killEventTrigger: true` (kill events' own dashboard video-picker +
manual trigger UI) and the "Kill Event Player Photo" Live/Random toggle
next to it are bespoke, one-off dashboard blocks built specifically for
kill events' fixed enumerable video list — not a reusable pattern to
copy for a different feature.

**Kill Events V2** (`featureToggles.killevents_v2`, default OFF; the "◇ V2 Off / ◆ V2 On"
button sits next to "● Enabled" in the Control tab's Kill Events row — `ft.v2Feature` in
`dashboard.html`'s feature-toggle renderer). Same detection/queue as V1 (`overlay-killevents.js`),
but `playV2()` plays the two alpha WebMs in `assets/ingame/CODM_GBRC_KILLEVENTS_Mercenary Event.webm`
(tier 1, 1580x505 frame) / `...Ultimate Mercenary.webm` (tier 2, 1169x312 frame), each scaled so its
**visible banner (not the padded frame)** is 710px wide at x=698 (the whole group is the original 1060px
design x0.67, anchored bottom-centre) with its bottom edge on top of an
HTML black name/kills strip that is flush with the canvas bottom (y 1018-1080); the player photo
overlaps the banner. HTML pieces (`#ke2-strip/-photo/-name/-kills`) are timed to the webm's measured
timeline (wipes in 0→0.6s, holds, wipes out 4.38→4.95s, 5.1s total): the sequence starts on the
video's `play()` promise, out at `WEBM_OUT_AT`, cleanup at `WEBM_END` — all `setTimeout`, never
`animationend`. Each webm has its own Edit-tab entry (`ke2-video-1` Mercenary / `ke2-video-2`
Ultimate) because their sizes differ. V2 is only a flag read at play time (no new SSE event, so no
`KNOWN_EVENTS`/worker bump) — **but the dashboard treats a missing feature key as "enabled", so V2
uses an explicit `=== true` check everywhere** (a new default-OFF toggle must do the same). The
Control-tab preview iframe skips SSE, so the dashboard passes its own V2 state into
`keTest(tier, null, forceV2)`. `routes/overlay.js`/`lib/state.js` changed → restart needed.

## Control-tab Preview — keep it fully isolated from real broadcast state

The Control tab's `#preview-iframe` lets you see a scene without
triggering it for real (OBS/vMix). Two different patterns exist,
depending on whether the overlay page is cheap enough to always keep
loaded:

- **`previewButton: true`** (per-feature, e.g. `Fullscreen.html`'s scenes, or
  overlay-level like `LowerThirds.html`) — the page is *already* sitting loaded in
  the iframe (selecting its sidebar row loads it, same as any other
  overlay). The "◈ Preview" button just calls
  `iw.contentWindow.previewTrigger(eventName, 'show'|'hide')` directly —
  no network round trip, no real SSE broadcast, purely local to that one
  loaded instance.
- **`deferredPreview: true`** (currently only `Draft Overlay`/
  `Draft.html`) — for a page heavy enough (lots of concurrent video
  decode/canvas work) that keeping it loaded in the iframe at all times
  would double GPU load whenever it's *also* genuinely live in vMix.
  `selectOverlay()` does **not** auto-load it — the iframe stays at
  `about:blank` (see above) with a "Preview disabled" placeholder until
  you press "◈ Preview", which loads the page fresh with `?preview=1`,
  waits for `onload`, then calls `previewTrigger(...)`; toggling off
  unloads it back to `about:blank` — GPU cost is zero unless you're
  actively looking at it. Its own real Show/Hide toggle (state-based,
  `● Showing`/`○ Hidden`) is completely decoupled from this — the iframe
  is never tied to the real broadcast state at all.

**Any overlay page loaded with `?preview=1` must actively decouple
itself from the real broadcast — reacting to real SSE the same way a
live instance would defeats the entire point.** Two failure modes we
hit, both worth checking for in any new preview-capable page:

1. **The preview instance auto-showing/hiding based on real state.**
   `Draft.html` checks `PREVIEW_ONLY = /[?&]preview=1(?:&|$)/.test(location.search)`
   and, when true, skips the real SSE listeners' show/hide calls AND the
   restore-on-load fetch entirely — visibility is driven *exclusively* by
   `window.previewTrigger(event, action)`, which every preview-capable
   page must expose (same contract Fullscreen.html already used: dispatch on
   `event`/`action` to the same internal show/hide functions the real SSE
   listener calls). `Fullscreen.html` has an equivalent existing flag,
   `isPreviewFrame` (`new URLSearchParams(location.search).get('preview') === '1'`,
   originally added for its SSE-leader-election exemption) — reuse it,
   don't add a second differently-named flag for the same check.
2. **A side effect inside the preview instance reaching the real
   server.** Any code that does more than a purely-local visual change —
   e.g. `Fullscreen.html`'s `syncBoard()`, which reports Matchboard/
   Middleboard/Playerboard visibility to the server so the dashboard
   stays accurate — must check `isPreviewFrame`/`PREVIEW_ONLY` and skip
   the real `fetch()` when true, or clicking Preview silently flips real
   broadcast state. This exact bug shipped: previewing any Post scene
   (Hearts/Emblem/Items/Stats/Timeline/4 Key) was firing the real
   `/overlay/matchboard/show` etc. routes, so a preview click changed
   what was actually live in vMix. If the preview still needs the
   dashboard to *see* the resulting state (e.g. to light up a related
   toggle), use `window.parent.postMessage({...}, window.location.origin)`
   instead of hitting the network — see `previewToggleRegistry` below for
   the receiving side.

**`previewTrigger`'s dispatch table must be kept in sync by hand — it's
just a chain of `if (event === '...')` calls, nothing enforces
completeness.** When adding a new feature that should be previewable,
add its branch here too, or Preview silently does nothing for it (no
error). This has shipped incomplete twice: Credit Reel, Post Stats,
Consolidated Post, and Consolidated Post 2 were all missing from
`Fullscreen.html`'s `previewTrigger` despite being fully wired for real
Show/Hide. **The external event name (derived from the route,
`feat.show.split('/')[2]`) often does NOT match the page's own internal
`activeFeature`/`transitionTo()` name** — e.g. the route is
`post_stats` but the internal name is `stats`; `final_team` vs
`finalteam`; `team_lineup_blue` vs `lineupblue`. Guessing gets this
wrong silently. The authoritative mapping is the page's own real SSE
listener (`sseSource.addEventListener('post_stats', ...)`) — always
check what event name and internal function *that* uses before adding a
`previewTrigger` branch, don't infer it from the dashboard route or the
internal name alone.

**Only one "◈ Preview" can be meaningfully active at a time — they all
drive the same iframe.** `dashboard.html`'s `buildPreviewToggleBtn(eventName)`
is the shared factory every trigger-only preview button goes through
(don't hand-roll another copy); `activePreviewOff` holds whichever
button's own "turn myself off" closure is currently active, and
activating a new one calls the previous one's `turnOff()` first — both
its button state and a real `previewTrigger(..., 'hide')` into the
iframe. Before this existed, each button tracked its own on/off state
independently, so previewing scene B while scene A's preview was still
"on" left A's button stuck active forever even though the iframe had
already moved on.

Separately, **`previewToggleRegistry`** exists for *passive* reflection —
a board getting shown as a side effect of another feature's own preview
(e.g. Post Hearts implicitly showing Matchboard/Middleboard/Playerboard,
reported to the dashboard via the `postMessage` in point 2 above) should
light up that board's own Preview button too, but must NOT go through
`activePreviewOff`'s exclusivity logic — an implied activation isn't a
"preview just this instead" request, and shouldn't turn off the scene
that's actually driving it. `buildPreviewToggleBtn` registers a passive
setter per `eventName`; the dashboard's `message` listener looks it up
and calls it directly.

Both `activePreviewOff` and `previewToggleRegistry` (and
`draftPreviewActive`, `fullscreenLiveBadge`, `mapSelectTagBadge` — anything
holding a reference into the just-replaced `#control-panel-body`) get
reset to `null`/`{}` at the top of `buildControlBody()`, since
`body.innerHTML = ''` just destroyed whatever DOM they pointed at.
Forgetting this reset for a *new* piece of cross-render state is a silent
bug: the stale closure still runs, harmlessly touching a detached
element, but can also misfire a real network call using outdated context.

## API Mode — LIVE / WEB / DEBUG url sets (`lib/apiMode.js`)

The Settings page's 9 per-API URL fields (Game, Standings, Draft, Draft
Recap, HRM, Team Hexagon, MVP Highlights, Draft Index, Post-Info) each
store **three** independent values — `live`, `web`, `debug` — instead of
one flat URL, switched by a single global mode flag
(`api_mode.json`, `lib/apiMode.js`'s `getApiMode()`/`setApiMode()`).
Editing a field's Apply button always writes to whichever mode is
*currently active*; flipping modes (Settings page's 3-way segmented
control) is treated as dangerous on purpose — it changes every one of
those 9 endpoints server-wide, not just for the current dashboard tab —
and requires an explicit confirm dialog before it takes effect.

**Every one of the 9 backing JSON files (`game_api_url.json`,
`draft_api_url.json`, etc.) is read directly by MORE than just
`routes/devapi.js`.** `lib/pollers.js` (game/standings/post-info
pollers) and `lib/hrmPoller.js` (HRM poller) read these same files on
their own, independent of the GET routes. All reads/writes MUST go
through `lib/apiMode.js`'s `readUrlForMode(file, default)` /
`writeUrlForMode(file, url)` — never `fs.readFileSync` the raw file
directly and reach into `.url`, since the file's shape is
`{ live, web, debug }`, not a flat `{ url }`. If you add a NEW poller or
route that reads one of these files, use these helpers or it'll read the
wrong mode (or nothing) the moment someone flips the switch.

If you add a 4th mode (or rename one), update the `API_MODES` array in
`lib/apiMode.js` **and** the hardcoded `API_MODES` array + the 3
`.api-mode-seg-btn[data-mode="..."]` buttons in `dashboard.html` — these
are two independent, unenforced copies of the same list, matching the
existing `FULLSCREEN_ACTIVE_FEATURE_MAP` precedent of "this codebase manually
mirrors small config tables between server and client rather than
sharing them."

## Video-heavy overlays — permanently-decoding media is a real, sustained cost

**⚠ The per-scene `SCENE_VIDEO_SRC`/`showSceneVideo`/`hideSceneVideo`
crossfade system this section describes below (points 2+) has since been
SUPERSEDED and no longer exists in `Fullscreen.html`** — grep for it
before trusting this section's mechanism, only its lessons. The current
system is simpler: one shared `#bg-video` whose PLAY STATE (not its
`src`) toggles via `showBgVideo()`/`hideBgVideo()` (see that function's
own comment, "no more per-scene src swap/crossfade"), plus a second,
separate shared loop and header for the ranking family specifically —
`#rnk-bg-video`/`#rnk-header` via `rnkShowBgVideo()`/`rnkHideBgVideo()`/
`rnkShowHeader()`/`rnkHideHeader()`, gated by membership in the
`RANK_FEATURES` set (see the Master checklist's "New Fullscreen.html
scene" step 6). Point 1 below (`#bg-video`'s removed `autoplay`) is
still accurate; point 2 and the "missing map entry"/`SCENE_VIDEO_SRC`
material after it describes history that motivated the current design,
not code that still runs — don't go looking for `SCENE_VIDEO_SRC` to add
a new scene to it.

Full-resolution (1920×1080) 60fps VP9 loops that `autoplay`+`loop` and
are never explicitly paused are a genuine, sustained GPU/CPU cost for
as long as the page is open — not a one-time thing. This bit
`Fullscreen.html` twice:

1. **`#bg-video`** (`bgloop.webm`, the idle-state fallback background)
   had `autoplay` in its HTML tag and was never referenced again anywhere
   in the file — it played, full resolution, 100% of the broadcast's
   runtime, including whenever the overlay was doing nothing at all.
   Fixed by removing `autoplay` entirely; it now sits paused on its
   first decoded frame forever (a `<video>` without `autoplay` still
   renders its first frame once loaded, so this isn't a blank
   rectangle) — a deliberate call that idle doesn't need motion.
2. **`#scene-video-0`/`#scene-video-1`** (the two crossfading
   per-scene backgrounds — `bgloopsun2.webm`, `bgloopwaves2.webm`, etc.,
   picked per feature via `SCENE_VIDEO_SRC`) were only ever *faded to
   opacity 0* on hide (`hideSceneVideo()`), never `.pause()`d — so once
   any scene had been shown once during a broadcast, that layer kept
   decoding invisibly for the rest of the show. Fixed: `.pause()`
   ~400ms after removing the `sv-visible` class (matching its own CSS
   fade-out duration, same setTimeout-after-transition idiom as
   `hideDraftScene()` elsewhere), and `.play()` again whenever
   re-shown. The 400ms defer specifically avoids freezing the fade
   mid-transition; it's guarded against a fast re-show by checking the
   captured element's own class, not the shared `sceneVideoVisible` flag
   (which can belong to a different layer by the time the timeout fires).

**When centralizing "start this shared resource" logic across many
call sites, ordering relative to the OLD resource's own teardown
matters more than it looks.** `showSceneVideo(feature)` was moved into
`transitionToImpl()` so a scene's background starts the instant the
transition is requested, not after that scene's own data-fetch +
`preloadMedia()` (which can take 1.5s+). Putting the call at the *top*
of `transitionToImpl` looked right but broke every scene switch: the
outgoing scene's own hide function calls `hideSceneVideo()` on its own
deferred `setTimeout` (matching ITS fade-out), which reads the shared
`sceneVideoLayer`/`currentSceneVideoSrc` pointers — if the NEW scene's
`showSceneVideo()` already ran and swung those pointers to the new
layer, the outgoing scene's *delayed* hide ends up hiding the layer
that was just started. Fix: call the centralized `showSceneVideo()`
**after** `hideActiveFeature()` has been fully awaited, not before —
this still starts well before any data-fetch (the actual point), it
just correctly sequences after the previous scene's own teardown.

**A missing map entry is a silent no-op, not an error — audit by map
membership, not by guessing which features are exceptions.**
`SCENE_VIDEO_SRC` (the feature→background-file map) was missing
`timeline` (Post Timeline) — a genuine bug, since every other Post
sibling (`hearts`/`emblems`/`items`/`stats`) has an entry. It went
unnoticed for a long time because `#bg-video` used to still be visibly
looping underneath (see point 1) — freezing that exposed the gap.
`richguy` is legitimately absent (its own full-bleed art, deliberately
leaves whatever background was already playing untouched) — so the
correct guard in `transitionToImpl` is
`if (SCENE_VIDEO_SRC[newFeature]) showSceneVideo(newFeature);` (checks
actual map membership), **not** a hardcoded `if (newFeature !== 'timeline')`-
style exception list — hardcoding the one exception you happen to know
about is exactly what caused `timeline` to be missing in the first
place, and would just as easily miss the next one.

**Baking a mask into a real alpha channel offline beats computing it in
JS every frame, if the runtime environment actually decodes it.**
`Draft.html`'s hero-pick reveal used to do a manual per-pixel
`getImageData`/JS-loop/`putImageData` every video frame to combine a
luma-based matte mask with the hero video (no real alpha channel on
either source) — ~0.43ms/frame, non-trivial over a ~1s reveal × up to
10 picks. Replaced with: pre-bake the identical math into a real WebM
alpha channel once, offline —
```
ffmpeg -i in.webm -vf "format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255-((77*r(X,Y)+150*g(X,Y)+29*b(X,Y))/256)'" \
  -c:v libvpx-vp9 -pix_fmt yuva420p -lossless 1 out.webm
```
— then at runtime, pure GPU compositing: `drawImage(hero)` →
`globalCompositeOperation = 'destination-in'` → `drawImage(alphaMatte)`
→ reset. Measured ~86x cheaper (0.43ms → 0.005ms), verified pixel-exact
against the original JS formula. **Gotcha when verifying such an
asset:** `ffmpeg`'s *default* VP9 decoder silently ignores WebM's alpha
side-channel and reports a constant fully-opaque value — you must pass
`-c:v libvpx-vp9` explicitly on the decode/verification side (not just
the encode side) to actually read the baked alpha back out; otherwise a
correctly-encoded file looks broken. This technique doesn't generalize
to *every* masking case — a mask that needs to combine with the
target's own pre-existing alpha via something other than a straight
multiply (e.g. Draft.html's player-photo erase, which takes
`Math.min(ownAlpha, matteAlpha)`) doesn't map onto Porter-Duff
compositing operators and was deliberately left on the JS path.

## Sponsor boxes — a tagged, globally killable family

Every sponsor box/loop across every overlay — present ones (Today's/
Tomorrow's Schedule's `#ts-sponsor`/`#tw-sponsor`, Middle Board's
`#mdb-sponsor`, Consolidated Post 2's `#cp2-sponsor`, Credit Reel's
sponsor items, the Rank Header's `#rnk-sponsorbox`) and any future one —
must carry the `data-sponsorbox` attribute on its outer container
element. This is a deliberate, standing tag: it's what lets the
Settings page's single "Sponsor Boxes" toggle
(`/api/sponsor-boxes-enabled`, GET to read/POST `{enabled}` to write,
persisted to `sponsor_boxes_enabled.json`, broadcast over the shared
`/overlay/events` stream as the `sponsorboxes` event) hide/stop **every**
sponsor box at once — this overlay and any future one — without the
toggle needing to know each box's id individually. Concretely:

- **CSS**: `body.sponsorboxes-off [data-sponsorbox] { display: none !important; }`
  in `Fullscreen.html` instantly hides any tagged element the moment the
  flag flips, mid-broadcast, no matter which scene is showing it.
- **JS**: a page-level `sponsorBoxesEnabled` flag (fetched once on load,
  kept live via the `sponsorboxes` SSE event) additionally gates
  `makeSponsorLoop()`/`makeVerticalSponsorLoop()`'s own `start()` (so a
  hidden box isn't still fetching/cycling logos behind the scenes) and
  Credit Reel's `crFetchSponsorCategories()` (so sponsor items are simply
  never added to the scrolling reel while off).
- **When adding a brand-new sponsor box to any overlay** (this file or a
  new one): give its outer container `data-sponsorbox`, and if it plays
  a rotating logo loop, build it with `makeSponsorLoop()`/
  `makeVerticalSponsorLoop()` (already wired into the flag above) rather
  than a bespoke cycling implementation — skip either step and that one
  box silently keeps running/showing when every other one turns off.
- `makeSponsorLoop(imgId, labelId, labelMaxSize, labelMinSize)`'s last
  two args are optional (default to the original 15.5pt/8pt General Sans
  sizing) — pass your own box's font-size/floor if its category label
  uses a different font or box size than the original Waiting-Lobby-
  style boxes (e.g. the Rank Header's sponsor box uses Teko at 21.25px/
  10px, not General Sans).
- **When the user just says a new scene "has a sponsor loop" with no
  further spec (no position/size/asset given), default to the Rank
  Header's own combo** — background `/assets/sponsorbox/sponsorbox.png`
  at 273×130, `makeSponsorLoop(imgId, labelId, 21.25, 10)` (Teko) — not
  the older "Waiting Lobby"-style one (`WL_ASSET + Sponsor_Box.png`,
  General Sans default sizing) that `#ts-sponsor`/`#tw-sponsor`/
  `#cp2-sponsor` use. Two reasons: it's the more broadly-applicable
  generic box (not tied to a specific scene's font theme the way those
  three were originally built for), and **`WL_ASSET` is currently a
  broken path** — `const WL_ASSET = '/assets/Waiting Lobby/'` points at
  a folder that no longer exists on disk (likely renamed at some point,
  e.g. to `Waiting Screen TVC`), so `Sponsor_Box.png` 404s and those
  three existing boxes are silently rendering with no background plate
  right now. This is a real, pre-existing bug in production — worth
  fixing (find where that asset actually lives, or re-export it, and
  repoint all three `${WL_ASSET}Sponsor_Box.png` call sites) — but don't
  copy the broken pattern into a new scene while it's unfixed.

## NO FLAGS — countries are always shown as the team's country CODE

**Flags are not allowed in any overlay.** Wherever a team's country would
show, render its code as plain text ("PH", "TW", "HK", "MAC", "TH"...) — the
sheet's `Region` value (`team.region`, or `country` on the stats APIs),
uppercased. Never load `/flag/<X>_flag.png` or any flag asset, and don't add
an image-with-text-fallback (the old pattern) either — text only. For a new
card/box: make the element a `<div class="x-flag"><span></span></div>`
(Teko 700, flex-centered, `span` nudged `translateY(0.15em)`) and fill it
with `setFlagCode(el, code, maxSize)` in `Fullscreen.html` (it shrinks to fit;
call it once the scene is display:block). Give its Edit-tab default a
`fontSize`. The `/assets/flag/` folder is now unused.

## LED overlay (`html/ledoverlay.html`) — read before touching it

**Canvas / scale.** The LED template (`assets/ledoverlay/ledtemplate.png`)
is 3072x1024 originally (top LED 3072x768 + bottom 256). The page lays it
out at **x0.625 → 1920x640**, anchored top-left of a transparent
1920x1080 page: **top LED = y 0-480**, bottom LEDs = y 480-640 (two blue
panels, x 372-852 and x 1067-1547, 480x160 each; the rest is black "DEAD"
zones). When the user says "the top LED is 768px" they mean the template's
original pixels = 480 here — don't resize anything to 768. Everything
the top LED draws must be **hard-clipped at y=480** so it can never bleed
onto the bottom LEDs (rise/drop animations included).

**Two scenes live in this one file:**
- **Ingame LED** (`#ingame-led-page`, `checkOverlays.ingame_led`, event
  `ingame_led`) — 5 team cards left + 5 right, 2 featured panels on the
  front (bottom) LED. Always-on by default (restore-on-load shows it).
- **Team Introduction** (`#led-intro-page`, event `led_intro`) — a full
  takeover layered ABOVE the Ingame LED (own opaque black base, z-index
  10, so the Ingame page underneath needs no coupling). Top LED: giant
  feathered logo behind 5 slanted player cards (`/photos/FRONT/<team>/<ign>.png`,
  `/api/team-lineup` for the roster; 4-player squads are centred via the
  independent CSS `translate` property), yellow-on-black marquee strips
  (top scrolls left, bottom scrolls right, `FIRST TO LAND - LAST TO STAND -`).
  Bottom LEDs: BOTH blue panels show the team (left dark, right yellow):
  logo plate, country code text (no flags), name — 2 rows if it doesn't fit.
  Everything top-LED sits inside `#li-top-clip` (a 1920x480 `overflow:hidden`
  wrapper at 0,0 — children keep canvas coordinates, so Edit-tab positions
  still work).

**Team Introduction wiring (not the 6-layer Fullscreen chain, not
checkOverlays — its own small shape):** the 10 Grand Finals squads are
hardcoded in `lib/ledIntro.js` (name + slug). Routes in `routes/led.js`:
`GET /led/intro/<slug>/show|hide`, `/led/intro/hide` (whoever is up),
`/led/intro/list`, `/led/intro/state` (restore-on-load). One SSE event,
`led_intro`, payload `{action, slug, name}`. Showing a different squad
while one is up plays the outgoing squad's OUT animation first, then the
new one's IN (a `liToken` counter makes every stale async step bail out).
The Control-tab block is bespoke (`ov.teamIntro` in `dashboard.html`'s
`buildControlBody`) — one row per squad with Show / Hide / copy-routes /
◈ Preview. **Preview goes through `previewTrigger('led_intro', 'show',
teamName)`** (third arg = team) straight into the preview iframe — no
server call. The Edit tab config is `led_intro` (`LI_DEFAULTS`/
`LI_ELEMENTS`, `showFn: 'showLedIntroDemo'` — Edit needs a squad on screen,
so that wrapper shows ADMT PYRITE). Adding/removing a Grand Finals squad
means editing `lib/ledIntro.js` (+ restart).

**Showmatch stage** (Match Board stage = Showmatch, detected from
`/match/state`'s `stage`, same regex as `routes/inTheZone.js`): the Ingame
LED shows the Showmatch sheet's squads instead of the 10 GF ones —
**no logos anywhere** (cards and front panels; name takes the logo's space),
any squad count (≤10): `left = ceil(n/2)`, rows are compacted and each
column is vertically centred (7 squads = 4 + 3). The featured front
panels hide the logo and centre their text (`.led-nologo`: `content-box` +
symmetric `padding: 0 66px` + `translate` — NOT a one-sided padding, a
flex-centred box centres on the *content* box, not the padding). A saved
name that isn't on the current stage's sheet is silently dropped; if
nothing valid is arranged it falls back to an even split of the sheet.

**Table Teams tab (arranging the Ingame LED).** The Playoffs tab becomes
"Table Teams" (`html/table-teams-dashboard.html`) when the stage is Grand
Finals **or Showmatch** (`applyPlayoffsTabStage` in `dashboard.html`).
The arrangement is **per stage**: `lib/ledTable.js` picks `led_table.json`
(Grand Finals) or `led_table_showmatch.json` (Showmatch) from the match
state's stage — switching stage never shows the other stage's squads.
Picking a squad that already holds another slot **swaps** the two (the
dropdown no longer disables placed squads). First load with nothing
saved auto-saves the default arrangement so the LED stops following live
standings.

**Gotchas that actually bit this file (all silent):**
- **Teko is lazy-loaded.** `document.fonts.status` is already `'loaded'`
  when nothing has used the face yet, so a fit run on first show measures
  *fallback-font* glyphs and gets the wrong size/wrap. Before any fit,
  `await document.fonts.load('700 84px Teko')` (and the other weights/sizes
  used) — see `showLedIntro`.
- **Measuring a flex item's natural width:** a `display:block` span inside
  a `display:flex` box can't be squeezed, but reading `scrollWidth` on the
  flex container then lies. Measure the span as `inline-block;
  white-space:nowrap` and read `offsetWidth`; only then switch to wrapped
  mode (`liFitName`).
- **Don't hide on `animationend`** here either — `liOut` is
  `setTimeout`-paced and token-guarded. The page keeps its looping
  `<video>` paused while hidden (`liBg.pause()`).
- **A page loaded with `?preview=1`** (`isPreviewFrame`) skips real SSE and
  the restore fetches; its Ingame scene is only shown by
  `previewTrigger('ingame_led','show')` (the Control tab's `autoPreviewEvent`
  does that on load). A headless test that forgets this sees a blank page.
- `routes/led.js` and `lib/ledTable.js`/`lib/ledIntro.js` are **not
  hot-reloaded** — restart needed (confirm first, don't kill the user's
  server). Until the restart, saving from the Table Teams tab while the
  stage is Showmatch would write the **Grand Finals** file. `led_intro` was
  added to `KNOWN_EVENTS` with `OVERLAY_WORKER_VERSION` bumped to 53 — any
  further new LED event needs the same pair of edits.
- Edit-tab selectors for this page are `led-*` (Ingame, `led_ingame`
  config) and `li-*` (Team Introduction, `led_intro` config); both write to
  the `ledoverlay` style bucket. Any rename must change the DOM,
  `*_DEFAULTS` and `*_ELEMENTS` together; grep them against the markup
  after (stale `li-*` selectors from the single-panel layout were
  replaced by `li-panel-l/r`, `li-logo-l/r`, `li-name-l/r`, `li-region-l/r`).
- **Testing this page without a Playwright dependency:** drive headless
  Edge over CDP as in "Verifying changes with a real browser", screenshot
  `clip:{x:0,y:0,width:1920,height:640}`, and call
  `previewTrigger(...)` — stub `window.fetch` for `/api/in-the-zone`,
  `/api/live-sheet-overall-standings`, `/api/led-table` to simulate other
  squad counts (e.g. 7) without touching real state.

## Tally (Experimental) — hand-entered scores and the Tally Source switch

`html/tally-live.html` (dashboard tab "Tally (Experimental)" + a standalone link for a statsman) enters kills and places by
hand. `lib/liveTally.js` stores them, `routes/liveTally.js` serves them, Settings → Tally Source picks what overlays read.

- **One switch point: `externalTally.get()`.** With the source on `live` it returns the sheet's exact shape with the P/K/TKP/PS
  cells and totals replaced. Anything new that reads scores must use `get()` (or an API built on it), never `getSheet()`,
  which is the raw Google Sheet and is only for `routes/liveTally.js`.
- **The Google Sheet supplies tabs, maps, squads and IGNs** (plus the Pages below). Scores come from the tally.
- **Fallback rule: a map nobody touched on the tally page keeps the sheet's scores.** The first edit or lock copies the sheet's
  scores for that map, then the tally owns it. "Clear this map" = owned but empty; "Use the Google Sheet's scores" gives it back.
- Files: `tally_live_scores.json` (scores per spreadsheet id), `tally_source.json` (`sheet`|`live`, survives a restart),
  `tally_live_squads.json` (git-ignored copy of the last sheet read, so a restart without Google still has squads).
- A renamed squad or IGN keeps its scores when the list has the same length (matched by row position, `carryNames`).
- Edits are absolute values, never "+1", so a resend after a dropped connection is harmless. "Out" is resolved on the server.
- Place points (10/6/5/4/3/2/1/1) are in both `lib/liveTally.js` and `html/tally-live.html`; change both.
- **Export to Sheet** (`lib/tallyExport.js`, button on the dashboard tab): writes what the tally page shows into a separate Google
  Sheet, one tab per stage name (updated if it exists, else created), TKP/PS/totals as formulas, in one all-or-nothing
  `batchUpdate`. It refuses the sheet the overlays read. The target must be shared as Editor with the service account; the link
  is kept in `tally_export.json`.
  Cells are merged like the original (squad tabs: all but IGN and K; solo tabs: 5-row blocks, every column). The merges of an
  existing tab are undone whole before re-merging, because Google rejects partial unmerges. `styleRequests()` re-applies the original
  sheet's look on every export, so manual styling inside an exported tab's table is replaced (right of the totals is left alone).
- **Pages** (`saved.pages`, `layered()` in `lib/liveTally.js`): any tab can get 1-12 maps with own names, and match pages (own name,
  squads, maps) can be made on the tally page. `layered()` turns them into ordinary parsed sheets, so scoring, overlays and export
  need no special case. Overlays only see them while the source is `live`. Removing a map hides its scores, it does not delete them.
- One SSE event, `tallylive` (`type: 'map' | 'source' | 'pages'`). The desktop app's Browser pane can't open the SharedWorker's connection,
  so there the page only updates on its 10s refresh; test live sync in headless Edge.

## Projects — Rookie Cup is a copy of Community Gladiators

`projects/<id>/project.json` may name `basedOn`. `rookie-cup` is based on `community-gladiators`, so it gets every Gladiators feature.
- Feature checks use `projects.getActiveKind()` (server) or `d.kind || d.active` from `/api/projects` (pages), **never** the project id.
- Pages keep asking for `/projects/community-gladiators/<file>`; `projects.ownFileUrl()` (server.js) serves the active copy's own file
  when it has one, else the Gladiators one. To give Rookie Cup its own art, replace the same file in `projects/rookie-cup/assets/`.
- Dashboard colour: `PROJECT_COLORS` in `dashboard.html`.
- Shared by all projects, not copied: tally sheet link and hand-entered scores, Match Board, H2H picks, `photos/`, `hires/`, `logos/`.
  A Roster rename in one project moves the photos and logo for the others too.

## Roster tab (was "Edit IGN") — teams, logos and players

`html/roster.html` (dashboard tab "Roster", Community Gladiators only) → `/api/ign`, `/api/ign/logo` (`routes/ignEditor.js`) →
`lib/ignEditor.js`. `html/ign-editor.html` is the old page: `roster.html` falls back to it only on a server started before this existed.

- **The Google Sheet is never written to.** Changes are kept in `projects/<id>/roster_changes.json` and laid over the sheet by
  `lib/rosterLayer.js`, inside `externalTally.getSheet()`. So everything built on `getSheet()`/`get()` or `/tally/external` already has
  them (Match Board, tally, overlays, export). Anything reading the sheet another way would show the old names.
- The file is keyed by the name **on the sheet**. If someone renames that team on the sheet, its changes stop applying.
- A removed player stays on a tally tab where they have kills (sheet or hand-entered), so no total changes. "Put back" undoes it.
- A new team name or IGN also moves photos (`photos/`, `hires/`) and the logo, and everything saved under the old name
  (`editTeam` / `renamePlayer` list the files). **A new file that stores a team name or IGN must be added there.** `commit()` undoes
  every step when one fails. Files that lose their place go to `photos/_replaced/` or `logos/_replaced/`, never deleted.
- Hand-entered scores: `liveTally.settle()` runs before and after each change, so `carryNames` only ever follows one change.
- Only teams added there can be deleted. BR holds 5 players a team, MP 5v5 6 (the sheet's columns). BR Solo is check-only.
- MP 1v1 edits `mp1v1_players.json` directly. "No photo" counts mean no FRONT photo.

## Player photos — how the 5 pose folders are made (read before re-cutting any)

`photos/<POSE>/<Team>/<IGN>.png`, five poses: **FRONT, LEFT, RIGHT, VICTORY,
SIGNATURE**. Every file is a **1000x1000 transparent RGBA PNG, subject
bottom-anchored (bottom edge of the subject = y 1000)**. The scripts that
produced the current set live in `Tools/photo-pipeline/` (they hardcode
`/Users/ajsarmiento/Downloads/Team Photos/` as the source dir and this repo's
`photos/` as output — edit `common.py`'s `D`/`R` if that moves; run from a
scratch dir with a `model/yunet.onnx`, see "Face detector" below). Originals
before the Nov 2026 re-shoot are in git at commit `db4dafe`.

**Source set** (the shoot delivery): full-body 3944x7008 RGBA cutouts in
`06_PLAYER ASSET[ 2-5]/<TEAM>/EDITED/<PLAYER>/` — the 5 `ASSET` folders each
hold a *different* subset of poses, merge them all. Pose from the filename:
`_M`→FRONT, `_L`→LEFT, `_R`→RIGHT, `WINNING`→VICTORY, `SIGNATURE`→SIGNATURE
(`_1/_2` = alternates; a `W_O TATTOO` subfolder = no-tattoo alternates).
Filenames are inconsistent (`ESPORTPOSE`/`ESPORTSPOSE`/`ESPORTS_M`/`POSE_W`/
`WININGPOSE`/`WINNING POSE`, `..png.png`) — the pose parser in `common.py`
handles the ones seen so far; **always print files that parse to an unknown
pose** (that is how `Cw.Mav1er_ESPORTPOSE_W` — really his front — was found).
Only some teams send VICTORY; the rest legitimately have none.

**Run order for a re-cut** (all from one scratch dir containing the scripts
and `model/yunet.onnx`): `run.py` (cuts every pose with the base recipe, writes
`log.json` mapping each output to its source — its old-name matching is
hardcoded for the Nov 2026 teams; extend the `rn` rename dicts / team handling
for new ones, and rename the 3 non-legacy teams from the sheet) → `yn2.py`
(face/eye measurements for SIG+WIN into `yn2.json`; `norm.py` reads the older
`yn.json` — rename or point it at `yn2.json`) → `norm.py` (VICTORY head-
normalisation) → `align.py --write` (SIGNATURE eye alignment) → FRONT x0.90
→ bump the `?v=` cache tags. `run.py` can take >2 min for ~220 photos: run it
in the background.

**Naming — the file name must be the player's IGN exactly as spelled in the
tally sheet's Grand Finals tab (`Members IGN` column; the Squad column is the
team folder).** Special characters count (`LƎAP KLÈPTZY`, `ADMT P Bertó`,
`royalShaiJALN`, `revenant.NsJOL`, `Cw.Mav1er-.-`). The shoot's folder names
are ASCII-fied and sometimes a different spelling (`REVENANT FJSOL` is
`revenant.NsJOL`, `Cw. Kai-.-` is `Cw.Kai-.-`) — **never guess a name, read
the sheet** (spreadsheet id in `tally_sheet_config.json`; the Google Sheets
MCP `get_values` on `'Grand Finals'!A1:C70` works when the server is down).
Teams that existed in old FRONT keep their old team-folder/file names
(`GNR ESPORTS LEGACY OMEN`, `M12 sYn MAIN`); match old names with fuzzy fold
(`fold()` in `common.py` strips accents, `Ǝ→E`, `3→E`). Extra alternates are
saved as `NAME_2.png`, `_3`, `_4` next to the main `NAME.png` (nothing reads
them yet). A pose a player lacks simply has no file — the overlays fall back
(below).

**Cut recipe (FRONT / LEFT / RIGHT)** — same as `Tools/TRIM___Portrait_Batch_
Cropper_V3.html` with bust cut on: bbox of alpha>10, keep the **top 50%** of
the bbox height at full bbox width, fit into 940 wide (30px side margin) x 960
tall (40px headspace, 0 bottom margin), centered horizontally, flush to the
bottom. Resize with LANCZOS on **premultiplied** alpha (un-premultiply after)
or edges halo. The 50% was reverse-engineered from the old set (best aspect
fit over 30 pairs). **FRONT is additionally scaled to 90%** (the new set came
out ~11% bigger than the originals) — apply it when re-cutting FRONT.

**VICTORY** — not fit-to-box: heads must be uniform (arms-up poses otherwise
shrink the head). Measure each head (below), scale = K / head_size, K = the
largest value at which the widest-armed photo still fits the 940x960 box
(nothing cropped). Centered on visible content, bottom-flush. `norm.py`.

**SIGNATURE** — every photo is re-cut from the full source so that **the eye
midpoint lands on one point, (489, 465) of the 1000px canvas — ASC Alerth's
(the user's "most neutral" reference) — and head size equals his**
(`align.py`; `--write` to save, no flag = dry run listing photos whose arms
would clip). A fixed head size + fixed eye point means one CSS rule fits all of
them. 5 wide-arm photos clip 26-68px of elbow at this scale (accepted); no
photo is cut at the top or has a bottom gap. Don't use per-squad scale-ups —
the user wants heads identical across squads.

**Head-size / eye measurement.** Use OpenCV `FaceDetectorYN` with the YuNet
model (`face_detection_yunet_2023mar.onnx`, 230KB, from
`github.com/opencv/opencv_zoo/.../models/face_detection_yunet/`; `cv2` is
installed) on the top 40% of the source at 0.25x. Metrics: face box h/w,
eye-to-mouth distance, interocular distance; combine as the **median of the
four metrics each normalised by its median over the set** (single metrics are
±10-20% noisy). **Pick the detection with the highest score, NOT the largest
box** — the largest box is often a shirt logo or a fist (that bug made
`GNR KevzOMEN` 37% wrong). Do NOT use the top of the bbox as a head-top
reference: raised hands/arms make it the hand. Haar cascades are too noisy.
Always verify afterward by re-detecting on the *output* files and checking the
spread (eye y/x within a few px, head size within ~5%) and by eye on a contact
sheet — numbers alone were wrong twice.

**Where each folder is used (and its fallbacks):**
- **LED Team Introduction** (`html/ledoverlay.html`) loads `SIGNATURE`, falls
  back to `FRONT`, then `placeholder.png`. SIGNATURE `<img>`s get class
  `li-sig` = `translate(8.8px,-62.5px) scale(1.22)` about (48.9%,46.5%), which
  moves the fixed signature eye point/head size onto where the FRONT photos
  have theirs (eyes (509,323), ~1.22x head; measured on M12 Ecart/Aycee/Badi,
  which the user signed off as "perfect"). The class is removed on fallback so
  FRONT photos are untouched. If FRONT's look changes, re-measure and update
  that one rule.
- **Map Winner** (`html/Fullscreen.html`, `mwnPhotoUrl`) loads `VICTORY`, falls
  back to `FRONT`. Slots are 493x493 squares (`object-fit: contain`, so the
  1000px canvas is never side-cropped), overlapping, the container clips only
  top/bottom (`clip-path: inset(0 -400px)`); defaults mirrored in
  `dashboard.html`'s `MWN_DEFAULTS`.
- Everything else (Team Lineup, Eliminations leaders, Head-to-Head, ...) still
  reads `FRONT` (or `/hires/<POSE>/` for Highlights/Waiting Lobby). `/hires/`
  has no SIGNATURE folder.

**Browser cache gotcha.** The server caches `/photos/*` for a day and an image
whose `src` is set from JS is *not* revalidated by a hard refresh, so a re-cut
can look unchanged for ages. The photo URLs carry `?v=` — **bump
`LI_PHOTO_V` in `ledoverlay.html` (and the `?v=` string in `mwnPhotoUrl` in
`Fullscreen.html`) every time the photo files are re-cut.** Add the same to any
new scene that loads these folders.

## Data & assets

- Player/match data: `hlFetchMvp()` / `hlExtractPlayer()` hit the
  `game-mvp/view` API (repointable from Settings → `/api/highlights-url`);
  match/game number comes from `/match/state` instead.
- `campid`: `1` = blue/left/team1, `2` = red/right/team2 — same convention
  everywhere, including the main-info API (memory:
  `reference_mlbb_api.md`).
- Asset path conventions (all indexed by `heroid` or an id from the API,
  not hardcoded):
  - `/heromvp/MVP_<heroid>.png` — hero art for MVP Scene.
  - `/herohighlights/<heroid>heromvp.png` — hero art for MVP Highlights.
  - `/items/<id>.png`, `/role/<role>.png`, `/logos/<TRICODE>.png`,
    `/emblem/square_<id>_RUNES.png`.
  - Player signature photo: `hlPhotoUrl(name)`.
- Any `fetch()` of a JSON file that can change at runtime needs
  `{ cache: 'no-store' }` (memory: `feedback_fetch_cache.md`) — a hard
  browser refresh does NOT bypass fetch cache.

## Fonts & text fitting

- **Anton** (black, `#0a0a0a`) — big display numbers and titles: KDA/GPM/
  KP% values, "OF THE GAME", scene titles.
- **General Sans** — labels, player names, secondary text. Bold/700 for
  names, semibold/600 for small uppercase labels.
- **Every text box defaults to center-center alignment and auto-scaling
  (shrink-to-fit) — this is the standard treatment for any new text
  element (name, stat value, title, label...), not an opt-in.** Only
  left-align or fix the size when explicitly told to do otherwise for
  that specific element. Concretely: `display:flex; align-items:center;
  justify-content:center; text-align:center;` on the box, plus the fit
  helper below run against it — copy this by default when building a new
  scene's text element instead of waiting to be asked.
- Any text element that must never overflow its box uses a shrink-to-fit
  helper, e.g.:
  ```js
  function fooFitTextMeasure(el, maxSize, minSize) {
    let size = maxSize;
    el.style.fontSize = size + 'px';
    while (el.scrollWidth > el.clientWidth && size > minSize) {
      el.style.fontSize = (--size) + 'px';
    }
  }
  function fooFitText(el, maxSize, minSize) {
    fooFitTextMeasure(el, maxSize, minSize);
    // The font can still be loading (font-display:block) — an early
    // measurement runs against fallback-font glyphs and can under/over-
    // size the text. Re-measure once the real face is in.
    if (document.fonts && document.fonts.status !== 'loaded') {
      document.fonts.ready.then(() => fooFitTextMeasure(el, maxSize, minSize));
    }
  }
  ```
  Start `maxSize` near the box height for "maximized" display numbers
  (e.g. a 67px-tall box → ~64px Anton), and give it a sane `minSize` floor
  (~half of max) so worst-case long values don't disappear. A design
  spec given as "Npt @ 300dpi" converts to px via `N * 300/72`; "Npt @
  72dpi" is just `N` px directly (1pt = 1px at 72dpi) — check which one
  the spec says before picking `maxSize`.
- **The single most common way this shrink-to-fit silently does nothing:
  calling the fit function while the scene's page is still
  `display:none`.** An element inside a `display:none` ancestor reports
  `clientWidth`/`scrollWidth` of 0, so the loop's own overflow check
  (`scrollWidth > clientWidth`) never fires and the text is left at
  `maxSize`, overflowing (and getting clipped by the box's own
  `overflow:hidden`) the moment the scene actually becomes visible. Set
  the element's text content wherever's convenient, but call the actual
  fit function AFTER the page's `.xx-on`/display:block class has been
  added — same "now has real layout to measure against" ordering
  `showMvpScene`/Hero Lineup's `hluFitAllText`/Waiting Lobby's
  `wlApplyPlayer` all use.
- **Teko sits visually high in its own line box — with `line-height: 1`
  and `align-items:center`, Teko text (even all-caps with no descenders)
  renders noticeably above true vertical-center, because the font's own
  internal ascent/descent metrics reserve real descender space below the
  baseline regardless of what the text actually uses.** This is present
  on every Teko element in this codebase, but only becomes visible when
  the box height is close to the font-size (a roomy box — most cells
  elsewhere — hides the few px of asymmetry; a tight box, like Map
  Rotation's `MAP N`/map-name labels at 50px/58.79px in 52px/55px boxes,
  makes it obvious). Fix: wrap the text in an inner `<span>` and nudge it
  down with `transform: translateY(0.15em)` — in `em`, not a fixed `px`
  value, so it stays correct if the element's font-size later shrinks via
  a shrink-to-fit pass or an Edit-tab resize. Apply this to any *new*
  tight-box Teko element that reads as top-heavy; don't retrofit it onto
  existing roomier Teko boxes that look fine as-is.

## Recent additions (Nov 2026) — things a fresh chat won't know

- **Control-tab Fullscreen FAVORITES folder** (`dashboard.html`,
  `buildFullscreenFolderedList`). A permanent, non-renamable/non-deletable
  pseudo-folder, always first. Starred features live in
  `fullscreenFavorites` (ordered key list) — SEPARATE from
  `fullscreenFolders` because folders are single-membership (server dedupes
  keys across folders) while a starred scene may also sit in one user
  folder. ☆/★ button sits left of 🗄 Archive in `renderFeatureRow` (inside
  `.fs-hdr-btns`, which also holds ▲ ▼ reorder buttons for rows in
  folders/Favorites; drag-reorder also works; Favorites only reorders
  internally, never accepts/gives drops to real folders). Archiving now asks
  `window.confirm` (Restore doesn't). Because a feature can render twice
  (Favorites + its folder), `fullscreenFeatureBtns[key]` and
  `previewToggleRegistry[event]` are now **arrays**, and
  `fullscreenFeatureBtns` is reset in `buildControlBody` — keep that when
  adding per-row state registries. Persistence: `POST /api/fullscreen-folders`
  now also takes `favorites` + `favoritesOpen` (`routes/devapi.js` — **needs
  a server restart to take effect**; until then favorites only live in
  `localStorage['fs_favorites']`, which the client also mirrors always).
- **LED Overlay Control preview** (`ledoverlay.html`): its `?preview=1`
  instance skips real SSE/restore, so the `OVERLAYS` entry has
  `autoPreviewEvent: 'ingame_led'` — `selectOverlay()` calls
  `previewTrigger(event,'show')` on iframe load. Use that field for any
  other always-on page that needs auto-show in the preview.
- **ingame.html scoreboard team names** (`js/overlay-scoreboard.js`
  `sbFitTeamName`): single row shrink-to-fit from 27.42px; if it can't fit
  one row at full size it wraps to TWO rows (box grows 30→60px,
  line-height .85) at the biggest size that fits — no single-row floor.
- **Waiting TVC sponsor spot** (`Fullscreen.html`, `wtvcSponLoop`): three
  independent `data-sponsorbox` elements `#wtvc-spon-tag` (black
  parallelogram), `#wtvc-spon-tag-text` (category text window — new text
  pushes in from TOP, old pushed down), `#wtvc-spon-logo` (logo pushes in
  from RIGHT, old out LEFT). REGULAR (non-`/white`) logos, same
  `/api/sponsors` playlist/timings. Started/stopped in
  `showWaitingScreen`/`hideWaitingScreen`; registered in
  `WTVC_DEFAULTS/ELEMENTS` (dashboard). Positions were estimated from a
  screenshot — expect Edit-tab tuning.
- **Waiting Timer sponsor box** (`#wt-sponsorbox`, 382×182 flush to the
  right edge at left 1538/top 880): copy of the Rank Header's
  `#rnk-sponsorbox` shape but WHITE plate, dark label, regular logos.
  `makeSponsorLoop(imgId, labelId, max, min, regularLogos)` has a new 5th
  arg — `true` skips the `sponsorWhiteSrc` mapping. Registered in
  `WT_DEFAULTS/ELEMENTS`.
- **`html/ENTVC.html` does NOT exist in the repo right now** (only
  `Fullscreen.html` under `html/`), despite the mirroring rule above. Waiting
  TVC changes made this session were therefore NOT mirrored. If ENTVC lives
  elsewhere / comes back, port the Waiting TVC sponsor spot to it.
- **LowerThirds.html Comment tag**: all fonts are Teko now (name Bold 84px
  max, text SemiBold 50px max, platform 34px; `Teko-Bold.ttf` face added),
  GBRC emblem centered in the white panel (`#cm-emblem` left 180).
- **Tournament Schedule art**: `assets/fullscreeners/tournament schedule.png`
  was replaced with the Ayala Malls Manila Bay venue version (user-supplied
  full 1920×1080 export — the whole PNG gets replaced, not composited).
  Old one is in git.
- **LED canvas geometry** (`ledoverlay.html`, 1920×640 of the 1080 canvas):
  the template `assets/ledoverlay/ledtemplate.png` is 3072×1024, so ×0.625 —
  the "top LED = 768px" in template pixels is **480px** here; bottom strip
  = 160px (y 480–640). Intro page's `li-*` elements (cards/photos/flash/
  vignette) can bleed into the bottom strip — an unfinished request was to
  clip the top (480px) and show the team name in BOTH bottom blue panels
  (left + right) with a cleaner layout, and to fix the left name clipping
  (`#li-name span` has `translateY(.12em)` that clips 2-row names). Not done.

## Master checklist — adding any new feature (this is a moving target — use this every time, don't rely on memory)

This project is under continuous, incremental development across
`Fullscreen.html`, `LowerThirds.html` ("Lower Thirds"), and `Draft.html`. Every miss
below has actually shipped at least once and cost a real round trip to
diagnose, because each one is **silent** — no error, no crash, just a
button/preview/copy-icon that quietly does nothing or a "Showing"
indicator that's permanently wrong. Work through the checklist for
whichever file you're extending; don't skip steps because "it's a small
feature" — the small features are exactly the ones where a skipped step
goes unnoticed longest.

### A. New `Fullscreen.html` scene (full-screen, shares the `activeFeature` slot)

1. Copy the structure of an existing scene closest to what you need (MVP
   Scene is the most fully-featured reference) rather than starting blank.
2. CSS: `#foo-page` container + one absolutely-positioned rule per element,
   each with its own id/class — no shared wrapper unless intentional (see
   "The #1 rule" above).
3. HTML: the container div and its children, wired to the CSS above.
4. JS: fetch function → apply function (sets every element's
   src/textContent, calls fit-to-box helpers) → `showFooScene`/
   `hideFooScene` following the two-class transition pattern (see "Scene
   architecture" above).
5. **Background loop** — decide which shared background, if any, this
   scene plays underneath itself. There is no more per-scene
   background-*file* swap (`SCENE_VIDEO_SRC`/`showSceneVideo` — despite
   still being described that way in "Video-heavy overlays" below, which
   documents the *history*, not the current mechanism, see the note at
   the top of that section) — today it's one of:
   - The plain shared idle loop — `showBgVideo()`/`hideBgVideo()`, which
     just toggle play-state on the one `#bg-video` element. Use this
     unless one of the next two applies.
   - The shared **rank-header family**'s own separate loop —
     `rnkShowBgVideo()`/`rnkHideBgVideo()` (`#rnk-bg-video`) — use this
     if (and only if) the scene also joins `RANK_FEATURES`, next step.
   - Neither, if the scene has its own full-bleed art (like `richguy`).
6. **Shared rank header — check this BEFORE step 7.** If the user asks for
   a new scene "with a header" (or it's conceptually a sibling of Overall
   Ranking / Map Ranking / Group Ranking / Map Rotation / Tournament
   Schedule / Prize Pool — a standings/scoreboard-style full page, not a
   one-off postgame highlight), they almost always mean **reuse the
   existing shared header**, not build a new page-local title element.
   Symptom of getting this wrong: a from-scratch `#foo-title` div that
   has to be ripped out and rewired later (this happened building "Post
   Qualified" — cost a full extra round trip). Concretely, reusing it
   means:
   - Add the feature's internal name to `RANK_FEATURES` in
     `transitionToImpl` (do **NOT** also add it to `POST_FEATURES` —
     these are two different, mutually-exclusive branches; a feature
     picks exactly one family). Joining `RANK_FEATURES` alone makes
     Matchboard/Middleboard hide automatically (the non-Post `else`
     branch already does this — don't special-case boards yourself) and
     makes `duringRankTransition` true when switching between any two
     `RANK_FEATURES` scenes, which is what skips re-fading the header.
   - In the show function, call `rnkShowHeader('Your Label Here')`
     (the string that appears in the header's big ranking-label slot) —
     and `rnkShowBgVideo()` if step 5 said to.
   - In the hide function, copy Prize Pool's
     (`showPrizePoolScene`/`hidePrizePoolScene`) exactly — it's the
     smallest complete reference: guard the header hide behind
     `duringRankTransition` (`const headerP = duringRankTransition ?
     Promise.resolve() : rnkHideHeader();`) and await it alongside the
     page's own fade via `Promise.all([...])`, and call
     `rnkHideBgVideo()` if you used the rank background loop.
   - Server route (`routes/overlay.js`): don't touch
     `state.fullscreenScene.matchboard`/`middleboard` at all — unlike a
     `POST_FEATURES` route, `transitionToImpl`'s `RANK_FEATURES`/`else`
     branch already hides both client-side and reports it via
     `syncBoard(..., false)`. Map Rotation's or Prize Pool's route is the
     reference shape (just `activeFeature` + the feature's own SSE
     event).
   - The shared header itself (`#rnk-header`, logo, title, sponsor box)
     is never touched by your new scene's own CSS/HTML/Edit-tab entries
     — it already has its own (`RNK_HEADER_DEFAULTS`/`RNK_HEADER_ELEMENTS`
     in `dashboard.html`). Your scene's page starts its own content
     around `top: 267px` to sit below the header's 191px height.
   - Only skip all of this and build a bespoke page-local title (like
     MVP Highlights' `#hl-title`) when the scene genuinely is a one-off
     that doesn't belong with the ranking family — check which one the
     user means before assuming.
7. **Post-family boards** — if this is instead a Post-style scene (not
   the rank-header family above) meant to sit alongside Matchboard/
   Middleboard/Playerboard, add its key to `POST_FEATURES` in
   `transitionToImpl` and decide what it does to middle/player board
   (most Post scenes show both — the `else` branch; a few like
   `post4key`/`consolidated_post` special-case this — check whether
   yours needs a special case too, don't assume the default fits). A
   scene that joined `RANK_FEATURES` in the previous step skips this
   entirely — it already goes through the boards-hiding `else` branch.
8. Dashboard Edit tab: add `FOO_DEFAULTS`, `FOO_ELEMENTS`, register in
   `EDIT_CONFIGS`.
9. Local debug card in `Fullscreen.html` (optional, for testing while you
   build — see "Adding a local debug SHOW/HIDE/PREVIEW card" above).
10. Live control wiring (needed for the real dashboard to trigger it
   remotely — see "Live control (SSE)" above): server show/hide routes in
   `routes/overlay.js` → SSE listener in `connectSSE()` → line in
   `hideActiveFeature()` → line in `restoreScene()` → button entry in
   `dashboard.html`'s `OVERLAYS[...].features` → line in
   `FULLSCREEN_ACTIVE_FEATURE_MAP`. All six must use the exact same feature-key
   string. **The last one is the one that gets forgotten** — everything
   still shows/hides fine without it, only the Control-tab "Showing"
   indicator is silently wrong.
11. **Preview** — add a branch to `Fullscreen.html`'s `window.previewTrigger`
    for the SAME event name used in step 10's `connectSSE()` listener
    (verify it's the same string — see "Control-tab Preview" above for
    why the external route name and the internal `activeFeature` name
    often differ, e.g. `post_stats` vs `stats`). This is the single most
    commonly forgotten step of this whole checklist — Credit Reel, Post
    Stats, Consolidated Post, and Consolidated Post 2 all shipped with
    working real Show/Hide but a completely silent Preview button.
    **Everything else Preview-related is automatic** once step 10's
    `dashboard.html` feature entry exists with `show`/`hide` — the
    "◈ Preview" button, the show/hide copy-route buttons, and the
    Showing/Hidden toggle all come from the SAME `ov.features`/`feat`
    entry via `dashboard.html`'s generic renderer. Do not hand-write any
    of those; if one is missing, the feature entry is malformed, not
    missing a manual step.
12. New named SSE event → add it to `KNOWN_EVENTS` in
    `html/js/overlay-shared-worker.js` AND bump `OVERLAY_WORKER_VERSION`
    in `html/js/overlay-sse-shim.js` in the same change (see "Dashboard
    architecture" above). Skip the version bump and any tab/OBS
    browser-source already open keeps talking to the old worker forever,
    no matter how many times it's refreshed.
13. Sanity-check before calling it done: grep every id/class used in the new
    `FOO_ELEMENTS`/`FOO_DEFAULTS` against the actual `Fullscreen.html` markup —
    a mismatch is silent (no error, the Edit row just does nothing). Same
    goes for the feature-key string across all wiring spots in steps 10–11.
14. Validate JS syntax on every file you touched (a fresh `<script>` block
    that fails to parse breaks the whole page):
    ```
    node -e "
    const fs=require('fs');
    for (const f of ['html/Fullscreen.html','html/dashboard.html']) {
      const src = fs.readFileSync(f,'utf8');
      [...src.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
        .forEach((m,i) => { try { new Function(m[1]); }
          catch(e){ console.log(f, i, e.message); } });
    }"
    ```
15. Verify live (see "Verifying changes with a real browser" above) —
    not just via `curl`, which only proves a route exists:
    - Click the real Control-tab toggle/Show button and confirm a
      *separate* tab/instance picks up the change over SSE.
    - Click "◈ Preview" and confirm the SAME scene shows **only** in the
      preview iframe, and confirm the real broadcast state (`curl
      /overlay/fullscreen-scene`) did NOT change as a result.
    - If the scene touches boards (step 7), confirm the board copy of
      "shown" actually reflects reality afterward
      (`curl /overlay/fullscreen-scene`) even after switching to a *different*
      scene — this is exactly the class of bug `syncBoard()` exists to
      prevent, and a new special-cased board branch is a new place it
      can be missed.
    - Click each copy-route button and confirm the copied text is the
      URL you expect.

### B. New `LowerThirds.html` tag ("Lower Thirds" — independent, no `activeFeature` slot)

Tags don't share `Fullscreen.html`'s mutual exclusion, so most use the
simpler **checkOverlays pattern** (see that section above) rather than
the 6-layer SSE wiring:

1. HTML/CSS for the tag, same "every element independently editable" rule.
2. Server: one boolean in `state.checkOverlays`, `GET /overlay/<key>/show`
   and `/hide` routes broadcasting a named SSE event.
3. Client listener in `LowerThirds.html` toggling a CSS class/animation.
4. Dashboard: add `{ name, key }` to the overlay's `checkToggles` array —
   this alone generates the toggle button and both copy-route buttons.
5. **If the tag needs its own real Show/Hide buttons instead of a single
   toggle** (because, like `mapselecttag`, repeated "Show" clicks do
   something other than a plain on/off — e.g. reveal one more item each
   time), use the plain `show`/`hide` fields on the `OVERLAYS` entry
   instead of `checkToggles`, plus a `mapSelectTagStatus`-style read-only
   pill if you need to show *what* state it's in beyond shown/hidden.
6. **Preview** — `LowerThirds.html` has its own separate `window.previewTrigger`
   (only handles `mapselecttag` today). Add a branch for your new tag's
   event name, and set `previewButton: true` on its `OVERLAYS` entry if
   you want a "◈ Preview" button at all (optional for tags — many don't
   need cross-tab preview since they're small and quick to check live).
   **`LowerThirds.html` has no preview-mode isolation flag at all** (unlike
   `Fullscreen.html`'s `isPreviewFrame` / `Draft.html`'s `PREVIEW_ONLY`) — if
   your new tag's show/hide logic does anything beyond local DOM/CSS
   changes (a `fetch()`, writing shared state, anything like
   `syncBoard()`), it WILL leak into real broadcast state when previewed
   unless you add that same guard yourself. Purely-local tags don't need
   it.
7. Syntax-check + live-verify exactly as in section A, steps 14–15.

### C. New `Draft.html`-style single whole-scene toggle

For a standalone on/off panel that isn't part of a "family" (like
`draft`, `draftindex`, or Draft.html's own `draftrecap` panel):

1. Server: a bespoke boolean (`state.draftActive`-style) or a
   `state.checkOverlays` entry — either works, see "Simpler show/hide"
   above for when to use which.
2. `GET /overlay/<key>/show` / `/hide` routes + a `GET /overlay/<key>-state`
   restore-on-load route if using the bespoke-boolean style.
3. Dashboard: plain `show`/`hide` fields on the `OVERLAYS` entry
   (`toggleShowHide: true` if you want the single SHOWING/HIDDEN pill
   instead of two separate buttons — see Draft Overlay's entry for the
   pattern, including its own `draftShowState`/`applyDraftShowBtn` cache
   and dedicated `dashboardSSE` listener, since a bespoke boolean isn't
   part of the flat `checkOverlays` map the generic `toggleCheckOverlay`
   loop already handles).
4. **If the page is heavy enough that having it live in vMix AND loaded
   in the Control-tab preview iframe simultaneously would double GPU
   load** (lots of concurrent video/canvas work — this was Draft.html's
   whole reason for existing as a special case), use
   `deferredPreview: true` instead of the normal always-loaded preview
   iframe (see "Control-tab Preview" above) — the iframe stays at
   `about:blank` until "◈ Preview" is explicitly pressed. Add
   `window.previewTrigger` AND the `PREVIEW_ONLY` guard (skip reacting to
   real SSE, skip the restore-on-load fetch) to the page itself — without
   both, a `deferredPreview` iframe will either do nothing when
   previewed, or silently mirror real broadcast state the moment it
   loads.
5. Syntax-check + live-verify exactly as in section A, steps 14–15,
   including confirming the iframe genuinely goes back to `about:blank`
   (not just visually hidden) when Preview is toggled off, if you used
   `deferredPreview`.

### D. New `ingame.html` feature

First decide which of the two shapes it is (see the
"`ingame.html`" section above — a persistent on/off panel vs. an
automatic per-player reactive effect; they use completely different
checklists, and guessing wrong wastes the whole implementation):

- **Persistent panel** → it's the checkOverlays pattern, same as section
  A/B above, plus this file's `icBuildPanel`/`icAnimateIn`-style naming
  convention and (if it's a side-\*-check) the shared `sidecheck` event.
- **Automatic reactive effect** → the 7-step checklist in the
  "`ingame.html`" section above (arm/disarm toggle → detection
  logic in `overlay-debug.js`'s poll handler → the `triggerYourFeature`
  build/cleanup/safety-timeout shape → wiring into `isAnyPlaying`/
  `playNextQueued` → debug bar → `iframeTest` dispatch branch → verify
  from a real poll tick, not just the debug button).

In both cases: syntax-check + live-verify as in section A, steps 14–15.

## Verifying changes with a real browser, without a Playwright/puppeteer dependency

Headless Microsoft Edge (Chromium-based, already installed on this
Mac) driven over raw Chrome DevTools Protocol works well for this and
needs no new dependency — modern Node has native `fetch`/`WebSocket`:
```
"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
  --headless=new --remote-debugging-port=9222 \
  --user-data-dir=/path/to/scratch/profile --autoplay-policy=no-user-gesture-required about:blank &
```
Then from Node: `fetch('http://localhost:9222/json')` to get the page
target's `webSocketDebuggerUrl`, open a `WebSocket` to it, and send
`Page.navigate`/`Runtime.evaluate` commands. This was used repeatedly
this session to drive real interactions (click a real button, wait,
read DOM/JS state back) against the actual running dev server —
far more reliable than reasoning about timing from reading code alone,
and it's what caught the `showSceneVideo` ordering bug and the iframe
`about:blank` vs `''` bug, neither of which was obvious from the code.
`--headless=new` plus `--virtual-time-budget=N` (with `--dump-dom`) works
for short synchronous checks; for anything involving real video
playback or `setTimeout`-paced async work, use a real long-lived
process (`run_in_background`) and real `sleep`s instead — virtual time
does not advance video decode/playback consistently, which produces
confusing false negatives that look like a real bug.

**Never let a test touch real state that a live show depends on
without restoring it.** `state.fullscreenScene`/`state.checkOverlays`/
`state.draftActive`/`api_mode.json`/the 9 `*_api_url.json` files are all
real, shared, persistent server state — hitting their real routes from
a test is fine (often necessary — see the Preview section's `syncBoard`
example, which could only be caught this way), but capture the
pre-test value first and restore it after (`curl .../fs/hide` to fully
reset `Fullscreen.html`'s scene state is the fastest full reset). Prefer an
isolated harness when the code under test doesn't strictly need the
real server: extract the actual `<script>` content from the real file
(`fs.readFileSync` + regex, not hand-retyped) into a scratch HTML page,
append one line exposing whatever internal functions/state the test
needs (`window.__test = {...}`), and drive it directly — this exercises
the literal shipped code with zero risk to shared state. `node --check
file.js` (parse-only, no execution) is safer than `node -e
"require(...)"` for a quick syntax check of a `lib/`/`routes/` file
that starts intervals/pollers at require-time (e.g. `lib/pollers.js`) —
`require`-ing it for real hangs the process on those timers.
