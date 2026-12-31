/* The question and message boxes of the dashboard and its tab pages, instead of the browser's own grey ones.
     gfxConfirm('Title?\n\nDetails', { tag, ok, cancel, danger, from, to })  -> Promise<true|false>
     gfxCopyBox('Copy this link:', url)     a link that could not be copied by itself
     alert('...')                           same look, does not stop the page
   A tab page inside the dashboard shows its box on the dashboard itself. Escape or a click outside = Cancel. */
(function () {
  var host = null;
  try { if (window.parent !== window && window.parent.gfxConfirm) host = window.parent; } catch (e) {}
  if (host) {
    window.gfxConfirm = function (t, o) { return host.gfxConfirm(t, o); };
    window.gfxCopyBox = function (t, u) { return host.gfxCopyBox(t, u); };
    window.alert = function (t) { host.alert(t); };
    return;
  }
  var CSS = "@font-face{font-family:'COD';src:url('/fonts/RefrigeratorDeluxe-Bold.otf') format('opentype');font-weight:700;font-display:swap}@font-face{font-family:'COD';src:url('/fonts/RefrigeratorDeluxe-Heavy.otf') format('opentype');font-weight:900;font-display:swap}"
    + "dialog.gfxd{--c:#ffc420;margin:auto;padding:0;border:0;width:min(480px,92vw);max-height:90vh;background:none;color:#eceef0;font:14px/1.5 'GSans','General Sans','Segoe UI',system-ui,sans-serif;filter:drop-shadow(0 24px 50px rgba(0,0,0,.75))}"
    + "dialog.gfxd.danger{--c:#e8283a}dialog.gfxd::backdrop{background:rgba(5,6,8,.74)}"
    + ".gfxd-in{position:relative;padding:24px 26px 22px;background:linear-gradient(160deg,#20252b,#14171b 62%);border-top:4px solid var(--c);clip-path:polygon(0 0,100% 0,100% calc(100% - 20px),calc(100% - 20px) 100%,0 100%)}"
    + ".gfxd-tag{display:flex;align-items:center;gap:9px;margin:0 0 9px;color:var(--c);font:700 15px/1 'COD','Arial Narrow',sans-serif;letter-spacing:.8px;text-transform:uppercase}.gfxd.danger .gfxd-tag{color:#ff7480}.gfxd-tag::before{content:'';width:5px;height:15px;background:var(--c);transform:skewX(-14deg)}"
    + ".gfxd h2{margin:0;color:#fff;font:900 28px/1.1 'COD','Arial Narrow',sans-serif;letter-spacing:.3px;overflow-wrap:anywhere}.gfxd p{margin:12px 0 0;color:#b6bdc5;white-space:pre-line;overflow-wrap:anywhere}"
    + ".gfxd-swap{display:flex;align-items:center;gap:12px;margin-top:16px;font:700 20px/1 'COD','Arial Narrow',sans-serif;text-transform:uppercase}.gfxd-swap span{flex:1;padding:12px 8px;text-align:center;background:#0c0e11;color:#929aa3;clip-path:polygon(10px 0,100% 0,calc(100% - 10px) 100%,0 100%)}.gfxd-swap span:last-child{background:var(--c);color:#15120a}.gfxd-swap i{font-style:normal;color:var(--c)}"
    + ".gfxd input{width:100%;height:38px;margin-top:14px;padding:0 11px;border:1px solid #343a41;border-radius:0;background:#0c0e11;color:#fff;font:inherit;box-sizing:border-box}"
    + ".gfxd-btns{display:flex;gap:10px;justify-content:flex-end;margin-top:22px}.gfxd-btns button{min-width:118px;height:42px;padding:0 20px;border:0;border-radius:0!important;font:700 18px/1 'COD','Arial Narrow',sans-serif;letter-spacing:.5px;text-transform:uppercase;cursor:pointer;background:#2c3238;color:#e6e9ec;clip-path:polygon(0 0,100% 0,100% calc(100% - 8px),calc(100% - 8px) 100%,0 100%)}.gfxd-btns button:hover{background:#3b434b}.gfxd-btns .ok{background:var(--c);color:#15120a}.gfxd.danger .gfxd-btns .ok{color:#fff}.gfxd-btns .ok:hover{background:var(--c);filter:brightness(1.13)}"
    + ".gfxd-btns button:focus-visible{outline:3px solid #fff;outline-offset:-5px}.gfxd-btns .ok:focus-visible{outline-color:#15120a}.gfxd.danger .gfxd-btns .ok:focus-visible{outline-color:#fff}"
    + "@media (prefers-reduced-motion:no-preference){dialog.gfxd[open]{animation:gfxd .17s ease-out}@keyframes gfxd{from{opacity:0;transform:translateY(14px)}}}";
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }
  function box(text, o, kind) {
    if (!document.getElementById('gfxd-css')) { var st = el('style', '', CSS); st.id = 'gfxd-css'; document.head.appendChild(st); }
    return new Promise(function (done) {
      var p = String(text == null ? '' : text).split(/\n\n+/), title = p.shift(), more = p.join('\n\n');
      if (!more && title.length > 60) { var m = /^(.{4,64}?[?.!])\s+(.+)$/.exec(title); if (m) { title = m[1]; more = m[2]; } }
      var d = el('dialog', 'gfxd' + (o.danger ? ' danger' : '')), b = el('div', 'gfxd-in'), row = el('div', 'gfxd-btns'), at = Date.now(), ans = false;
      d.setAttribute('role', 'alertdialog'); d.setAttribute('aria-label', title);
      b.appendChild(el('div', 'gfxd-tag', o.tag || (kind === 'ask' ? 'Confirm' : kind === 'copy' ? 'Copy' : 'Notice'))); b.appendChild(el('h2', '', title));
      if (o.from && o.to) { var s = el('div', 'gfxd-swap'); s.appendChild(el('span', '', o.from)); s.appendChild(el('i', '', '›››')); s.appendChild(el('span', '', o.to)); b.appendChild(s); }
      if (more) b.appendChild(el('p', '', more));
      if (kind === 'copy') { var i = el('input'); i.readOnly = true; i.value = o.url; i.setAttribute('aria-label', title); i.onfocus = function () { i.select(); }; b.appendChild(i); }
      var ok = el('button', 'ok', o.ok || 'OK'), no = null;
      if (kind === 'ask') { no = el('button', 'no', o.cancel || 'Cancel'); no.type = 'button'; no.onclick = function () { d.close(); }; row.appendChild(no); }
      ok.type = 'button'; ok.onclick = function () { ans = true; d.close(); }; row.appendChild(ok); b.appendChild(row); d.appendChild(b);
      /* the second click of a double click on the button that opened this must not answer it */
      d.addEventListener('click', function (e) { if (e.target === d && Date.now() - at > 450) d.close(); });
      d.addEventListener('mousedown', function (e) { if (!/^(INPUT|BUTTON)$/.test(e.target.tagName)) e.preventDefault(); }); /* keeps Enter on the button */
      row.addEventListener('click', function (e) { if (Date.now() - at < 250 && e.detail) { e.stopPropagation(); e.preventDefault(); } }, true);
      d.addEventListener('close', function () { d.remove(); done(ans); });
      document.body.appendChild(d); d.showModal();
      (kind === 'copy' ? i : o.danger && no ? no : ok).focus();
    });
  }
  window.gfxConfirm = function (t, o) { return box(t, o || {}, 'ask'); };
  window.gfxCopyBox = function (t, u) { return box(t, { url: u, ok: 'Close' }, 'copy'); };
  window.alert = function (t) { box(t, {}, 'say'); };
})();
