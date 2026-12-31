/* For dashboard tab pages that only read. While the tab is closed its iframe is not laid out: the page's timers skip their turn,
   and run once right away when the tab is opened again. Not for pages that work in the background (Dynamic's auto head to
   head, SS Animator, L3, Match Board). Loaded first in the page's <head>. */
(function () {
  if (window.parent === window) return;
  var real = window.setInterval, jobs = [], was = true;
  /* not innerWidth: a frame keeps its old width when its tab closes */
  function open() { try { return window.frameElement.offsetWidth > 0; } catch (e) { return true; } }
  window.setInterval = function (fn, ms) {
    var args = [].slice.call(arguments, 2), job = typeof fn === 'function' ? function () { fn.apply(null, args); } : null;
    if (!job) return real.apply(window, arguments);
    jobs.push(job);
    return real(function () { if (open()) job(); }, ms);
  };
  real(function () {
    var on = open();
    if (on && !was) jobs.forEach(function (j) { try { j(); } catch (e) {} });
    was = on;
  }, 250);
})();
