/* Runs before first paint: hide the inline splash instantly when
   it was already seen this session or reduced motion is on, so
   it never flashes. Otherwise the inline splash in index.html
   is the first thing painted on app open. */
(function(){try{
 /* Light is the default; only a saved dark choice applies, before paint. */
 var partnerTheme=
  localStorage.getItem('mudizo-partner-theme')==='dark'?'dark':'light';
 document.documentElement.dataset.theme=partnerTheme;
 document.documentElement.style.colorScheme=partnerTheme;
 var themeMeta=document.querySelector('meta[name="theme-color"]');
 if(themeMeta)themeMeta.setAttribute('content',
  partnerTheme==='dark'?'#12100c':'#000000');
 if(window.matchMedia('(prefers-reduced-motion: reduce)').matches||sessionStorage.getItem('hgp_partner_splash')==='1'){
  document.documentElement.classList.add('splash-off');
 }
}catch(e){}})();
