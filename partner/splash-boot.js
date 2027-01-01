/* Runs before first paint: hide the inline splash instantly when
   it was already seen this session or reduced motion is on, so
   it never flashes. Otherwise the inline splash in index.html
   is the first thing painted on app open. */
(function(){try{
 if(window.matchMedia('(prefers-reduced-motion: reduce)').matches||sessionStorage.getItem('hgp_partner_splash')==='1'){
  document.documentElement.classList.add('splash-off');
 }
}catch(e){}})();
