/* Runs before first paint:
   - reduced motion, or splash already seen this session: hide it
     instantly so it never flashes;
   - splash seen on a previous visit (cached): mark it so the
     inline CSS + script.js keep the whole show within 500ms;
   - first ever visit: the full quiet premium splash in index.html
     is the first thing painted on app open. */
(function () {
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        sessionStorage.getItem('hgp_splash_seen') === '1') {
      document.documentElement.classList.add('splash-off');
    } else if (localStorage.getItem('hgp_splash_cached') === '1') {
      document.documentElement.classList.add('splash-cached');
    }
  } catch (e) { /* storage blocked: full splash, still skippable */ }
})();
