'use strict';
/* =========================================================
  MUDIZO — CUSTOMER site (live Supabase backend)
  Customers only: discover studios (guest) + book slots after a
  small Google-login verification; the mobile number is saved
  once on the account and locked to it (change once / 30 days).
  Studios/services/barbers/reviews load from Supabase; booking uses
  the create_booking RPC so double-booking is impossible. If the
  backend cannot be reached, embedded demo data is shown instead
  (with a small demo-mode note) so the page never breaks.
========================================================= */


/* ---------- Splash intro (once per session, skippable) ----------
  Inline in index.html so it paints first on app open; page init
  proceeds underneath it. Reduced-motion users never see it.
  Tap / click / any key skips instantly. CSS also auto-hides it
  (splashFailsafe) if anything here ever fails mid-flight. */
(function splashIntro() {
  try {
  const dropSplash = () => { const s = document.getElementById('appSplash'); if (s) s.remove(); };
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { dropSplash(); return; }
  try {
  if (sessionStorage.getItem('hgp_splash_seen') === '1') { dropSplash(); return; }
  sessionStorage.setItem('hgp_splash_seen', '1');
  try { localStorage.setItem('hgp_splash_cached', '1'); } catch (e2) { /* ignore */ }
  } catch (e) { /* privacy mode: splash still shows, just not remembered */ }
  /* Splash markup is inline in index.html (first paint on app open);
     splash-boot.js already hid it if seen/reduced-motion. */
  const el = document.getElementById('appSplash');
  if (!el || document.documentElement.classList.contains('splash-off')) { if (el) el.remove(); return; }
  /* Returning visit: brief flash only — dismissed at 300ms and
     fully removed by 480ms, inside the 500ms cached budget. */
  const cached = document.documentElement.classList.contains('splash-cached');

  let done = false;
  let leaveTimer = null;
  let removeTimer = null;
  const cleanup = () => {
  window.removeEventListener('pointerdown', onPointer, true);
  window.removeEventListener('keydown', onKey, true);
  };
  const remove = () => { cleanup(); if (el.parentNode) el.parentNode.removeChild(el); };
  const dismiss = (instant) => {
  if (done) return;
  done = true;
  clearTimeout(leaveTimer);
  cleanup();
  if (instant) { remove(); return; }
  el.classList.add('is-leaving'); /* pointer-events:none via CSS */
  removeTimer = setTimeout(remove, cached ? 180 : 480);
  };
  const onPointer = () => {
  /* Skip now, but swallow the click that follows this tap so it
  cannot land on a Book button hiding underneath the splash. */
  const swallow = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
  window.addEventListener('click', swallow, true);
  setTimeout(() => window.removeEventListener('click', swallow, true), 400);
  dismiss(true);
  };
  const onKey = (ev) => {
  if (ev.key === 'Enter' || ev.key === ' ') ev.preventDefault();
  dismiss(true);
  };
  window.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('keydown', onKey, true);
  /* First visit: ~1.8s quiet premium show + exit fade, then gone.
     Cached visit: 300ms show + 180ms fade (<= 500ms total). */
  leaveTimer = setTimeout(() => dismiss(false), cached ? 300 : 1800);
  } catch (e) { /* splash is decoration — never break the page for it */ }
})();

/* ---------- Demo data ---------- */
const IMG = (id, w = 1200) => `https://images.unsplash.com/photo-${id}?q=85&w=${w}&auto=format&fit=crop`;
/* Request the right resolution per display size (Unsplash CDN only;
   partner-uploaded Supabase photos pass through untouched). */
const imgAt = (url, w) => { try { const u = new URL(url); if (u.hostname !== 'images.unsplash.com') return url; u.searchParams.set('w', w); u.searchParams.set('q', '85'); u.searchParams.set('auto', 'format'); u.searchParams.set('fit', 'crop'); return u.href; } catch (e) { return url; } };
const imgSrcset = (url, widths) => widths.map(w => `${imgAt(url, w)} ${w}w`).join(', ');
const FACE = (n) => `https://randomuser.me/api/portraits/men/${n}.jpg`;

const SERVICE_CATALOG = {
  'classic': { name: 'Classic Haircut', desc: 'Timeless scissor & clipper cut, tailored to your face.', duration: 30 },
  'premium': { name: 'Premium Haircut', desc: 'Precision fade or design cut with wash & styling.', duration: 45 },
  'beard': { name: 'Beard Trim', desc: 'Sharp shaping and line-up with hot towel prep.', duration: 20 },
  'combo': { name: 'Hair + Beard', desc: 'Most popular combo — full haircut and beard grooming.', duration: 45 },
  'styling': { name: 'Hair Styling', desc: 'Wash, blow-dry and styling with premium products.', duration: 25 },
  'kids': { name: 'Kids Haircut', desc: 'Gentle, patient cuts for ages 12 and under.', duration: 25 },
  'massage': { name: 'Head Massage', desc: 'Relaxing scalp massage with warm oils.', duration: 30 },
  'facial': { name: 'Facial & Cleanup', desc: 'Deep cleanse, scrub and glow facial.', duration: 40 },
  'colour': { name: 'Hair Colour', desc: 'Global colour or highlights with ammonia-free colour.', duration: 60 },
  'royal': { name: 'Royal Grooming', desc: 'Haircut, beard, hot towel shave, facial & styling.', duration: 75 }
};
const svc = (id, price) => ({ id, price,...SERVICE_CATALOG[id] });

const DEMO_STUDIOS = [
  {
  id: 'hari-flagship', name: 'Race Course Grooming Co.', area: 'Race Course', city: 'Coimbatore',
  address: '45, Race Course Road, Near Brookefields Mall, Coimbatore 641018',
  rating: 4.9, reviews: 1284, distanceKm: 1.2, latitude: 11.005, longitude: 76.975,
  offer: '20% OFF first booking', openHour: 10, closeHour: 21, hoursLabel: '10 AM – 9 PM · All days',
  tags: ['Premium', 'Skin fade', 'Hot towel shave'],
  photo: IMG('1622286342621-4bd786c2447c'),
  gallery: [IMG('1503951914875-452162b0f3f1', 1000), IMG('1585747860715-2ba37e788b70', 1000), IMG('1605497788044-5a32c7078486', 1000)],
  about: 'Our flagship premium grooming lounge — precision cuts, classic hot-towel shaves and modern styling with old-school craftsmanship.',
  services: [svc('classic', 250), svc('premium', 450), svc('beard', 150), svc('combo', 350), svc('styling', 200), svc('massage', 300), svc('royal', 799)],
  barbers: [
  { id: 'hari', name: 'Arun', role: 'Founder & Master Barber', exp: '12+ yrs', rating: 5.0, img: FACE(32) },
  { id: 'rohan', name: 'Rohan', role: 'Senior Barber', exp: '9+ yrs', rating: 4.9, img: FACE(45) },
  { id: 'karan', name: 'Karan', role: 'Style Specialist', exp: '7+ yrs', rating: 4.8, img: FACE(12) }
  ],
  reviewsList: [
  { name: 'Vikram S.', rating: 5, text: 'Best fade in Coimbatore. Booked online, zero waiting.' },
  { name: 'Aman G.', rating: 5, text: 'Clean, professional, exactly the cut I asked for.' }
  ]
  },
  {
  id: 'royal-cuts', name: 'Royal Cuts Studio', area: 'RS Puram', city: 'Coimbatore',
  address: '12, DB Road, RS Puram, Coimbatore 641002',
  rating: 4.8, reviews: 862, distanceKm: 2.4, latitude: 11.008, longitude: 76.949,
  offer: 'Flat ₹100 OFF above ₹499', openHour: 9, closeHour: 21, hoursLabel: '9 AM – 9 PM · All days',
  tags: ['Hair colour', 'Beard design', 'Family friendly'],
  photo: IMG('1585747860715-2ba37e788b70'),
  gallery: [IMG('1605497788044-5a32c7078486', 1000), IMG('1596728325488-58c87691e9af', 1000), IMG('1503951914875-452162b0f3f1', 1000)],
  about: 'A neighbourhood favourite in RS Puram for sharp cuts, beard design and hair colour, with a relaxed premium vibe.',
  services: [svc('classic', 220), svc('premium', 399), svc('beard', 130), svc('combo', 320), svc('colour', 699), svc('kids', 180)],
  barbers: [
  { id: 'deepak', name: 'Deepak', role: 'Master Barber', exp: '10+ yrs', rating: 4.9, img: FACE(22) },
  { id: 'suresh', name: 'Suresh', role: 'Colour Expert', exp: '6+ yrs', rating: 4.7, img: FACE(67) }
  ],
  reviewsList: [
  { name: 'Nikhil J.', rating: 5, text: 'Great colour work and honest pricing.' },
  { name: 'Rahul K.', rating: 4, text: 'Consistent quality every visit.' }
  ]
  },
  {
  id: 'fade-factory', name: 'The Fade Factory', area: 'Peelamedu', city: 'Coimbatore',
  address: '88, Avinashi Road, Peelamedu, Coimbatore 641004',
  rating: 4.7, reviews: 640, distanceKm: 3.8, latitude: 11.026, longitude: 77.001,
  offer: 'Student offer 15% OFF', openHour: 10, closeHour: 22, hoursLabel: '10 AM – 10 PM · All days',
  tags: ['Skin fade', 'Trending styles', 'Student friendly'],
  photo: IMG('1503951914875-452162b0f3f1'),
  gallery: [IMG('1622286342621-4bd786c2447c', 1000), IMG('1585747860715-2ba37e788b70', 1000), IMG('1605497788044-5a32c7078486', 1000)],
  about: 'Fade specialists loved by students and young professionals. Trendy cuts, quick service, honest prices.',
  services: [svc('classic', 180), svc('premium', 320), svc('beard', 120), svc('combo', 280), svc('styling', 180)],
  barbers: [
  { id: 'arun', name: 'Arun', role: 'Fade Specialist', exp: '8+ yrs', rating: 4.9, img: FACE(51) },
  { id: 'vijay', name: 'Vijay', role: 'Barber', exp: '5+ yrs', rating: 4.6, img: FACE(78) }
  ],
  reviewsList: [
  { name: 'Sameer K.', rating: 5, text: 'Sharpest skin fade I have had in the city.' },
  { name: 'Pranav M.', rating: 4, text: 'Busy on weekends — book a slot first.' }
  ]
  },
  {
  id: 'gentlemans-den', name: "Gentleman's Den", area: 'Saibaba Colony', city: 'Coimbatore',
  address: '5, NSR Road, Saibaba Colony, Coimbatore 641011',
  rating: 4.9, reviews: 431, distanceKm: 4.5, latitude: 11.026, longitude: 76.944,
  offer: 'Free head massage on Royal', openHour: 10, closeHour: 20, hoursLabel: '10 AM – 8 PM · Tue closed', weeklyOff: 'tuesday',
  tags: ['Premium', 'Hot towel shave', 'Quiet & calm'],
  photo: IMG('1605497788044-5a32c7078486'),
  gallery: [IMG('1585747860715-2ba37e788b70', 1000), IMG('1622286342621-4bd786c2447c', 1000), IMG('1596728325488-58c87691e9af', 1000)],
  about: 'A calm, classic barbershop experience — hot towel rituals, straight-razor shaves and unhurried craftsmanship.',
  services: [svc('classic', 300), svc('premium', 500), svc('beard', 200), svc('facial', 550), svc('royal', 899)],
  barbers: [
  { id: 'mohan', name: 'Mohan', role: 'Master Barber', exp: '15+ yrs', rating: 5.0, img: FACE(85) },
  { id: 'raj', name: 'Raj', role: 'Senior Barber', exp: '9+ yrs', rating: 4.8, img: FACE(41) }
  ],
  reviewsList: [
  { name: 'Karthik R.', rating: 5, text: 'The hot towel shave feels like a five-star spa.' },
  { name: 'Dinesh P.', rating: 5, text: 'Worth every rupee. My monthly ritual now.' }
  ]
  },
  {
  id: 'urban-edge', name: 'Urban Edge Grooming', area: 'Gandhipuram', city: 'Coimbatore',
  address: '210, Cross Cut Road, Gandhipuram, Coimbatore 641012',
  rating: 4.6, reviews: 918, distanceKm: 2.9, latitude: 11.017, longitude: 76.967,
  offer: 'Combo from ₹299', openHour: 9, closeHour: 22, hoursLabel: '9 AM – 10 PM · All days',
  tags: ['Budget friendly', 'Quick service', 'Walk-ins'],
  photo: IMG('1585747860715-2ba37e788b70'),
  gallery: [IMG('1503951914875-452162b0f3f1', 1000), IMG('1605497788044-5a32c7078486', 1000), IMG('1585747860715-2ba37e788b70', 1000)],
  about: 'Fast, affordable, reliable grooming in the heart of Gandhipuram. In and out in 30 minutes, looking sharp.',
  services: [svc('classic', 150), svc('premium', 280), svc('beard', 100), svc('combo', 230), svc('kids', 150), svc('massage', 250)],
  barbers: [
  { id: 'selva', name: 'Selva', role: 'Senior Barber', exp: '7+ yrs', rating: 4.7, img: FACE(18) },
  { id: 'mani', name: 'Mani', role: 'Barber', exp: '4+ yrs', rating: 4.5, img: FACE(29) },
  { id: 'kumar', name: 'Kumar', role: 'Barber', exp: '6+ yrs', rating: 4.6, img: FACE(53) }
  ],
  reviewsList: [
  { name: 'Ashwin T.', rating: 5, text: 'Best value in Gandhipuram, no waiting with booking.' },
  { name: 'Farhan A.', rating: 4, text: 'Good cut, great price.' }
  ]
  },
  {
  id: 'style-studio-9', name: 'Style Studio 9', area: 'Saravanampatti', city: 'Coimbatore',
  address: '14, Sathy Road, Saravanampatti, Coimbatore 641035',
  rating: 4.7, reviews: 356, distanceKm: 6.1, latitude: 11.078, longitude: 77.017,
  offer: '20% OFF facial', openHour: 10, closeHour: 21, hoursLabel: '10 AM – 9 PM · All days',
  tags: ['Facial', 'Hair spa', 'IT corridor'],
  photo: IMG('1605497788044-5a32c7078486'),
  gallery: [IMG('1622286342621-4bd786c2447c', 1000), IMG('1585747860715-2ba37e788b70', 1000), IMG('1621605815971-fbc98d665033', 1000)],
  about: 'Modern unisex-style grooming near the IT corridor — hair spa, facials and styling for busy professionals.',
  services: [svc('classic', 230), svc('premium', 420), svc('beard', 140), svc('facial', 499), svc('colour', 799), svc('massage', 350)],
  barbers: [
  { id: 'naveen', name: 'Naveen', role: 'Style Director', exp: '9+ yrs', rating: 4.8, img: FACE(36) },
  { id: 'gokul', name: 'Gokul', role: 'Barber', exp: '5+ yrs', rating: 4.6, img: FACE(62) }
  ],
  reviewsList: [
  { name: 'Varun H.', rating: 5, text: 'Facial + haircut combo is perfect before events.' },
  { name: 'Sanjay L.', rating: 4, text: 'Clean place, polite staff.' }
  ]
  },
  {
  id: 'classic-cuts', name: 'Classic Cuts', area: 'Vadavalli', city: 'Coimbatore',
  address: '3, Maruthamalai Road, Vadavalli, Coimbatore 641041',
  rating: 4.5, reviews: 289, distanceKm: 5.4, latitude: 11.009, longitude: 76.899,
  offer: 'Kids cut ₹149', openHour: 9, closeHour: 20, hoursLabel: '9 AM – 8 PM · All days',
  tags: ['Family friendly', 'Kids haircut', 'Classic cuts'],
  photo: IMG('1596728325488-58c87691e9af'),
  gallery: [IMG('1585747860715-2ba37e788b70', 1000), IMG('1503951914875-452162b0f3f1', 1000), IMG('1605497788044-5a32c7078486', 1000)],
  about: 'A trusted family barbershop in Vadavalli — patient with kids, precise with classic cuts, fair prices always.',
  services: [svc('classic', 170), svc('premium', 300), svc('beard', 110), svc('combo', 260), svc('kids', 149)],
  barbers: [
  { id: 'ramesh', name: 'Ramesh', role: 'Owner & Barber', exp: '14+ yrs', rating: 4.7, img: FACE(71) },
  { id: 'bala', name: 'Bala', role: 'Barber', exp: '6+ yrs', rating: 4.4, img: FACE(15) }
  ],
  reviewsList: [
  { name: 'Murugan V.', rating: 5, text: 'My son actually enjoys haircuts here now.' },
  { name: 'Elango S.', rating: 4, text: 'Simple, honest, good work.' }
  ]
  },
  {
  id: 'sharp-look', name: 'Sharp Look Studio', area: 'Singanallur', city: 'Coimbatore',
  address: '67, Trichy Road, Singanallur, Coimbatore 641005',
  rating: 4.6, reviews: 502, distanceKm: 4.9, latitude: 11.001, longitude: 77.026,
  offer: 'Hair + Beard ₹299', openHour: 10, closeHour: 21, hoursLabel: '10 AM – 9 PM · All days',
  tags: ['Beard design', 'Combo offers', 'Quick service'],
  photo: IMG('1621605815971-fbc98d665033'),
  gallery: [IMG('1585747860715-2ba37e788b70', 1000), IMG('1605497788044-5a32c7078486', 1000), IMG('1503951914875-452162b0f3f1', 1000)],
  about: 'Beard design and combo specialists on Trichy Road — sharp lines, sharp prices, sharp looks.',
  services: [svc('classic', 190), svc('premium', 350), svc('beard', 120), svc('combo', 299), svc('styling', 170), svc('facial', 450)],
  barbers: [
  { id: 'imran', name: 'Imran', role: 'Beard Specialist', exp: '8+ yrs', rating: 4.8, img: FACE(47) },
  { id: 'dhanush', name: 'Dhanush', role: 'Barber', exp: '5+ yrs', rating: 4.5, img: FACE(59) }
  ],
  reviewsList: [
  { name: 'Yusuf M.', rating: 5, text: 'Beard line-up is always perfect here.' },
  { name: 'Logesh N.', rating: 4, text: 'Combo offer is great value.' }
  ]
  }
];


const SLOT_TIMES = ['09:00','09:30','10:00','10:30','11:00','11:30','12:00','12:30','13:00','14:00','14:30','15:00','15:30','16:00','16:30','17:00','17:30','18:00','18:30','19:00','19:30','20:00','20:30','21:00','21:30'];
/* A studio only offers slots inside its own opening hours —
  no 8 PM booking at a studio that closes at 8 PM. */
const studioSlotTimes = (studio) => SLOT_TIMES.filter(t => {
  const h = Number(t.split(':')[0]) + Number(t.split(':')[1]) / 60;
  return h >= studio.openHour && h < studio.closeHour;
});

/* ---------- Store ----------
  Live data comes from Supabase (../shared/config.js). Browsing
  is guest-friendly; booking needs Google login. The account
  profile (name + locked mobile) lives in the database. This
  device only keeps legacy guest booking codes (code+mobile
  lookup for bookings made before verification existed). */
const LS = { customer: 'hgp_customer', myBookings: 'hgp_my_bookings' };
const SS_PENDING = 'hgp_pending_booking';
const readLS = (k, fb) => { try { const v = localStorage.getItem(k); return v? JSON.parse(v) : fb; } catch (e) { return fb; } };
const writeLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } };

const sb = (window.HGP_SUPABASE && window.supabase)
 ? window.supabase.createClient(window.HGP_SUPABASE.url, window.HGP_SUPABASE.publishableKey)
  : null;
DEMO_STUDIOS.forEach(s => { s.isDemo = true; });
let STUDIOS = DEMO_STUDIOS; // replaced by DB rows on load
let demoMode = true; // until Supabase data arrives
const getAllStudios = () => STUDIOS;
const findStudio = (id) => STUDIOS.find(s => s.id === id);
/* Legacy prefill only (name/mobile typed before verification
  existed) — used to prefill the one-time mobile form, never
  as proof of anything. */
const getCustomer = () => { const c = readLS(LS.customer, null); return (c && c.name && c.phone)? c : null; };
const saveCustomer = (c) => writeLS(LS.customer, c);
/* Legacy booking codes on this device: [{code, mobile, snapshot}] */
const getMyBookings = () => { const l = readLS(LS.myBookings, []); return Array.isArray(l)? l.filter(e => e && e.code) : []; };
const saveMyBookings = (list) => writeLS(LS.myBookings, list);

/* ---------- Customer verification (Google login) ----------
  currentUser = Supabase Auth user, currentProfile = profiles
  row (role may be customer/partner/admin — booking works for
  every role; the role itself is never touched here). */
let currentUser = null;
let currentProfile = null;
let authReady = false; // first session check finished
let profileLoading = false;
let verificationReady = true; // false until customer-verification.sql runs
let accountBookings = []; // bookings loaded from the account
let accountBookingsLoadedFor = null;
let favouriteIds = new Set(); // studio db ids (server-side)
let favouritesLoadedFor = null;
let userLocation = null; // {lat,lng} after Near me opt-in
let studioHolidays = {}; // studio db id -> {date: reason}
let myWaitlist = []; // slot waitlist entries (server-side)
let myWaitlistLoadedFor = null;
let holidaysLoaded = false;

const googleName = () => {
  const m = (currentUser && currentUser.user_metadata) || {};
  return m.full_name || m.name || (currentProfile && currentProfile.name) ||
  (currentUser && currentUser.email? currentUser.email.split('@')[0] : '');
};
const profileName = () => (currentProfile && currentProfile.name) || googleName();
const profileMobile = () => (currentProfile && currentProfile.mobile) || '';
const mobileChangeDate = () => {
  const at = currentProfile && currentProfile.mobile_changed_at;
  if (!at) return null;
  const d = new Date(at);
  return Number.isNaN(d.getTime())? null : new Date(d.getTime() + 30 * 24 * 60 * 60 * 1000);
};
const canChangeMobile = () => {
  if (!profileMobile()) return true;
  const next = mobileChangeDate();
  return!next || next <= new Date();
};
const blockedUntil = () => {
  const at = currentProfile && currentProfile.booking_blocked_until;
  if (!at) return null;
  const d = new Date(at);
  return (!Number.isNaN(d.getTime()) && d > new Date())? d : null;
};
const emailVerified = () =>!!(currentUser &&
  (currentUser.email_confirmed_at ||
  (currentUser.user_metadata && currentUser.user_metadata.email_verified)));

async function loadProfile() {
  if (!sb ||!currentUser) { currentProfile = null; return; }
  profileLoading = true;
  try {
  const { data, error } = await sb.from('profiles')
 .select('id, role, name, mobile, mobile_changed_at, booking_blocked_until')
 .eq('id', currentUser.id).maybeSingle();
  if (error) {
  /* mobile_changed_at missing = migration not run yet.
  Keep a basic profile for display, but booking stays
  blocked with a friendly update message. */
  verificationReady = false;
  const basic = await sb.from('profiles')
 .select('id, role, name, mobile')
 .eq('id', currentUser.id).maybeSingle();
  currentProfile = basic.data || null;
  } else {
  verificationReady = true;
  currentProfile = data || null;
  }
  } catch (e) {
  currentProfile = null;
  } finally {
  profileLoading = false;
  }
}

function renderAuthChrome() {
  /* No header avatar: Account lives in bottom nav (phone) and
     desktop nav, so the header stays logo left + kural right. */
  if (currentView === 'profile') renderProfilePage();
}

const WEBVIEW_MOUNT = '#main';
const WEBVIEW_BEFORE = true;

/* ---------- In-app browser (WebView) login guard ----------
   Google blocks OAuth inside Instagram/Facebook/WhatsApp
   in-app browsers (disallowed_useragent). Detect them and
   guide the user to Chrome/Safari instead of a dead error. */
function inAppBrowserName(ua) {
  const s = String(ua || navigator.userAgent || '');
  if (/Instagram/i.test(s)) return 'Instagram';
  if (/FBAN|FBAV|FB_IAB|FBIOS|FB4A|Messenger/i.test(s)) return 'Facebook';
  if (/WhatsApp/i.test(s)) return 'WhatsApp';
  return '';
}
function webviewOpenLabel() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent)
    ? 'Open in Safari' : 'Open in Chrome';
}
async function copyCurrentLink() {
  const url = window.location.href;
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied — paste it in Chrome or Safari.');
    return;
  } catch (e) { /* clipboard blocked in some WebViews */ }
  const ta = document.createElement('textarea');
  ta.value = url;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  toast(ok ? 'Link copied — paste it in Chrome or Safari.'
           : 'Copy this link: ' + url);
}
function openInRealBrowser() {
  const url = window.location.href;
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) {
    const u = new URL(url);
    window.location.href = 'intent://' + u.host + u.pathname + u.search +
      '#Intent;scheme=https;package=com.android.chrome;' +
      'S.browser_fallback_url=' + encodeURIComponent(url) + ';end';
  } else if (/iPhone|iPad|iPod/i.test(ua)) {
    window.location.href = 'x-safari-' + url;
    setTimeout(copyCurrentLink, 1200);
  } else {
    copyCurrentLink();
  }
}
function showWebviewBanner(force) {
  const app = inAppBrowserName();
  if (!app) return false;
  let dismissed = false;
  try { dismissed = sessionStorage.getItem('hg-webview-dismissed') === '1'; }
  catch (e) { /* private mode */ }
  if (dismissed && !force) return true;
  let banner = document.getElementById('webviewBanner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'webviewBanner';
    banner.className = 'webview-banner';
    banner.setAttribute('role', 'alert');
    const text = document.createElement('p');
    text.innerHTML = '<strong>Google login may not work inside ' + app +
      '.</strong> Open Mudizo in ' +
      (/iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'Safari' : 'Chrome') +
      ' to login and book.';
    const actions = document.createElement('div');
    actions.className = 'webview-actions';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-gold btn-sm';
    openBtn.textContent = webviewOpenLabel();
    openBtn.addEventListener('click', openInRealBrowser);
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-ghost btn-sm';
    copyBtn.textContent = 'Copy link';
    copyBtn.addEventListener('click', copyCurrentLink);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'webview-dismiss';
    closeBtn.setAttribute('aria-label', 'Dismiss');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => {
      banner.hidden = true;
      try { sessionStorage.setItem('hg-webview-dismissed', '1'); }
      catch (e) { /* private mode */ }
    });
    actions.append(openBtn, copyBtn);
    banner.append(text, actions, closeBtn);
    const mount = document.querySelector(WEBVIEW_MOUNT);
    if (mount && WEBVIEW_BEFORE) mount.parentNode.insertBefore(banner, mount);
    else if (mount) mount.prepend(banner);
    else document.body.prepend(banner);
  }
  banner.hidden = false;
  if (force) banner.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return true;
}

async function loginWithGoogle() {
  if (inAppBrowserName()) { showWebviewBanner(true); toast('Open Mudizo in ' + (/iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'Safari' : 'Chrome') + ' to login with Google.'); return; }
  if (!sb) { toast('Login service could not load — please refresh the page.'); return; }
  /* Remember the half-finished booking so the Google redirect
  does not lose the chosen studio/service/date/slot. */
  if (sheetOpen && booking.studioId) {
  try {
  localStorage.setItem(SS_PENDING, JSON.stringify({
  studioId: booking.studioId, serviceId: booking.serviceId,
  serviceIds: booking.serviceIds,
  barberId: booking.barberId, date: booking.date,
  time: booking.time, commitment: !!booking.commitment,
  bookedForMode: booking.bookedForMode,
  bookedForName: booking.bookedForName, note: booking.note,
  ts: Date.now()
  }));
  } catch (e) { /* private mode — booking restarts after login */ }
  }
  toast('Opening Google sign-in…');
  const { error } = await sb.auth.signInWithOAuth({
  provider: 'google',
  options: { redirectTo: window.location.origin + window.location.pathname }
  });
  if (error) toast('Could not open Google login. Please try again.');
}

async function logoutCustomer() {
  window.__hgLoggingOut = true;
  if (sb) { try { await sb.auth.signOut(); } catch (e) { /* already gone */ } }
  currentUser = null;
  currentProfile = null;
  try { localStorage.removeItem('hg-booking-pass-cache'); } catch (e) {}
  accountBookings = [];
  accountBookingsLoadedFor = null;
  myReviews = {};
  myReviewsLoadedFor = null;
  myFeedback = [];
  myFeedbackLoadedFor = null;
  favouriteIds = new Set();
  favouritesLoadedFor = null;
  myWaitlist = [];
  myWaitlistLoadedFor = null;
  bookingStatusFeed = [];
  bookingStatusFeedLoadedFor = null;
  bookingStatusKnownKeys = null;
  renderNotificationSection();
  if (typeof renderBookingMiniBar === 'function') renderBookingMiniBar();
  renderAuthChrome();
  renderStudios(true);
  refreshBadges();
  if ($('view-bookings').classList.contains('is-active')) renderMyBookings();
  if (sheetOpen) renderSheet('next');
  toast('Logged out');
}

/* Save (first time) or change (30-day rule) the account mobile
  through the RPC — the database enforces uniqueness + limit. */
async function saveProfileMobile(mobile, name) {
  const { data, error } = await sb.rpc('set_customer_mobile', {
  p_mobile: mobile, p_name: name || null
  });
  if (error) throw error;
  const row = Array.isArray(data)? data[0] : data;
  if (row) currentProfile = row;
  verificationReady = true;
  renderAuthChrome();
  return row;
}

function friendlyVerifyError(error) {
  const msg = String((error && error.message) || '');
  if (msg.includes('mobile_already_used'))
  return 'This mobile number is already linked to another account. Use that account, or a different number.';
  if (msg.includes('mobile_change_too_soon'))
  return 'Mobile number can be changed only once in 30 days.';
  if (msg.includes('invalid_mobile'))
  return 'Enter a valid 10-digit mobile number';
  if (msg.includes('invalid_name'))
  return 'Please enter your name';
  if (msg.includes('login_required'))
  return 'Please login with Google first.';
  if (msg.includes('email_not_verified'))
  return 'Your email is not verified yet — please verify it, then try again.';
  if (msg.includes('booking_blocked'))
  return 'Booking is blocked for this account due to repeated no-shows.';
  if (msg.includes('daily_booking_limit'))
  return 'Daily booking limit reached (3 per day). Please try tomorrow.';
  if (msg.includes('studio_break'))
  return 'The studio is on a break at that time — please choose another slot.';
  if (msg.includes('incompatible_services'))
  return 'Kids and adult services cannot be in one booking — please book separately for each person.';
  if (msg.includes('overlapping_services'))
  return 'Already included in your selection — the same service can be selected only once.';
  if (msg.includes('barber_offline') || msg.includes('barber_not_found'))
  return 'That barber is not taking online bookings right now — please choose Any barber or another barber.';
  if (msg.includes('date_too_far'))
  return 'Bookings open only for the next 30 days — please choose a nearer date.';
  if (msg.includes('invalid_slot'))
  return 'Please choose a slot time from the list.';
  if (/jwt|token.*expired|session.*expired/i.test(msg))
  return 'Your login session expired — please login again and confirm.';
  if (/failed to fetch|network|timeout|timed out/i.test(msg))
  return 'Connection problem — check your internet and tap Confirm again. No booking was made.';
  if (msg.includes('too_many_bookings'))
  return 'You already have 2 upcoming bookings. Finish or cancel one first.';
  if (msg.includes('mobile_required') || msg.includes('mobile_mismatch'))
  return 'Your saved mobile number is needed to book.';
  if (/function|schema cache|does not exist|not found/i.test(msg))
  return 'Verification update is not live yet — please try again shortly.';
  return 'Something went wrong — please try again.';
}

/* If the DB weekly_off is empty but the hours label says e.g.
  "Tue closed", honour the label so the UI never offers that day
  (data-polish migration also fixes the stored value). */
function weeklyOffFromLabel(label) {
  const m = String(label || '').match(/\b(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day)?\s+closed\b/i);
  if (!m) return null;
  const map = { sun: 'sunday', mon: 'monday', tue: 'tuesday', tues: 'tuesday', wed: 'wednesday', thu: 'thursday', thur: 'thursday', thurs: 'thursday', fri: 'friday', sat: 'saturday' };
  return map[m[1].toLowerCase()] || null;
}
const hourOf = (t, fb) => { const h = parseInt(String(t || '').split(':')[0], 10); return Number.isFinite(h)? h : fb; };
function mapStudio(row, services, barbers, reviews) {
  return {
  id: row.slug || row.id, dbId: row.id,
  name: row.name, area: row.area, city: row.city || 'Coimbatore',
  address: row.address,
  rating: Number(row.rating) || 0, reviews: row.review_count || 0,
  distanceKm: Number(row.distance_km) || 99,
  offer: row.offer_text || '', openHour: hourOf(row.open_time, 10),
  closeHour: hourOf(row.close_time, 21),
  hoursLabel: row.hours_label || `${fmtTime((row.open_time || '10:00').slice(0, 5))} – ${fmtTime((row.close_time || '21:00').slice(0, 5))}`,
  closedManually: row.is_open === false,
  isDemo: row.is_demo === true,
  startingPrice: row.starting_price!= null? Number(row.starting_price) : null,
  tags: Array.isArray(row.tags)? row.tags : [],
  photo: safeImg(row.image_url, IMG('1585747860715-2ba37e788b70')),
  /* Optional newer columns — may be absent until the migration runs. */
  pincode: row.pincode? String(row.pincode).slice(0, 10) : '',
  mapsUrl: validMapsUrl(row.maps_url),
  latitude: validCoord(row.latitude, 90), longitude: validCoord(row.longitude, 180),
  weeklyOff: validWeeklyOff(row.weekly_off) || weeklyOffFromLabel(row.hours_label),
  breakStart: row.break_start ? String(row.break_start).slice(0, 5) : null,
  breakEnd: row.break_end ? String(row.break_end).slice(0, 5) : null,
  createdAt: row.created_at || null,
  gallery: [...new Set((Array.isArray(row.gallery_urls)? row.gallery_urls : [])
 .map(u => safeImg(u, null)).filter(Boolean))]
 .filter(u => u !== safeImg(row.image_url, null)).slice(0, 8),
  about: row.about || '',
  services: services.map(x => ({
  id: x.slug || x.id, dbId: x.id, name: x.name, desc: x.description || '',
  price: x.price, duration: x.duration_min, isPopular: x.is_popular === true
  })).filter((x, i, arr) => arr.findIndex(y => y.id === x.id) === i)
  .sort((a, b) => (b.isPopular === a.isPopular) ? 0 : b.isPopular ? 1 : -1),
  barbers: barbers.map(b => ({
  id: b.slug || b.id, dbId: b.id, name: b.name, role: b.role || 'Barber',
  exp: b.experience_label || '', rating: Number(b.rating) || 0,
  onlineEnabled: b.online_enabled !== false,
  img: safeImg(b.image_url, FACE(11))
  })),
  reviewsList: reviews.map(r => ({ name: r.customer_name, rating: r.rating, text: r.review_text || '', date: r.created_at || null, reply: r.partner_reply || '' }))
  };
}

async function loadStudios() {
  const note = $('dataNote');
  if (!sb) { showDemoNote(); renderAreaChips(); renderStudios(true); openStudioFromLink(); return; }
  if (note) { note.hidden = false; note.textContent = 'Loading live studios…'; }
  try {
  const loadTimeout = new Promise((_, reject) =>
  setTimeout(() => reject(new Error('studios_load_timeout')), 12000));
  const [studios, services, barbers, appCfg, reviews] = await Promise.race([Promise.all([
  sb.from('studios')
 .select('id, slug, name, area, city, address, pincode, maps_url, latitude, longitude, image_url, gallery_urls, about, tags, rating, review_count, distance_km, offer_text, open_time, close_time, hours_label, weekly_off, break_start, break_end, is_open, status, starting_price, created_at, is_demo')
 .eq('status', 'approved')
 .then(async (r) => {
  /* is_demo arrives with demo-studios.sql; retry without it so
  studios still load before the migration runs. */
  if (r.error && /is_demo|break_|column|schema cache/i.test(String(r.error.message || ''))) {
  return sb.from('studios')
 .select('id, slug, name, area, city, address, pincode, maps_url, latitude, longitude, image_url, gallery_urls, about, tags, rating, review_count, distance_km, offer_text, open_time, close_time, hours_label, weekly_off, is_open, status, starting_price, created_at')
 .eq('status', 'approved');
  }
  return r;
  }),
  (async () => {
  const cols = 'id, studio_id, slug, name, description, price, duration_min, is_active';
  let res = await sb.from('services').select(cols + ', is_popular').eq('is_active', true);
  if (res.error && /is_popular|column|schema cache/i.test(String(res.error.message || '')))
    res = await sb.from('services').select(cols).eq('is_active', true);
  return res;
  })(),
  sb.from('barbers').select('id, studio_id, slug, name, role, experience_label, rating, image_url, is_active, online_enabled').eq('is_active', true)
 .then(async (r) => {
  if (r.error && /online_enabled|column|schema cache/i.test(String(r.error.message || ''))) {
  return sb.from('barbers').select('id, studio_id, slug, name, role, experience_label, rating, image_url, is_active').eq('is_active', true);
  }
  return r;
  }),
  sb.from('app_config').select('key, value').eq('key', 'show_demo')
    .maybeSingle().then(r => r, () => ({ data: null, error: null })),
  sb.from('reviews').select('id, studio_id, customer_name, rating, review_text, partner_reply, created_at')
 .order('created_at', { ascending: false }).limit(500)
 .then(async (r) => {
  /* partner_reply arrives with features-batch-1; retry
  without it so reviews still load before migration. */
  if (r.error && /partner_reply|column|schema cache/i.test(String(r.error.message || ''))) {
  return sb.from('reviews')
 .select('id, studio_id, customer_name, rating, review_text, created_at')
 .order('created_at', { ascending: false }).limit(500);
  }
  return r;
  })
  ]), loadTimeout]);
  const err = studios.error || services.error || barbers.error || reviews.error;
  if (err) throw err;
  /* Zero approved studios is a valid live state (demo off / none yet) — never fall back to sample studios. */
  const byStudio = (rows) => rows.reduce((m, r) => {
  (m[r.studio_id] = m[r.studio_id] || []).push(r); return m;
  }, {});
  const svcBy = byStudio(services.data), barBy = byStudio(barbers.data), revBy = byStudio(reviews.data);
  /* Approved = live on the customer site, even before the owner
  adds services — never hide an approved studio. */
  const showDemo = !(appCfg && appCfg.data && (appCfg.data.value === false || appCfg.data.value === 'false'));
  window.__hgShowDemo = showDemo;
  try { localStorage.setItem('hg-show-demo', showDemo ? '1' : '0'); } catch (e) { /* ignore */ }
  STUDIOS = studios.data
 .filter((row, i, arr) => arr.findIndex(r => r.id === row.id || (row.slug && r.slug === row.slug)) === i)
 .filter(row => showDemo || row.is_demo !== true)
 .map(row => mapStudio(row, svcBy[row.id] || [], barBy[row.id] || [], revBy[row.id] || []));
  if (!STUDIOS.length && !showDemo) {
    const note2 = $('dataNote');
    if (note2) { note2.hidden = false;
      note2.textContent = 'Real studios are joining soon — check back shortly.'; }
  }
  demoMode = false;
  if (note && STUDIOS.length) note.hidden = true;
  } catch (e) {
  let cachedShowDemo = true;
  try { cachedShowDemo = localStorage.getItem('hg-show-demo') !== '0'; } catch (err) { /* ignore */ }
  if (cachedShowDemo) { STUDIOS = DEMO_STUDIOS; demoMode = true; showDemoNote(); }
  else { STUDIOS = []; demoMode = false; window.__hgShowDemo = false;
    const n = $('dataNote'); if (n) { n.hidden = false; n.textContent = 'Real studios are joining soon — check back shortly.'; } }
  }
  renderAreaChips();
  renderStudios(true);
  fetchTodayAvailability();
  loadHolidays();
  if (currentUser) loadFavourites();
  openStudioFromLink();
}
function showDemoNote() {
  const note = $('dataNote');
  if (!note) return;
  note.hidden = false;
  note.innerHTML = 'Live studios could not be loaded — showing sample studios. ' +
  '<button type="button" class="btn btn-ghost btn-sm" id="dataRetry">Retry</button>';
  const retry = $('dataRetry');
  if (retry) retry.addEventListener('click', () => { showStudioSkeletons(); loadStudios(); });
}

/* ---------- Utils ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* Only https images from the database may render — blocks
  javascript:/data: URLs a malicious partner could store. */
const safeImg = (u, fb) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:'? x.href : fb; } catch (e) { return fb; } };
/* In-app only contact: notes/reviews must not carry a phone
  number, WhatsApp/social link or email (server blocks too). */
const hasContactInfo = (t) =>!!t && (
  /(wa\.me|whatsapp\.com|api\.whatsapp|tel:|t\.me\/|instagram\.com|facebook\.com)/i.test(t)
  || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(t)
  || /(^|[^0-9])(\+?91[\s.\-]?)?[6-9]([\s.\-]?[0-9]){9}([^0-9]|$)/.test(t));
const CONTACT_MSG = 'Please do not add phone numbers or contact links — all communication stays inside the app.';

/* Directions links from the DB are only trusted when they are https
  Google Maps links — anything else falls back to a search link. */
function validMapsUrl(u) {
  try {
  const x = new URL(String(u || ''));
  if (x.protocol!== 'https:') return null;
  const h = x.hostname.toLowerCase();
  return (h === 'goo.gl' || h.endsWith('.goo.gl') || /(^|\.)google\.[a-z.]+$/.test(h))? x.href : null;
  } catch (e) { return null; }
}
function validCoord(v, max) {
  const n = Number(v);
  return (v!= null && v!== '' && Number.isFinite(n) && Math.abs(n) <= max)? n : null;
}
/* ---------- Real time = Asia/Kolkata (IST) ----------
  Studios, slots and the server all run on IST, so "today" and
  "past slot" are always judged in IST — even if the customer's
  phone is set to another timezone. */
function istParts(now = new Date()) {
  try {
  const parts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit',
  second: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const v = {};
  parts.forEach(x => { v[x.type] = x.value; });
  return { date: `${v.year}-${v.month}-${v.day}`,
  hour: Number(v.hour) % 24, minute: Number(v.minute),
  second: Number(v.second) };
  } catch (e) {
  /* Fallback: IST is a fixed UTC+5:30 offset (no DST). */
  const d = new Date(now.getTime() + 330 * 60000);
  const pad = (x) => String(x).padStart(2, '0');
  return { date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
  hour: d.getUTCHours(), minute: d.getUTCMinutes(),
  second: d.getUTCSeconds() };
  }
}
const istToday = () => istParts().date;
const istNowSeconds = () => { const p = istParts(); return p.hour * 3600 + p.minute * 60 + p.second; };
function addDaysStr(ds, n) {
  const [y, m, d] = String(ds).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  const pad = (x) => String(x).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const weekdayOfDateStr = (ds) => {
  const [y, m, d] = String(ds).split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
};
function validWeeklyOff(v) {
  const d = String(v || '').trim().toLowerCase();
  return WEEKDAYS.includes(d)? d : null;
}
const weeklyOffOf = (s) => validWeeklyOff(s && s.weeklyOff);
const dayName = (d) => d.charAt(0).toUpperCase() + d.slice(1);
const holidayReason = (s, ds) =>
  (s && s.dbId && studioHolidays[s.dbId] &&
  Object.prototype.hasOwnProperty.call(studioHolidays[s.dbId], ds))
 ? studioHolidays[s.dbId][ds] : null;
const isHoliday = (s, ds) => holidayReason(s, ds)!== null;
const isClosedDay = (s, ds) => {
  if (isHoliday(s, ds)) return true;
  const off = weeklyOffOf(s);
  return!!off && weekdayOfDateStr(ds) === off;
};
const closedDayMessage = (s, ds) => {
  const reason = ds? holidayReason(s, ds) : null;
  if (reason!== null)
  return `Studio is on holiday${reason? ' (' + reason + ')' : ''} — pick another day.`;
  return `Studio closed on ${dayName(weeklyOffOf(s))}s — pick another day.`;
};
function directionsUrl(s) {
  if (s.mapsUrl) return s.mapsUrl;
  if (s.latitude!= null && s.longitude!= null)
  return `https://www.google.com/maps/search/?api=1&query=${s.latitude},${s.longitude}`;
  const q = [s.name, s.area, s.city, s.pincode].filter(Boolean).join(' ');
  return `https://maps.google.com/?q=${encodeURIComponent(q)}`;
}
function hoursLine(s) {
  const off = weeklyOffOf(s);
  let label = s.hoursLabel || '';
  if (off && !/closed/i.test(label)) label = `${label} · ${dayName(off).slice(0, 3)} closed`;
  if (s.breakStart && s.breakEnd)
    label = `${label} · Break ${fmtTime(s.breakStart)}–${fmtTime(s.breakEnd)}`;
  return label;
}
function addressLine(s) {
  const addr = s.address || '';
  return (s.pincode &&!addr.includes(s.pincode))? `${addr} – ${s.pincode}` : addr;
}
const galleryOf = (s) => (Array.isArray(s.gallery)? s.gallery : [])
 .map(u => safeImg(u, null)).filter(Boolean).slice(0, 8);
const safeStatus = (st) => ['confirmed', 'cancelled', 'pending', 'completed', 'no_show'].includes(st)? st : 'confirmed';
function cancelReasonLabel(reason) {
  const known = {
  studio_closed: 'Studio closed', barber_unavailable: 'Barber unavailable',
  emergency: 'Emergency at the studio', other: 'Studio could not take this booking'
  };
  const r = String(reason || '').trim().slice(0, 140);
  return known[r.toLowerCase()] || r;
}
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');
/* Cheapest service, else the studio's quoted starting price,
  else null (shown as '—'). Never Infinity from Math.min(...[]). */
const startPrice = (studio) => studio.services.length
 ? Math.min(...studio.services.map(x => x.price))
  : (studio.startingPrice!= null? studio.startingPrice : null);
const priceLabel = (studio) => { const p = startPrice(studio); return p == null? '—' : inr(p); };
const bookable = (studio) => studio.services.length > 0;
const isOpenNow = (studio) => {
  if (studio.closedManually) return false;
  if (weeklyOffOf(studio) === weekdayOfDateStr(istToday())) return false;
  const mins = istNowSeconds() / 60;
  return mins >= studio.openHour * 60 && mins < studio.closeHour * 60;
};
const demoBadge = (s) => s && s.isDemo ? '<span class="demo-badge" title="Demo studio — for testing">DEMO</span>' : '';
/* Honest rating: demo studios keep sample rating (labelled DEMO);
   real studios show stars only with 3+ real reviews. */
const realReviewCount = (s) => (s && Array.isArray(s.reviewsList)) ? s.reviewsList.length : 0;
const showRating = (s) => !!s && (s.isDemo || realReviewCount(s) >= 3);
const ratingPillHtml = (s) => showRating(s)
  ? `<span class="rating">${s.rating.toFixed(1)} ★</span>`
  : '<span class="rating new-studio">New studio</span>';
const stars = (r) => '★★★★★'.slice(0, Math.round(r)) + '☆☆☆☆☆'.slice(0, 5 - Math.round(r));
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- Studio card photo slider ----------
  Only the photo slides right-to-left; the name/text below stays
  fixed. Cover + gallery (deduped). One shared timer advances
  cards that are in the viewport; swipe/tap are distinguished so
  a swipe never opens the studio. */
const studioPhotos = (s) => [...new Set([s.photo, ...galleryOf(s)].filter(Boolean))].slice(0, 6);
function studioPhotoHtml(s) {
  const photos = studioPhotos(s);
  const offer = s.offer ? `<span class="offer-badge">${esc(s.offer)}</span>` : '';
  if (photos.length < 2) {
    return `<button class="studio-photo" data-open="${esc(s.id)}" aria-label="Open ${esc(s.name)}">
  <img src="${esc(imgAt(photos[0] || s.photo, 900))}" srcset="${esc(imgSrcset(photos[0] || s.photo, [600, 900, 1200]))}" sizes="(max-width: 640px) 100vw, 400px" alt="${esc(s.name)} interior" loading="lazy" decoding="async">
  ${offer}
  </button>`;
  }
  return `<div class="studio-photo studio-slider" data-open="${esc(s.id)}" data-slider
  role="button" tabindex="0" aria-label="Open ${esc(s.name)}">
  <div class="studio-slider-track">${photos.map((src, i) =>
    `<span class="studio-slide"><img src="${esc(imgAt(src, 900))}" srcset="${esc(imgSrcset(src, [600, 900, 1200]))}" sizes="(max-width: 640px) 100vw, 400px" alt="${i === 0 ? esc(s.name) + ' interior' : ''}" loading="lazy" decoding="async" draggable="false"></span>`).join('')}</div>
  ${offer}
  <span class="studio-slider-dots" aria-hidden="true">${photos.map((_, i) =>
    `<span class="studio-slider-dot${i === 0 ? ' is-active' : ''}"></span>`).join('')}</span>
  </div>`;
}
let sliderObserver = null;
let sliderTimer = null;
let sliderTick = 0;
const visibleSliders = new Set();
function setSliderIndex(el, index) {
  const count = Number(el.dataset.count) || 1;
  const next = ((index % count) + count) % count;
  el.dataset.index = String(next);
  const track = el.querySelector('.studio-slider-track');
  if (track) track.style.transform = `translateX(${-next * 100}%)`;
  el.querySelectorAll('.studio-slider-dot').forEach((dot, i) =>
    dot.classList.toggle('is-active', i === next));
  return next;
}
function ensureSliderAuto() {
  if (sliderTimer || reducedMotion()) return;
  /* One shared 1.75s timer; alternating phases give each card a
     gentle ~3.5s slide without every card moving at once. */
  sliderTimer = setInterval(() => {
    sliderTick += 1;
    if (document.hidden) return;
    visibleSliders.forEach((el) => {
      if (!el.isConnected) { visibleSliders.delete(el); return; }
      if (Number(el.dataset.phase || 0) !== sliderTick % 2) return;
      if (Date.now() < Number(el.dataset.pausedUntil || 0)) return;
      setSliderIndex(el, Number(el.dataset.index || 0) + 1);
    });
  }, 1750);
}
function initStudioSliders(root) {
  const sliders = [...root.querySelectorAll('[data-slider]')];
  visibleSliders.forEach((el) => { if (!el.isConnected) visibleSliders.delete(el); });
  if ('IntersectionObserver' in window) {
    if (!sliderObserver) {
      sliderObserver = new IntersectionObserver((entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) visibleSliders.add(e.target);
          else visibleSliders.delete(e.target);
        });
      }, { threshold: 0.35 });
    }
    sliderObserver.disconnect();
    sliders.forEach((el) => sliderObserver.observe(el));
  } else {
    sliders.forEach((el) => visibleSliders.add(el));
  }
  sliders.forEach((el, order) => {
    const count = el.querySelectorAll('.studio-slide').length;
    el.dataset.count = String(count);
    el.dataset.index = '0';
    el.dataset.phase = String(order % 2);
    let startX = 0, startY = 0, dx = 0, dragging = false, swipedAt = 0;
    const pause = (ms) => { el.dataset.pausedUntil = String(Date.now() + ms); };
    el.addEventListener('pointerdown', (e) => {
      dragging = true; dx = 0; startX = e.clientX; startY = e.clientY;
      pause(6000);
    });
    el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(dy)) return;
      const track = el.querySelector('.studio-slider-track');
      if (track) {
        track.classList.add('is-dragging');
        const base = Number(el.dataset.index || 0) * -100;
        const width = el.clientWidth || 1;
        const offset = Math.max(-width, Math.min(width, dx));
        track.style.transform = `translateX(calc(${base}% + ${offset}px))`;
      }
    });
    const finish = () => {
      if (!dragging) return;
      dragging = false;
      const track = el.querySelector('.studio-slider-track');
      if (track) track.classList.remove('is-dragging');
      if (Math.abs(dx) >= 35) {
        swipedAt = Date.now();
        setSliderIndex(el, Number(el.dataset.index || 0) + (dx < 0 ? 1 : -1));
      } else {
        setSliderIndex(el, Number(el.dataset.index || 0));
      }
      dx = 0;
      pause(6000);
    };
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
    el.addEventListener('pointerleave', () => { if (dragging) finish(); });
    el.addEventListener('mouseenter', () => pause(4000));
    el.addEventListener('focusin', () => pause(6000));
    /* A swipe must not fall through to the open-studio click. */
    el.addEventListener('click', (e) => {
      if (Date.now() - swipedAt < 400) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); pause(6000); setSliderIndex(el, Number(el.dataset.index || 0) + 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); pause(6000); setSliderIndex(el, Number(el.dataset.index || 0) - 1); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openStudio(el.dataset.open); }
    });
    /* Small hooks used by tests / future controls. */
    el._sliderNext = () => setSliderIndex(el, Number(el.dataset.index || 0) + 1);
    el._sliderPrev = () => setSliderIndex(el, Number(el.dataset.index || 0) - 1);
  });
  if (sliders.length) ensureSliderAuto();
}
function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const hr = h % 12 === 0? 12 : h % 12;
  return `${hr}:${String(m || 0).padStart(2, '0')} ${h < 12? 'AM' : 'PM'}`;
}
function fmtDate(ds) {
  const [y, m, d] = String(ds).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN',
  { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
function fmtReviewDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())? ''
  : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}
let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

/* ---------- Smoothness helpers (round 2) ----------
  Scroll reveal: panels/cards fade up gently as they enter the
  viewport. Only added by JS when IntersectionObserver exists and
  motion is allowed, so content is never hidden without JS. */
let revealObserver = null;
function watchReveal(root = document) {
  if (reducedMotion() ||!('IntersectionObserver' in window)) return;
  if (!revealObserver) {
  revealObserver = new IntersectionObserver((entries) => {
  entries.forEach(e => {
  if (e.isIntersecting) { e.target.classList.add('is-in'); revealObserver.unobserve(e.target); }
  });
  }, { threshold: 0.06, rootMargin: '0px 0px 48px 0px' });
  }
  root.querySelectorAll('.panel,.booking-card,.app-card,.admin-stat,.empty,.step').forEach((el, i) => {
  if (el.classList.contains('reveal')) return;
  el.classList.add('reveal');
  el.style.setProperty('--reveal-delay', Math.min((i % 4) * 45, 135) + 'ms');
  revealObserver.observe(el);
  });
}
function watchHeaderShadow() {
  const h = document.querySelector('.header');
  if (!h) return;
  /* Shadow only — is-scrolled (bar expand) is owned solely by
     headerScroll below; two handlers toggling it fought and snapped. */
  const onScroll = () => h.classList.toggle('has-shadow', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}


/* ---------- View switching ----------
  Genuine page change: fade in + one smooth scroll to top.
  Small interactions (filter, select, approve) never touch scroll. */
/* ---------- Mobile back-button / history layers ----------
  Every open layer (view, studio, booking step, assistant,
  feedback) pushes one history entry, so Android/PWA
  Back closes the top layer instead of exiting the app.
  At the root nothing is pushed, so Back exits normally. */
const navStack = [];
let navRestoring = false;
let navPendingAfter = null;
let navUnwindTarget = null;
function navInit() {
  try { history.replaceState({ mudizoDepth: 0 }, '', window.location.href); } catch (e) { /* ignore */ }
  window.addEventListener('popstate', (ev) => {
    const depth = ev.state && Number.isFinite(ev.state.mudizoDepth)
      ? ev.state.mudizoDepth : 0;
    if (depth >= navStack.length) return; /* forward / foreign entry */
    while (navStack.length > depth) {
      const entry = navStack.pop();
      navRestoring = true;
      try { if (entry.onBack) entry.onBack(); } catch (e) { /* keep unwinding */ }
      navRestoring = false;
    }
    if (navPendingAfter && navStack.length <= navUnwindTarget) {
      const cb = navPendingAfter;
      navPendingAfter = null; navUnwindTarget = null;
      cb();
    }
  });
}
function navPush(type, onBack, url) {
  const entry = { type, onBack };
  navStack.push(entry);
  try {
    history.pushState({ mudizoDepth: navStack.length, mudizoType: type },
      '', url || window.location.href);
  } catch (e) { /* history unavailable: layer still works */ }
  return entry;
}
function navHas(type) { return navStack.some(e => e.type === type); }
function navTop() { return navStack[navStack.length - 1] || null; }
function navUnwind(count, after) {
  /* Only a real callback counts: close handlers are also bound
     directly as click listeners, which pass the click event. */
  const cb = typeof after === 'function' ? after : null;
  if (count <= 0) { if (cb) cb(); return; }
  navPendingAfter = cb;
  navUnwindTarget = navStack.length - count;
  history.go(-count);
}
function navCloseType(type, after) {
  for (let i = navStack.length - 1; i >= 0; i--) {
    if (navStack[i].type === type) { navUnwind(navStack.length - i, after); return true; }
  }
  if (typeof after === 'function') after();
  return false;
}
function navReplaceUrl(url) {
  try {
    history.replaceState({ mudizoDepth: navStack.length }, '', url);
  } catch (e) { /* ignore */ }
}

const VIEWS = ['home', 'studio', 'bookings', 'profile', 'about', 'updates', 'feedback'];
let currentView = 'home';
const viewScroll = { home: 0, studio: 0, bookings: 0, profile: 0, about: 0, updates: 0, feedback: 0 };
/* Top-level destination for nav highlighting: studio detail sits
   under Explore, feedback under Account, About has no nav item. */
const NAV_OF_VIEW = { home: 'home', studio: 'home', bookings: 'bookings',
  updates: 'updates', profile: 'profile', feedback: 'profile', about: '' };
function syncNavActive(name) {
  const active = NAV_OF_VIEW[name] || '';
  document.querySelectorAll('.nav-link').forEach(b => {
    const on = b.dataset.nav === active;
    b.classList.toggle('is-active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  document.querySelectorAll('[data-bottom-nav]').forEach(b => {
    const on = b.dataset.bottomNav === active;
    b.classList.toggle('is-active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  document.body.dataset.view = name;
}
function showViewInternal(name, restoreScroll) {
  viewScroll[currentView] = window.scrollY;
  currentView = name;
  VIEWS.forEach(v => $('view-' + v).classList.toggle('is-active', v === name));
  syncNavActive(name);
  if (restoreScroll != null) window.scrollTo({ top: restoreScroll, behavior: 'auto' });
  else if (window.scrollY > 10) window.scrollTo({ top: 0, behavior: reducedMotion()? 'auto' : 'smooth' });
  if (name === 'home') renderRepeatPrompt();
  if (name === 'bookings') renderMyBookings();
  if (name === 'profile') renderProfilePage();
  if (name === 'updates') renderNotificationSection();
  if (name === 'feedback') renderFeedbackSection();
  refreshBadges();
  if (typeof renderBookingMiniBar === 'function') renderBookingMiniBar();
}
function showView(name, opts = {}) {
  if (navRestoring || opts.noPush) { showViewInternal(name, opts.restoreScroll); return; }
  if (name === currentView) return;
  if (name === 'home') {
    /* Going home unwinds view/studio layers instead of stacking. */
    const idx = navStack.findIndex(e => e.type === 'view' || e.type === 'studio');
    if (idx >= 0) { navUnwind(navStack.length - idx); return; }
    showViewInternal('home'); return;
  }
  const prev = currentView;
  const prevScroll = window.scrollY;
  navPush('view', () => showViewInternal(prev, prevScroll));
  showViewInternal(name);
}
function refreshBadges() {
  const codes = new Set();
  let active = 0;
  [...accountBookings,...getMyBookings()].forEach(b => {
  if (codes.has(b.code)) return;
  codes.add(b.code);
  const snap = b.snapshot || {};
  if (snap.status === 'confirmed' && snap.date && snap.time &&
 !isPastSlot(snap.date, snap.time)) active++;
  });
  const waitlistOpen = (myWaitlist || [])
  .filter(w => w.status === 'notified').length;
  const unread = (currentUser && typeof unreadNotificationCount === 'function')
    ? unreadNotificationCount() : 0;
  const setBadge = (id, n) => {
    const el = $(id);
    if (!el) return;
    el.hidden = !n;
    if (id.indexOf('bottom') === 0) {
      /* Bottom nav shows a gold dot only; count stays for screen readers. */
      el.textContent = '';
      el.setAttribute('aria-label', n ? n + ' new' : '');
    } else {
      el.textContent = n > 9 ? '9+' : String(n || '');
    }
  };
  setBadge('bottomBookingsBadge', waitlistOpen);
  setBadge('navBookingsBadge', waitlistOpen);
  setBadge('bottomUpdatesBadge', unread);
  setBadge('navUpdatesBadge', unread);
  /* Account dot lives on the bottom-nav Account item (and the
     desktop Account link) — no header avatar duplicate. */
  setBadge('bottomAccountBadge', unread);
  setBadge('navAccountBadge', unread);
}

/* ---------- Listing: search / filter / sort (updates in place) ---------- */
const filters = { query: '', area: 'All', rating: 0, price: 9999, openNow: false, availableToday: false, sort: 'rating', favouritesOnly: false };

function renderAreaChips() {
  const areas = ['All',...new Set(getAllStudios().map(s => s.area))];
  $('areaChips').innerHTML = areas.map(a =>
  `<button class="chip ${filters.area === a? 'is-active' : ''}" data-area="${esc(a)}">${a === 'All'? 'All areas' : esc(a)}</button>`
  ).join('');
  $('areaChips').querySelectorAll('[data-area]').forEach(btn => {
  btn.addEventListener('click', () => { filters.area = btn.dataset.area; renderAreaChips(); renderStudios(); });
  });
  if (window.__syncLocationLabel) window.__syncLocationLabel();
}

function studioMatches(s) {
  const q = filters.query.trim().toLowerCase();
  const hay = [s.name, s.area, s.city, s.pincode || '',...s.tags,...s.services.flatMap(x => [x.name, x.desc || ''])].join(' ').toLowerCase();
  if (q &&!hay.includes(q)) return false;
  if (filters.area!== 'All' && s.area!== filters.area) return false;
  if (s.rating < filters.rating) return false;
  const sp = startPrice(s);
  if (sp!= null && sp > filters.price) return false;
  if (filters.openNow &&!isOpenNow(s)) return false;
  if (filters.availableToday && todayAvailLoaded && bookable(s) && !todayAvailability(s).free.length) return false;
  if (filters.availableToday && !bookable(s)) return false;
  if (filters.favouritesOnly &&!(s.dbId && favouriteIds.has(s.dbId))) return false;
  return true;
}

let gridTimer;
let gridDrawnOnce = false;
/* Skeleton cards while live studios load — same size as real cards,
  so nothing jumps when the real list lands. */
function showStudioSkeletons() {
  const grid = $('studioGrid');
  grid.setAttribute('aria-busy', 'true');
  $('emptyState').hidden = true;
  grid.innerHTML = '<p class="sr-only" role="status">Loading studios…</p>' +
  Array.from({ length: 6 }, () => `
  <article class="skeleton-card" aria-hidden="true">
  <div class="skel skel-photo"></div>
  <div class="skeleton-body">
  <div class="skel skel-line w70"></div>
  <div class="skel skel-line w45"></div>
  <div class="skel skel-line w30"></div>
  </div>
  </article>`).join('');
  $('areaChips').innerHTML = '<span class="chip chip-skel"></span>'.repeat(4);
}
function renderStudios(immediate = false) {
  const grid = $('studioGrid');
  const draw = () => {
  const list = getAllStudios().filter(studioMatches);
  const sorters = {
  'rating': (a, b) => b.rating - a.rating || b.reviews - a.reviews,
  'price-low': (a, b) => (startPrice(a)?? Infinity) - (startPrice(b)?? Infinity),
  'price-high': (a, b) => (startPrice(b)?? -1) - (startPrice(a)?? -1),
  'distance': (a, b) => distanceOf(a) - distanceOf(b)
  };
  list.sort(sorters[filters.sort] || sorters.rating);
  $('resultCount').textContent = `· ${list.length} studio${list.length === 1? '' : 's'}`;
  const titleEl = $('studiosTitle');
  if (titleEl) titleEl.textContent = filters.area !== 'All' ? `Studios in ${filters.area}` : userLocation ? 'Studios near you' : 'Studios';
  const sortNote = $('sortNote');
  if (sortNote) {
    const note = userLocation && filters.sort === 'distance' ? '· nearest first' : '';
    sortNote.textContent = note;
    sortNote.hidden = !note;
  }
  grid.removeAttribute('aria-busy');
  /* Only the first real draw animates cards in. Search/filter/sort
  re-renders just cross-fade the grid — no flicker, no re-stagger. */
  if (gridDrawnOnce) grid.classList.add('is-settled');
  gridDrawnOnce = true;
  $('filtersToggle').classList.toggle('has-active-filters',
  filters.rating > 0 || filters.price < 9999 || filters.openNow || filters.availableToday || filters.favouritesOnly);
  /* One source of truth: panel controls, quick chips and category
     circles always mirror `filters`, whichever control changed it. */
  const syncVal = (id, v) => { const el = $(id); if (el && String(el.value) !== String(v)) el.value = v; };
  const syncChk = (id, v) => { const el = $(id); if (el && el.checked !== !!v) el.checked = !!v; };
  syncVal('sortSelect', filters.sort); syncVal('ratingFilter', filters.rating);
  syncVal('priceFilter', filters.price); syncChk('openFilter', filters.openNow);
  syncChk('availableTodayFilter', filters.availableToday);
  if (window.__syncHomeFilters) window.__syncHomeFilters();
  $('emptyState').hidden = list.length > 0;
  if (!list.length) renderEmptySuggestions();
  grid.innerHTML = list.map(s => {
  const open = isOpenNow(s);
  return `
  <article class="studio-card">
  ${studioPhotoHtml(s)}
  <button class="fav-btn ${s.dbId && favouriteIds.has(s.dbId)? 'is-fav' : ''}" data-fav="${esc(s.id)}" type="button"
  aria-label="${s.dbId && favouriteIds.has(s.dbId)? 'Remove' : 'Add'} ${esc(s.name)} ${s.dbId && favouriteIds.has(s.dbId)? 'from' : 'to'} favourites"
  aria-pressed="${String(!!(s.dbId && favouriteIds.has(s.dbId)))}">${s.dbId && favouriteIds.has(s.dbId)? '♥' : '♡'}</button>
  <div class="studio-body">
  <div class="studio-row studio-row-main">
  <button class="studio-name" data-open="${esc(s.id)}"><span class="studio-name-text">${esc(s.name)}</span> ${demoBadge(s)}</button>
  ${ratingPillHtml(s)}
  </div>
  <p class="studio-row studio-meta">${esc(s.area)}${distanceLabel(s)? ' · ' + esc(distanceLabel(s)) : ''} · <span class="${open? 'open-now' : 'closed-now'}">${open? 'Open now' : 'Closed'}</span></p>
  <div class="studio-row studio-row-foot">
  ${availabilityLineHtml(s)}
  <span class="price-from">From <strong>${priceLabel(s)}</strong></span>
  ${bookable(s)
 ? `<button class="btn btn-gold btn-sm studio-book-btn" data-book="${esc(s.id)}">Book</button>`
  : `<button class="btn btn-ghost btn-sm studio-book-btn" disabled aria-label="Booking opens soon">Opens soon</button>`}
  </div>
  </div>
  </article>`;
  }).join('');
  grid.querySelectorAll('[data-open]').forEach(el =>
  el.addEventListener('click', () => openStudio(el.dataset.open)));
  grid.querySelectorAll('[data-book]').forEach(el =>
  el.addEventListener('click', () => startBooking(el.dataset.book)));
  grid.querySelectorAll('[data-fav]').forEach(el =>
  el.addEventListener('click', () => toggleFavourite(el.dataset.fav)));
  initStudioSliders(grid);
  renderHomeSections();
  renderReminderBanners();
  renderRepeatPrompt();
  grid.classList.remove('is-updating');
  };
  if (immediate || reducedMotion()) { clearTimeout(gridTimer); draw(); return; }
  /* Subtle fade in place — scroll position is never touched. */
  grid.classList.add('is-updating');
  clearTimeout(gridTimer);
  gridTimer = setTimeout(draw, 130);
}


/* ---------- Search suggestions (names below the search box) ----------
   Typing shows matching studios / areas / services. If nothing
   matches, suggest the nearest studios instead of an empty box. */
let suggestItems = [];
let suggestActive = -1;
function editDistance(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function nearestStudios(limit) {
  const all = getAllStudios().slice();
  if (userLocation) all.sort((a, b) => distanceOf(a) - distanceOf(b));
  else all.sort((a, b) => b.rating - a.rating || b.reviews - a.reviews);
  return all.slice(0, limit || 4);
}
function closestArea(q) {
  const areas = [...new Set(getAllStudios().map(s => s.area).filter(Boolean))];
  let best = null, bestScore = Infinity;
  areas.forEach(a => {
    const d = editDistance(q, a.toLowerCase());
    if (d < bestScore) { bestScore = d; best = a; }
  });
  return bestScore <= Math.max(2, Math.floor(q.length / 3)) ? best : null;
}
function buildSuggestions(raw) {
  const q = raw.trim().toLowerCase();
  if (!q) return { heading: '', items: [] };
  const studios = getAllStudios();
  const rank = (label) => label.toLowerCase().startsWith(q) ? 0 : 1;
  const items = [];
  studios.filter(s => s.name.toLowerCase().includes(q) || s.area.toLowerCase().includes(q))
    .sort((a, b) => rank(a.name) - rank(b.name) || b.rating - a.rating)
    .slice(0, 4)
    .forEach(s => items.push({ type: 'Studio', label: s.name, sub: s.area + (showRating(s) ? ' · ' + s.rating.toFixed(1) + ' ★' : ' · New studio'), studioId: s.id }));
  [...new Set(studios.map(s => s.area).filter(Boolean))]
    .filter(a => a.toLowerCase().includes(q))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 3)
    .forEach(a => items.push({ type: 'Area', label: a, sub: 'Studios in ' + a, value: a }));
  [...new Set(studios.flatMap(s => s.services.map(x => x.name)))]
    .filter(n => n.toLowerCase().includes(q))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 3)
    .forEach(n => items.push({ type: 'Service', label: n, sub: 'Studios offering ' + n, value: n }));
  if (items.length) return { heading: '', items: items.slice(0, 8) };
  /* Nothing matches: suggest nearby places instead of empty. */
  const near = [];
  const area = closestArea(q);
  if (area) near.push({ type: 'Suggested', label: area, sub: 'Did you mean this area?', value: area });
  nearestStudios(4).forEach(s => near.push({
    type: 'Suggested', label: s.name,
    sub: s.area + (userLocation && distanceLabel(s) ? ' · ' + distanceLabel(s) : showRating(s) ? ' · ' + s.rating.toFixed(1) + ' ★' : ' · New studio'),
    studioId: s.id
  }));
  return { heading: 'Not available here — suggested near you', items: near };
}
function hideSuggestions() {
  const box = $('searchSuggest');
  if (box) { box.hidden = true; box.innerHTML = ''; }
  suggestItems = []; suggestActive = -1;
  const input = $('searchInput');
  if (input) { input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
}
function pickSuggestion(item) {
  if (!item) return;
  hideSuggestions();
  if (item.studioId) { openStudio(item.studioId); return; }
  if (item.type === 'Area') {
    filters.area = item.value || item.label;
    filters.query = '';
    $('searchInput').value = '';
    try { localStorage.setItem('hg-area', filters.area); } catch (e) { /* ignore */ }
    syncSearchClear();
    renderAreaChips();
    renderStudios(true);
    return;
  }
  filters.query = item.value || item.label;
  filters.area = 'All';
  $('searchInput').value = filters.query;
  syncSearchClear();
  renderAreaChips();
  renderStudios(true);
}
function renderSuggestions() {
  const box = $('searchSuggest');
  const input = $('searchInput');
  if (!box || !input) return;
  const { heading, items } = buildSuggestions(input.value);
  suggestItems = items; suggestActive = -1;
  if (!items.length) { hideSuggestions(); return; }
  box.innerHTML = (heading ? `<p class="suggest-heading">${esc(heading)}</p>` : '') +
    items.map((it, i) => `
    <button type="button" class="suggest-item" id="suggest-${i}" role="option" aria-selected="false" data-suggest="${i}">
      <span class="suggest-main"><strong>${esc(it.label)}</strong><small>${esc(it.sub)}</small></span>
      <span class="suggest-type">${esc(it.type)}</span>
    </button>`).join('');
  box.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  box.querySelectorAll('[data-suggest]').forEach(el => {
    /* pointerdown so the tap lands before input blur hides the box */
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); pickSuggestion(suggestItems[Number(el.dataset.suggest)]); });
  });
}
function moveSuggestion(dir) {
  if (!suggestItems.length) return;
  suggestActive = (suggestActive + dir + suggestItems.length) % suggestItems.length;
  document.querySelectorAll('.suggest-item').forEach((el, i) => {
    el.classList.toggle('is-active', i === suggestActive);
    el.setAttribute('aria-selected', String(i === suggestActive));
  });
  $('searchInput').setAttribute('aria-activedescendant', 'suggest-' + suggestActive);
}
function renderEmptySuggestions() {
  const wrap = $('emptySuggest');
  if (!wrap) return;
  const q = filters.query.trim();
  if (!q) { wrap.innerHTML = ''; return; }
  const area = closestArea(q.toLowerCase());
  wrap.innerHTML = `<p class="suggest-heading">Suggested near you</p>
    <div class="empty-suggest-list">
    ${area ? `<button type="button" class="suggest-chip" data-suggest-area="${esc(area)}">${esc(area)} area</button>` : ''}
    ${nearestStudios(4).map(s => `<button type="button" class="suggest-chip" data-suggest-studio="${esc(s.id)}">${esc(s.name)} · ${esc(s.area)}</button>`).join('')}
    </div>`;
  wrap.querySelectorAll('[data-suggest-studio]').forEach(el =>
    el.addEventListener('click', () => openStudio(el.dataset.suggestStudio)));
  wrap.querySelectorAll('[data-suggest-area]').forEach(el =>
    el.addEventListener('click', () => pickSuggestion({ value: el.dataset.suggestArea })));
}

function syncSearchClear() {
  $('searchClear').hidden =!$('searchInput').value;
}
function clearAllFilters() {
  filters.query = ''; filters.area = 'All'; filters.rating = 0; filters.price = 9999; filters.openNow = false; filters.availableToday = false; filters.sort = userLocation ? 'distance' : 'rating'; filters.favouritesOnly = false;
  $('searchInput').value = '';
  $('ratingFilter').value = '0';
  $('priceFilter').value = '9999';
  $('openFilter').checked = false;
  const atf = $('availableTodayFilter'); if (atf) atf.checked = false;
  $('sortSelect').value = filters.sort;
  syncSearchClear();
  renderAreaChips();
  renderStudios();
  toast('Filters reset');
}

/* ---------- Studio detail (essentials only) ---------- */
let currentStudioId = null;
let walkinStudioId = null; // set only by the in-shop QR (?walkin=1)

function openStudio(id) {
  const s = findStudio(id);
  if (!s) { toast('Studio not found'); return; }
  rememberRecentStudio(id);
  if (!navRestoring && currentView !== 'studio') {
    const prev = currentView;
    const prevScroll = window.scrollY;
    const url = new URL(window.location.href);
    url.searchParams.set('studio', id);
    url.hash = '';
    navPush('studio', () => {
      currentStudioId = null;
      showViewInternal(prev, prevScroll);
    }, url.pathname + url.search);
  } else if (!navRestoring) {
    const url = new URL(window.location.href);
    url.searchParams.set('studio', id);
    url.hash = '';
    navReplaceUrl(url.pathname + url.search);
  }
  currentStudioId = id;
  const open = isOpenNow(s);
  const gallery = galleryOf(s);
  $('studioDetail').innerHTML = `
  <div class="detail-hero">
  <img src="${esc(imgAt(s.photo, 1400))}" srcset="${esc(imgSrcset(s.photo, [900, 1400, 1800]))}" sizes="(max-width: 1100px) 100vw, 1100px" alt="${esc(s.name)}" loading="eager" decoding="async" fetchpriority="high">
  <div class="shade"></div>
  <div class="detail-hero-text">
  <h2>${esc(s.name)} ${demoBadge(s)} <span class="verified-badge">✓ Verified Studio</span></h2>
  <p>${showRating(s) ? `<span class="rating">${s.rating.toFixed(1)} ★</span> ${s.reviews.toLocaleString('en-IN')} reviews · ` : 'New on Mudizo · '} ${esc(s.area)}${distanceLabel(s)? ' · ' + esc(distanceLabel(s)) : ''} · ${open? 'Open now' : 'Closed now'}</p>
  </div>
  </div>
  ${s.isDemo ? '<p class="demo-note">Demo studio · sample ratings & reviews</p>' : ''}
  <div class="detail-grid">
  <div>
  ${walkinStudioId === s.id ? `<div class="panel walkin-banner" id="walkinBanner">${walkinBannerHtml(s)}</div>` : ''}
  <div class="panel today-slots-panel" id="todaySlotsPanel">${todaySlotsHtml(s)}</div>
  <div class="detail-tabs" role="tablist" aria-label="Studio details">
  <button class="detail-tab is-active" type="button" role="tab" id="detailTab-services" aria-selected="true" aria-controls="detailPanel-services" data-detail-tab="services">Services</button>
  <button class="detail-tab" type="button" role="tab" id="detailTab-barbers" aria-selected="false" aria-controls="detailPanel-barbers" data-detail-tab="barbers" tabindex="-1">Barbers</button>
  <button class="detail-tab" type="button" role="tab" id="detailTab-reviews" aria-selected="false" aria-controls="detailPanel-reviews" data-detail-tab="reviews" tabindex="-1">Reviews${s.reviewsList.length ? ' (' + s.reviewsList.length + ')' : ''}</button>
  </div>
  <div class="panel detail-tab-panel" role="tabpanel" id="detailPanel-services" aria-labelledby="detailTab-services">
  <h3 class="sr-only">Services</h3>
  ${s.services.length? s.services.map(x => `
  <div class="service-row">
  <div><strong>${esc(x.name)}${x.isPopular ? ' <span class="popular-badge">Popular</span>' : ''}</strong><p>${x.duration} mins</p></div>
  <div class="service-side">
  <div class="service-price"><strong>${inr(x.price)}</strong></div>
  <button class="btn btn-ghost btn-sm" data-book-service="${esc(x.id)}">Book</button>
  </div>
  </div>`).join('')
  : '<p class="about">Services being added — online booking opens soon.</p>'}
  ${gallery.length? `<h3>Gallery</h3>
  <div class="gallery-strip">${gallery.map((u, i) =>
  `<img src="${esc(imgAt(u, 1000))}" srcset="${esc(imgSrcset(u, [460, 700, 1000]))}" sizes="230px" alt="${esc(s.name)} photo ${i + 1}" loading="lazy" decoding="async">`).join('')}</div>` : ''}
  </div>
  <div class="panel detail-tab-panel" role="tabpanel" id="detailPanel-barbers" aria-labelledby="detailTab-barbers" hidden>
  <h3 class="sr-only">Barbers</h3>
  ${s.barbers.length? s.barbers.map(b => `
  <div class="barber-row">
  <div class="barber-main"><img src="${esc(b.img)}" alt="${esc(b.name)}" loading="lazy" decoding="async"><div><strong>${esc(b.name)}</strong><p>${esc(b.role)}${b.exp? ' · ' + esc(b.exp) : ''}</p></div></div>
  <span class="stars" aria-label="Rated ${b.rating}">${stars(b.rating)}</span>
  </div>`).join('')
  : '<p class="about">Barber details coming soon.</p>'}
  </div>
  <div class="panel detail-tab-panel" role="tabpanel" id="detailPanel-reviews" aria-labelledby="detailTab-reviews" hidden>
  <h3 class="sr-only">Reviews</h3>
  ${s.reviewsList.length? s.reviewsList.map(r => `
  <div class="review"><strong>${esc(r.name)}</strong> <span class="stars">${stars(r.rating)}</span>${r.date? ` <span class="review-date">${esc(fmtReviewDate(r.date))}</span>` : ''}${r.text? `<p>${esc(r.text)}</p>` : ''}${r.reply? `<p class="review-reply">Studio reply: ${esc(r.reply)}</p>` : ''}</div>`).join('')
  : '<p class="about">No reviews yet. Reviews appear here after completed bookings.</p>'}
  </div>
  </div>
  <aside class="panel sticky-book">
  <p class="from">Services from <strong>${priceLabel(s)}</strong></p>
  ${s.offer? `<p class="offer-line">${esc(s.offer)}</p>` : ''}
  ${bookable(s)
 ? '<button class="btn btn-gold btn-block btn-lg" id="detailBookBtn" style="margin:14px 0">Book a slot</button>'
  : `<button class="btn btn-gold btn-block btn-lg" id="detailBookBtn" style="margin:14px 0" disabled>Services being added</button>
  <p class="about" style="margin-bottom:12px">Online booking opens soon.</p>`}
  <div class="info-row"><span>${esc(addressLine(s))}</span></div>
  <div class="info-row"><span>${esc(hoursLine(s))}</span></div>
  <div class="btn-row" style="justify-content:stretch">
  <a class="btn btn-ghost" style="flex:1" href="${esc(directionsUrl(s))}" target="_blank" rel="noopener">Directions</a>
  <button class="btn btn-ghost" style="flex:1" id="detailFavBtn" type="button">${s.dbId && favouriteIds.has(s.dbId)? '♥ Favourite' : '♡ Favourite'}</button>
  <button class="btn btn-ghost" style="flex:1" id="detailShareBtn" type="button">Share</button>
  </div>
  <button class="btn btn-ghost btn-block btn-sm report-studio-btn" id="reportStudioBtn" type="button">Report this studio</button>
  <p class="fine">Add a note while booking — messages stay in the app.</p>
  </aside>
  </div>
  <div class="mobile-book-bar">
  <span class="price-from">From<strong>${priceLabel(s)}</strong></span>
  ${bookable(s)
 ? '<button class="btn btn-gold js-detail-book">Book a slot</button>'
  : '<button class="btn btn-gold" disabled>Booking opens soon</button>'}
  </div>`;
  if (bookable(s)) $('detailBookBtn').addEventListener('click', () => startBooking(s.id));
  const favBtn = $('detailFavBtn');
  if (favBtn) favBtn.addEventListener('click', () => toggleFavourite(s.id, true));
  const shareBtn = $('detailShareBtn');
  if (shareBtn) shareBtn.addEventListener('click', () => shareStudioWhatsApp(s));
  const reportBtn = $('reportStudioBtn');
  if (reportBtn) reportBtn.addEventListener('click', () => openReportStudio(s));
  wireTodaySlots(s);
  wireWalkinBanner(s);
  if (!todayAvailLoaded) fetchTodayAvailability();
  $('studioDetail').querySelectorAll('[data-book-service]').forEach(btn =>
  btn.addEventListener('click', () => startBooking(s.id, btn.dataset.bookService)));
  $('studioDetail').querySelectorAll('.js-detail-book').forEach(btn =>
  btn.addEventListener('click', () => startBooking(s.id)));
  const detailTabs = [...$('studioDetail').querySelectorAll('[data-detail-tab]')];
  const selectDetailTab = (tab, focus) => {
    detailTabs.forEach(t => {
      const on = t === tab;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = $('detailPanel-' + t.dataset.detailTab);
      if (panel) panel.hidden = !on;
    });
    if (focus) tab.focus();
  };
  detailTabs.forEach((tab, i) => {
    tab.addEventListener('click', () => selectDetailTab(tab, false));
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = detailTabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + detailTabs.length) % detailTabs.length];
      selectDetailTab(next, true);
    });
  });
  watchReveal($('studioDetail'));
  showView('studio', { noPush: true });
}

/* ---------- Booking sheet ----------
  Fixed overlay: the page behind never scrolls or jumps. Each step
  slides in within the same sheet. Selecting auto-advances. */
/* Multi-service: serviceIds is the selection (1..5); serviceId
  stays as the first/primary service for older code paths. */
const booking = { studioId: null, serviceId: null, serviceIds: [], barberId: 'any', date: null, time: null, note: '', bookedForMode: 'myself', bookedForName: '', waitlistId: null, reschedule: null, commitment: false };
const MAX_SERVICES = 5;
let sheetStep = 1; // 1 Service · 2 Barber · 3 Date & time · 4 Details · 5 Done
let sheetOpen = false;
let advancing = false;
let advanceTimer = null;
let slotTimer = null;
function cancelAdvance() {
  clearTimeout(advanceTimer);
  advanceTimer = null;
  advancing = false;
}
let editingCustomer = false;
let lastBooking = null;
let returnFocus = null;
const STEP_LABELS = { 1: 'Choose services', 2: 'Choose your barber', 3: 'Pick date & time', 4: 'Verify & confirm', 5: 'Done' };

function nextDays(n) {
  /* IST calendar days: at 1 AM IST the device/UTC date may still
  be "yesterday" — booking always starts from the IST today. */
  const today = istToday();
  return Array.from({ length: n }, (_, i) => addDaysStr(today, i));
}
/* Deterministic demo "already booked" slots (demo mode only). */
function demoBooked(studioId, date, time, barberId) {
  const key = `${studioId}|${date}|${time}|${barberId}`;
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % 4 === 0;
}
/* Live booked slots from the booked_slots RPC, cached per studio+date.
  Value: array of {time:'HH:MM', barberDbId} or 'loading'. */
const bookedCache = {};
const bookedKey = (studio, date) => `${studio.dbId || studio.id}|${date}`;
async function fetchBookedSlots(studio, date, force = false) {
  if (demoMode ||!sb ||!studio.dbId) return;
  const key = bookedKey(studio, date);
  if (Array.isArray(bookedCache[key]) && !force) return;
  if (!Array.isArray(bookedCache[key])) bookedCache[key] = 'loading';
  const { data, error } = await sb.rpc('booked_slots', { p_studio_id: studio.dbId, p_date: date });
  bookedCache[key] = error? [] : (data || []).map(r => ({
  time: String(r.slot_time).slice(0, 5), barberDbId: r.barber_id,
  duration: Number(r.duration_min) || 30
  }));
}
const toMins = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
function slotTaken(studioId, date, time, barberId, durationMin = 30) {
  const studio = findStudio(studioId);
  if (!studio) return true;
  if (demoMode ||!studio.dbId) {
  const mine = getMyBookings().some(b => {
  const x = b.snapshot || {};
  if (!(x.status === 'confirmed' && x.studioId === studioId && x.date === date && x.time)) return false;
  const start = toMins(time), end = start + (Number(durationMin) || 30);
  return toMins(x.time) < end &&
  start < toMins(x.time) + (Number(x.totalDuration) || 30);
  });
  if (mine) return true;
  if (barberId!== 'any') return demoBooked(studioId, date, time, barberId);
  return studio.barbers.length > 0 &&
  studio.barbers.every(b => demoBooked(studioId, date, time, b.id));
  }
  const booked = bookedCache[bookedKey(studio, date)];
  if (!Array.isArray(booked)) return false; // still loading; grid shows loading state
  /* Overlap, not just same start time: a 60-min booking at 10:00
  also makes 10:30 Sold for that barber (server checks the same). */
  const start = toMins(time), end = start + (Number(durationMin) || 30);
  const overlapping = booked.filter(b =>
  toMins(b.time) < end && start < toMins(b.time) + (b.duration || 30));
  if (barberId!== 'any') {
  const barber = studio.barbers.find(b => b.id === barberId);
  return!!barber && overlapping.some(b => b.barberDbId === barber.dbId);
  }
  /* Any barber: Sold only when every barber is busy then. */
  if (!studio.barbers.length) return overlapping.length > 0;
  const busy = new Set(overlapping.map(b => b.barberDbId));
  return studio.barbers.every(b => busy.has(b.dbId));
}
function isPastSlot(date, time) {
  if (!date ||!time) return true;
  const today = istToday();
  if (date < today) return true;
  if (date > today) return false;
  /* Exactly at the slot time it is already gone (8:00 PM slot
  hides at 8:00 PM IST, still shows at 7:59 PM). */
  return toMins(time) * 60 <= istNowSeconds();
}
/* Slots a customer may still pick: future IST time only, and the
  service must finish by closing time. Past times are never
  shown at all (at 8 PM, earlier slots are hidden). */
function overlapsBreak(studio, time, durationMin = 30) {
  if (!studio || !studio.breakStart || !studio.breakEnd) return false;
  const start = toMins(time), end = start + (Number(durationMin) || 30);
  return start < toMins(studio.breakEnd) && toMins(studio.breakStart) < end;
}
function futureSlotTimes(studio, date, durationMin = 30) {
  const dur = Number(durationMin) || 30;
  return studioSlotTimes(studio).filter(t =>
 !isPastSlot(date, t) && toMins(t) + dur <= studio.closeHour * 60 &&
 !overlapsBreak(studio, t, dur));
}
const slotGroupOf = (t) => {
  const h = Number(String(t).split(':')[0]);
  return h < 12? 'Morning' : h < 17? 'Afternoon' : 'Evening';
};

/* ---------- Today's availability (visible without opening booking) ----------
  Booked times come from booked_slots / slot_availability RPCs, which
  return ONLY slot time + barber id + duration — never customer
  name/mobile. Sold = every barber busy at that time. */
let todayAvailLoaded = false;
let todayAvailLoading = false;
const todayStr = () => nextDays(1)[0];
async function fetchTodayAvailability(force = false) {
  if ((todayAvailLoaded && !force) || todayAvailLoading) return;
  if (demoMode ||!sb) { todayAvailLoaded = true; refreshAvailabilityUi(); return; }
  todayAvailLoading = true;
  const today = todayStr();
  try {
  const { data, error } = await sb.rpc('slot_availability', { p_date: today });
  if (error) throw error;
  STUDIOS.forEach(st => { if (st.dbId) bookedCache[bookedKey(st, today)] = []; });
  (data || []).forEach(r => {
  const st = STUDIOS.find(x => x.dbId === r.studio_id);
  if (!st) return;
  bookedCache[bookedKey(st, today)].push({
  time: String(r.slot_time).slice(0, 5), barberDbId: r.barber_id,
  duration: Number(r.duration_min) || 30
  });
  });
  } catch (e) {
  /* Migration not run yet: fall back to the per-studio RPC. */
  await Promise.all(STUDIOS.filter(st => st.dbId)
 .map(st => fetchBookedSlots(st, today).catch(() => {})));
  } finally {
  todayAvailLoading = false;
  todayAvailLoaded = true;
  refreshAvailabilityUi();
  }
}
function refreshAvailabilityUi() {
  if ($('view-home') && $('view-home').classList.contains('is-active')) {
  /* Update only the availability line on each card — the photo
  slider, scroll position and filters stay exactly as they are. */
  if (filters.availableToday) renderStudios(true);
  else document.querySelectorAll('[data-avail]').forEach(el => {
  const st = findStudio(el.dataset.avail);
  if (st) el.outerHTML = availabilityLineHtml(st);
  });
  }
  const panel = $('todaySlotsPanel');
  const s = currentStudioId && findStudio(currentStudioId);
  if (panel && s && $('view-studio').classList.contains('is-active')) {
  panel.innerHTML = todaySlotsHtml(s);
  wireTodaySlots(s);
  const banner = $('walkinBanner');
  if (banner && walkinStudioId === s.id) {
    banner.innerHTML = walkinBannerHtml(s);
    wireWalkinBanner(s);
  }
  }
}
/* Live SOLD updates: bookings table stays locked/private, so we
  poll the anon-safe availability RPCs (slot time + barber +
  duration only, never customer details) every 12 seconds while
  a relevant view or the booking sheet is open and visible, and
  immediately on focus/visibility return. A slot booked by one
  customer therefore shows SOLD to everyone else within about
  12 seconds, usually faster on refocus. */
let availPolling = false;
let soldNotice = null; // {studioId,date,time} selected slot just taken
async function pollAvailability() {
  if (availPolling || document.hidden || demoMode || !sb) return;
  const homeOpen = $('view-home') && $('view-home').classList.contains('is-active');
  const studioOpen = $('view-studio') && $('view-studio').classList.contains('is-active');
  const sheetRelevant = sheetOpen && sheetStep >= 3 && sheetStep <= 4 && booking.studioId;
  if (!homeOpen && !studioOpen && !sheetRelevant) return;
  availPolling = true;
  try {
  if (homeOpen || studioOpen) await fetchTodayAvailability(true);
  if (sheetRelevant) {
  const s = findStudio(booking.studioId);
  if (s && s.dbId && booking.date && !isClosedDay(s, booking.date)) {
  await fetchBookedSlots(s, booking.date, true);
  checkSelectedSlotStillFree(s);
  if (sheetOpen && sheetStep === 3) refreshSlotGrid(s);
  }
  }
  } catch (e) { /* next poll retries */ }
  finally { availPolling = false; }
}
function checkSelectedSlotStillFree(s) {
  if (!sheetOpen || !booking.time || !booking.date) return false;
  if (!slotTaken(s.id, booking.date, booking.time, booking.barberId, totalDuration())) return false;
  handleSlotJustBooked(s, booking.time);
  return true;
}
function handleSlotJustBooked(s, time) {
  soldNotice = { studioId: s.id, date: booking.date, time };
  booking.time = null;
  cancelAdvance();
  toast('That slot was just booked — pick another time.');
  if (sheetStep === 4) goStep(3, 'prev');
  else if (sheetStep === 3) refreshSlotGrid(s);
}
function soldNoticeHtml(s) {
  if (!soldNotice || soldNotice.studioId !== s.id || soldNotice.date !== booking.date) return '';
  return `<div class="sold-notice" role="alert">
  <strong>This slot was just booked</strong>
  <p>${fmtDate(soldNotice.date)} · ${fmtTime(soldNotice.time)} is SOLD. Pick another time, or join the waiting list.</p>
  <div class="btn-row">
  <button class="btn btn-gold btn-sm" data-sold-waitlist="${soldNotice.time}" type="button">Join waiting list (not confirmed)</button>
  <button class="btn btn-ghost btn-sm" data-sold-dismiss type="button">Choose another time</button>
  </div></div>`;
}
function todayAvailability(s) {
  const today = todayStr();
  const shortest = s.services.length
 ? Math.min(...s.services.map(x => x.duration || 30)) : 30;
  const closed = isClosedDay(s, today) || s.closedManually;
  /* Future IST slots only — past times never reach the card/strip. */
  const times = closed? [] : futureSlotTimes(s, today, shortest);
  const states = times.map(t => ({
  time: t,
  state: slotTaken(s.id, today, t, 'any', shortest)? 'sold' : 'free'
  }));
  const free = states.filter(x => x.state === 'free');
  return { today, states, free, next: free.length? free[0].time : null,
  closed, hasFuture: times.length > 0 };
}
function availabilityLineHtml(s) {
  if (!bookable(s)) return `<p class="avail-line avail-muted" data-avail="${esc(s.id)}">Booking opens soon</p>`;
  if (!todayAvailLoaded &&!demoMode)
  return `<p class="avail-line avail-muted" data-avail="${esc(s.id)}">Checking today's slots…</p>`;
  const a = todayAvailability(s);
  if (a.closed) return `<p class="avail-line avail-sold" data-avail="${esc(s.id)}">Closed today</p>`;
  if (!a.hasFuture) return `<p class="avail-line avail-sold" data-avail="${esc(s.id)}">No slots left today</p>`;
  if (!a.free.length) return `<p class="avail-line avail-sold" data-avail="${esc(s.id)}">SOLD out today</p>`;
  return `<p class="avail-line avail-free" data-avail="${esc(s.id)}">Next today ${fmtTime(a.next)} · ${a.free.length} slot${a.free.length === 1? '' : 's'}</p>`;
}

/* Walk-in QR (?studio=<slug>&walkin=1): the customer is already
   at the shop. Show the next chair that can actually be booked
   online (online chairs only) with an honest estimate — nothing
   is reserved until they confirm the booking. */
function walkinAvailability(s) {
  const today = todayStr();
  const shortest = s.services.length
    ? Math.min(...s.services.map(x => x.duration || 30)) : 30;
  const closedDay = isClosedDay(s, today);
  const closed = closedDay || s.closedManually;
  const nowMins = istNowSeconds() / 60;
  const beforeOpen = !closed && nowMins < s.openHour * 60;
  const afterClose = !closed && nowMins >= s.closeHour * 60;
  const onBreak = !closed && !!s.breakStart && !!s.breakEnd &&
    nowMins >= toMins(s.breakStart) && nowMins < toMins(s.breakEnd);
  const times = closed ? [] : futureSlotTimes(s, today, shortest);
  const online = s.barbers.filter(b => b.onlineEnabled !== false);
  const booked = bookedCache[bookedKey(s, today)];
  const states = times.map(t => {
    let sold;
    if (Array.isArray(booked) && online.length && online.length < s.barbers.length) {
      const start = toMins(t), end = start + shortest;
      const busy = new Set(booked
        .filter(b => toMins(b.time) < end && start < toMins(b.time) + (b.duration || 30))
        .map(b => b.barberDbId));
      sold = online.every(b => busy.has(b.dbId));
    } else {
      sold = slotTaken(s.id, today, t, 'any', shortest);
    }
    return { time: t, state: sold ? 'sold' : 'free' };
  });
  const nextIdx = states.findIndex(x => x.state === 'free');
  const next = nextIdx >= 0 ? states[nextIdx].time : null;
  const ahead = nextIdx > 0
    ? states.slice(0, nextIdx).filter(x => x.state === 'sold').length : 0;
  const waitMins = next
    ? Math.max(0, Math.round(toMins(next) - nowMins)) : null;
  return { today, shortest, closed, closedDay, beforeOpen, afterClose,
    onBreak, hasFuture: times.length > 0, states, next, ahead, waitMins };
}
function walkinBannerHtml(s) {
  const head = `<p class="walkin-banner-label">You&rsquo;re at ${esc(s.name)}</p>`;
  const loginHint = (authReady && !currentUser)
    ? '<p class="walkin-login-hint">No login needed for Steps 1–3 — login only at Step 4 to confirm.</p>' : '';
  if (!bookable(s))
    return `${head}<h3>Online booking opens soon</h3>
    <p>Please ask at the counter for your turn.</p>`;
  if (!todayAvailLoaded && !demoMode)
    return `${head}<h3>Checking the next available chair&hellip;</h3>
    <p>One moment.</p>
    <button class="btn btn-gold btn-block btn-lg" type="button" disabled>Checking&hellip;</button>`;
  const a = walkinAvailability(s);
  if (a.closed || !a.hasFuture || !a.next) {
    let title, why;
    if (a.closedDay) {
      title = 'Closed today';
      why = closedDayMessage(s, a.today).replace(/ — pick another day\.$/, '.');
    } else if (a.closed) {
      title = 'Closed today';
      why = 'This studio is closed right now.';
    } else if (a.onBreak) {
      title = 'On break · no slot left today';
      why = `Studio break until ${fmtTime(s.breakEnd)}, and no chair is free after that today.`;
    } else if (a.afterClose || !a.hasFuture) {
      title = 'Closed for today';
      why = 'No slots are left today.';
    } else {
      title = 'All chairs booked today';
      why = 'No chair is free for the rest of today.';
    }
    return `${head}<h3>${title}</h3>
    <p>${esc(why)} Book for tomorrow and skip the wait.</p>${loginHint}
    <button class="btn btn-gold btn-block btn-lg" type="button" data-walkin-tomorrow>Book for tomorrow</button>`;
  }
  const queue = a.ahead
    ? `${a.ahead} booked slot${a.ahead === 1 ? '' : 's'} before then · about ${a.waitMins} mins to wait (estimate only).`
    : (a.waitMins <= 5
      ? 'A chair may be free now (estimate only).'
      : `About ${a.waitMins} mins to the next chair (estimate only).`);
  const title = a.onBreak
    ? `On break · Est. next slot ${fmtTime(a.next)}`
    : a.beforeOpen
      ? `Closed now · Est. next slot ${fmtTime(a.next)}`
      : `Est. next slot today · ${fmtTime(a.next)}`;
  const context = a.onBreak
    ? `Studio break until ${fmtTime(s.breakEnd)}. `
    : a.beforeOpen
      ? `Studio opens at ${fmtTime(String(s.openHour).padStart(2, '0') + ':00')}. `
      : '';
  return `${head}<h3>${title}</h3>
  <p>${context}${queue} Your slot is locked only after you confirm — times can change until then.</p>${loginHint}
  <button class="btn btn-gold btn-block btn-lg" type="button" data-walkin-book="${a.next}">Book next available · ${fmtTime(a.next)}</button>`;
}
function wireWalkinBanner(s) {
  const banner = $('walkinBanner');
  if (!banner || walkinStudioId !== s.id) return;
  const bookBtn = banner.querySelector('[data-walkin-book]');
  if (bookBtn) bookBtn.addEventListener('click', async () => {
    /* Fresh check first: the chair may have just been taken. */
    await fetchTodayAvailability(true);
    const a = walkinAvailability(s);
    if (!a.next) { toast('That chair was just booked — please pick another time below.'); return; }
    startBooking(s.id, null, { date: a.today, time: a.next,
      noService: true, preselectDuration: a.shortest });
  });
  const tomBtn = banner.querySelector('[data-walkin-tomorrow]');
  if (tomBtn) tomBtn.addEventListener('click', () =>
    startBooking(s.id, null, { date: nextDays(2)[1], noService: true }));
}
function todaySlotsHtml(s) {
  if (!bookable(s))
  return '<h3>Today\'s slots</h3><p class="about">Online booking opens soon.</p>';
  if (!todayAvailLoaded &&!demoMode)
  return '<h3>Today\'s slots</h3><p class="about">Checking today\'s slots…</p>';
  const a = todayAvailability(s);
  const tomorrowBtn = `<button class="btn btn-gold btn-sm" data-tomorrow-book="${esc(s.id)}">Book for tomorrow →</button>`;
  if (a.closed)
  return `<h3>Today's slots</h3>
  <p class="avail-line avail-sold">Closed today — pick another day in booking.</p>
  <p style="margin-top:10px">${tomorrowBtn}</p>`;
  if (!a.hasFuture)
  return `<h3>Today's slots</h3>
  <p class="avail-line avail-sold">No slots left today — book for tomorrow.</p>
  <p style="margin-top:10px">${tomorrowBtn}</p>`;
  const head = a.free.length
 ? `<p class="avail-line avail-free">${a.free.length} slot${a.free.length === 1? '' : 's'} available today · next ${fmtTime(a.next)}</p>`
  : '<p class="avail-line avail-sold">Sold out today — try tomorrow in booking.</p>';
  const chips = a.states.map(x => x.state === 'free'
 ? `<button class="today-slot is-free" data-today-slot="${x.time}" aria-label="Book today at ${fmtTime(x.time)}">${fmtTime(x.time)}</button>`
  : `<span class="today-slot is-sold" aria-label="${fmtTime(x.time)} sold">${fmtTime(x.time)}<small>SOLD</small></span>`
  ).join('');
  return `<h3>Today's slots</h3>${head}
  <div class="today-slot-strip">${chips}</div>
  <p class="fine">Tap a time to start booking. SOLD = all barbers busy.</p>
  ${a.free.length? '' : `<p style="margin-top:8px">${tomorrowBtn}</p>`}`;
}
function wireTodaySlots(s) {
  const panel = $('todaySlotsPanel');
  if (!panel) return;
  panel.querySelectorAll('[data-today-slot]').forEach(btn =>
  btn.addEventListener('click', () =>
  startBooking(s.id, null, { date: todayStr(), time: btn.dataset.todaySlot })));
  panel.querySelectorAll('[data-tomorrow-book]').forEach(btn =>
  btn.addEventListener('click', () =>
  startBooking(s.id, null, { date: nextDays(2)[1] })));
}
const payAtShopHtml = (price) => `
  <div class="pay-at-shop">
  <span>Pay at shop</span><strong>${inr(price)}</strong>
  <small>Pay directly at the studio after your service. App payment will come in future — no advance needed now.</small>
  </div>`;
function selectedServices() {
  const s = findStudio(booking.studioId);
  if (!s) return [];
  const ids = (booking.serviceIds && booking.serviceIds.length)
 ? booking.serviceIds : (booking.serviceId? [booking.serviceId] : []);
  return ids.map(id => s.services.find(x => String(x.id) === String(id))).filter(Boolean);
}
function selectedService() {
  return selectedServices()[0] || null;
}
const totalPrice = () =>
  selectedServices().reduce((sum, x) => sum + (Number(x.price) || 0), 0);
const totalDuration = () =>
  selectedServices().reduce((sum, x) => sum + (Number(x.duration) || 30), 0) || 30;
const servicesLabel = () => selectedServices().map(x => x.name).join(' + ');

/* One service, one time: a component covered by a combo/package
   cannot be selected again as a single service (and vice versa).
   Components are mapped from the service name. */
function serviceComponents(x) {
  const n = ` ${String((x && x.name) || '').toLowerCase()} `;
  if (/royal|full package|complete grooming|grooming package|premium package/.test(n))
    return ['cut', 'beard', 'massage', 'styling', 'facial'];
  const out = [];
  const add = (c) => { if (!out.includes(c)) out.push(c); };
  if (/massage/.test(n)) add('massage');
  if (/facial|cleanup|clean-up|de-?tan|scrub/.test(n)) add('facial');
  if (/colour|color|dye|highlight/.test(n)) add('colour');
  if (/styling|blow|wash/.test(n)) add('styling');
  if (/beard|shave|\btrim\b/.test(n)) add('beard');
  if (/haircut|\bcut\b|kids|child/.test(n)) add('cut');
  else if (/\bhair\b/.test(n) && !out.length) add('cut');
  else if (/\bhair\b/.test(n) && out.includes('beard') && !/styling|colour|color|massage|facial/.test(n)) add('cut');
  if (!out.length) add('other:' + n.trim().replace(/\s+/g, ' '));
  return out;
}
window.__mudizoServiceComponents = serviceComponents;
function servicesOverlap(a, b) {
  const cb = serviceComponents(b);
  return serviceComponents(a).some(c => cb.includes(c));
}
function overlapWithSelection(candidate, picked) {
  return (picked || []).find(x => x.id !== candidate.id && servicesOverlap(x, candidate)) || null;
}
/* One booking = one person. A kids service cannot sit with
   adult-only services (beard/shave, colour, facial, adult cut,
   packages) and vice versa — family members book separately.
   Massage/styling are neutral and may accompany either. */
function isKidsService(x) {
  return /kids|child|junior/.test(String((x && x.name) || '').toLowerCase());
}
function isAdultOnlyService(x) {
  if (!x || isKidsService(x)) return false;
  const comps = serviceComponents(x);
  return comps.some(c => ['beard', 'colour', 'facial', 'cut'].includes(c));
}
function incompatibleWithSelection(candidate, picked) {
  const list = (picked || []).filter(x => x.id !== candidate.id);
  if (isKidsService(candidate) && list.some(isAdultOnlyService))
    return 'Adult services selected — book kids separately';
  if (isAdultOnlyService(candidate) && list.some(isKidsService))
    return 'Not for kids booking — book separately';
  return null;
}
window.__mudizoIncompatible = incompatibleWithSelection;

function bookingForConsistency() {
  const picked = selectedServices();
  const hasKids = picked.some(isKidsService);
  const hasAdult = picked.some(isAdultOnlyService);
  return { hasKids, hasAdult,
    childDisabled: hasAdult,
    myselfDisabled: hasKids,
    inconsistent: (hasAdult && booking.bookedForMode === 'child') ||
      (hasKids && booking.bookedForMode === 'myself') };
}
function normalizeBookedForMode() {
  const c = bookingForConsistency();
  if (c.hasAdult && booking.bookedForMode === 'child') {
    booking.bookedForMode = 'myself'; booking.bookedForName = '';
    return 'Adult services selected — booking set to Myself. Kids need a separate booking.';
  }
  if (c.hasKids && booking.bookedForMode === 'myself') {
    booking.bookedForMode = 'child';
    return 'Kids service selected — booking set to My child.';
  }
  return null;
}
window.__mudizoBookingForConsistency = bookingForConsistency;
function setSelectedServices(ids) {
  const studioForSel = findStudio(booking.studioId);
  const cleanIds = [];
  const cleanSvcs = [];
  [...new Set(ids)].forEach(id => {
    const svc = studioForSel && studioForSel.services.find(x => String(x.id) === String(id));
    if (svc && (overlapWithSelection(svc, cleanSvcs) || incompatibleWithSelection(svc, cleanSvcs))) return;
    cleanIds.push(svc ? svc.id : id);
    if (svc) cleanSvcs.push(svc);
  });
  booking.serviceIds = cleanIds.slice(0, MAX_SERVICES);
  booking.serviceId = booking.serviceIds[0] || null;
  /* Total time changed -> a picked slot may no longer fit
  (closing time / overlap). Drop it; step 3 recalculates. */
  if (booking.time && booking.date) {
  const s = findStudio(booking.studioId);
  if (!s ||!futureSlotTimes(s, booking.date, totalDuration()).includes(booking.time) ||
  slotTaken(s.id, booking.date, booking.time, booking.barberId, totalDuration())) {
  booking.time = null;
  }
  }
}
/* End time of a visit starting at `time` with the selected
  total duration: 10:00 + 75 mins -> "11:15 AM". */
function endTimeLabel(time, durationMin = totalDuration()) {
  if (!time) return '';
  const end = toMins(time) + (Number(durationMin) || 30);
  const hh = String(Math.floor(end / 60) % 24).padStart(2, '0');
  const mm = String(end % 60).padStart(2, '0');
  return fmtTime(`${hh}:${mm}`);
}
const timeRangeLabel = (time, durationMin) =>
  time? `${fmtTime(time)} – ${endTimeLabel(time, durationMin)}` : '';
function multiTotalHtml() {
  const picked = selectedServices();
  if (!picked.length)
  return '<span>Select at least one service</span>';
  return `<span>${esc(servicesLabel())}</span>
  <strong>${totalDuration()} mins · ${inr(totalPrice())}</strong>`;
}

/* ---------- Smart add-on suggestions ----------
  Keyword category per service; suggestions only ever point at
  services THIS studio actually offers and the customer has
  not picked yet. Nothing is forced — one tap adds, tap again
  in the list removes. */
function serviceCategory(x) {
  if (isKidsService(x)) return 'kids';
  const comps = serviceComponents(x);
  return comps.length === 1 ? comps[0] : 'combo';
}
const SUGGEST_AFTER = {
  cut: ['beard', 'massage', 'styling', 'facial'],
  beard: ['cut', 'massage', 'facial'],
  massage: ['cut', 'beard', 'facial'],
  facial: ['cut', 'beard', 'massage'],
  colour: ['cut', 'styling', 'massage'],
  styling: ['cut', 'beard'],
  combo: ['massage', 'facial'],
  kids: [],
  other: ['cut', 'beard', 'massage']
};
function suggestionServices(s) {
  const picked = selectedServices();
  if (!picked.length || picked.length >= MAX_SERVICES) return [];
  const pickedIds = new Set(picked.map(x => x.id));
  const wanted = [];
  picked.forEach(x => (SUGGEST_AFTER[serviceCategory(x)] || [])
 .forEach(c => { if (!wanted.includes(c)) wanted.push(c); }));
  const out = [];
  wanted.forEach(cat => {
  const hit = s.services.find(x =>
 !pickedIds.has(x.id) && serviceCategory(x) === cat && !overlapWithSelection(x, picked) && !incompatibleWithSelection(x, picked));
  if (hit &&!out.some(x => x.id === hit.id)) out.push(hit);
  });
  return out.slice(0, 3);
}
/* Popular combos, one tap — only when the studio offers every
  part and the customer has not already picked that exact set. */
const COMBOS = [
  { label: 'Cut + Trim', cats: ['cut', 'beard'] },
  { label: 'Cut + Trim + Massage', cats: ['cut', 'beard', 'massage'] },
  { label: 'Cut + Facial', cats: ['cut', 'facial'] }
];
function comboOptions(s) {
  const pickedIds = new Set(selectedServices().map(x => x.id));
  return COMBOS.map(combo => {
  const parts = combo.cats.map(cat =>
  s.services.find(x => serviceCategory(x) === cat));
  if (parts.some(x =>!x)) return null;
  if (parts.length === pickedIds.size &&
  parts.every(x => pickedIds.has(x.id))) return null;
  return {
  label: combo.label,
  ids: parts.map(x => x.id),
  price: parts.reduce((sum, x) => sum + (Number(x.price) || 0), 0),
  duration: parts.reduce((sum, x) => sum + (Number(x.duration) || 30), 0)
  };
  }).filter(Boolean).slice(0, 2);
}
function selectedBarberName() {
  if (booking.barberId === 'any') return 'Any barber';
  const s = findStudio(booking.studioId);
  const b = s && s.barbers.find(x => x.id === booking.barberId);
  return b? b.name : 'Any barber';
}

function startBooking(studioId, serviceId = null, opts = {}) {
  const s = findStudio(studioId);
  if (!s) return;
  if (!s.services.length) { toast('Services being added — online booking opens soon'); return; }
  booking.studioId = studioId;
  const wantedIds = (Array.isArray(opts.serviceIds)? opts.serviceIds : [])
 .filter(id => s.services.some(x => x.id === id));
  if (opts.noService && !wantedIds.length && !serviceId) {
    /* Walk-in QR: customer picks the service at Step 1 — do not
       silently preselect one for them. */
    booking.serviceIds = [];
    booking.serviceId = null;
  } else {
    setSelectedServices(wantedIds.length? wantedIds
    : [(serviceId && s.services.some(x => x.id === serviceId))
   ? serviceId : s.services[0].id]);
  }
  booking.barberId = (opts.barberId && s.barbers.some(b => b.id === opts.barberId)) ? opts.barberId : 'any';
  booking.waitlistId = opts.waitlistId || null;
  booking.reschedule = null;
  soldNotice = null;
  booking.note = '';
  booking.bookedForMode = 'myself';
  booking.bookedForName = '';
  booking.commitment = false;
  const dur = Number(opts.preselectDuration) || totalDuration();
  /* Start on the first day that actually has a free FUTURE slot, so
  opening the sheet at 8 PM doesn't land on a dead today. */
  booking.date = (opts.date && nextDays(7).includes(opts.date))? opts.date
  : nextDays(7).find(ds =>!isClosedDay(s, ds) &&
  futureSlotTimes(s, ds, dur).some(t =>!slotTaken(s.id, ds, t, 'any', dur)))
  || nextDays(7)[0];
  booking.time = (opts.time &&
  futureSlotTimes(s, booking.date, dur).includes(opts.time) &&
 !slotTaken(s.id, booking.date, opts.time, booking.barberId, dur))? opts.time : null;
  editingCustomer = false;
  lastBooking = null;
  /* Always start at Step 1 (services). A time tapped on the detail
  page or a service Book button only preselects — steps are never
  skipped, so the customer chooses services, then barber, then
  sees the chosen time at Step 3 before confirming. */
  sheetStep = (opts.step === 3 && selectedServices().length) ? 3 : 1;
  openSheet();
}

let sheetCloseTimer = null;
let sheetClosing = false;
function openSheet() {
  cancelAdvance();
  clearTimeout(slotTimer);
  clearTimeout(sheetCloseTimer);
  $('sheetBackdrop').classList.remove('is-closing');
  const s = findStudio(booking.studioId);
  $('sheetStudio').textContent = `${s.name} · ${s.area}`;
  returnFocus = document.activeElement;
  $('sheetBackdrop').hidden = false;
  document.body.classList.add('modal-open'); /* page behind cannot scroll */
  sheetOpen = true;
  sheetClosing = false;
  if (!navRestoring && !navHas('booking')) {
    navPush('booking', () => closeSheetInternal());
    for (let st = (booking.reschedule ? 4 : 2); st <= Math.min(sheetStep, 4); st++) {
      const prevStep = st - 1;
      navPush('booking-step', () => {
        if (!sheetClosing && sheetOpen) { sheetStep = prevStep; renderSheet('prev'); }
      });
    }
  }
  renderSheet('next');
  $('sheetClose').focus();
}
function closeSheet(after) {
  if (typeof after !== 'function') after = null; /* click-event guard */
  if (!sheetOpen) { if (after) after(); return; }
  if (!navRestoring && navHas('booking')) {
    sheetClosing = true;
    navCloseType('booking', after);
    return;
  }
  closeSheetInternal();
  if (after) after();
}
function closeSheetInternal() {
  if (!sheetOpen) return;
  sheetClosing = false;
  cancelAdvance();
  clearTimeout(slotTimer);
  sheetOpen = false;
  const backdrop = $('sheetBackdrop');
  const finish = () => {
  backdrop.hidden = true;
  backdrop.classList.remove('is-closing');
  document.body.classList.remove('modal-open');
  refreshBadges();
  if (returnFocus && returnFocus.focus) returnFocus.focus();
  };
  /* Slide/fade out in place instead of vanishing instantly. */
  if (reducedMotion()) { finish(); return; }
  backdrop.classList.add('is-closing');
  sheetCloseTimer = setTimeout(finish, 190);
}

function goStep(step, direction = 'next') {
  if (navRestoring) { sheetStep = step; renderSheet(direction); return; }
  if (step === 5) {
    /* Success: Back must close the sheet, never return to confirm. */
    const stepEntries = navStack.filter(e => e.type === 'booking-step').length;
    sheetClosing = true;
    if (stepEntries) {
      navUnwind(stepEntries, () => {
        sheetClosing = false; sheetStep = 5; renderSheet('next');
      });
    } else { sheetClosing = false; sheetStep = 5; renderSheet('next'); }
    return;
  }
  if (step > sheetStep && sheetOpen) {
    for (let st = sheetStep + 1; st <= step; st++) {
      const prevStep = st - 1;
      navPush('booking-step', () => {
        if (!sheetClosing && sheetOpen) { sheetStep = prevStep; renderSheet('prev'); }
      });
    }
    sheetStep = step;
    renderSheet(direction);
    return;
  }
  if (step < sheetStep && sheetOpen) {
    const stepEntries = navStack.filter(e => e.type === 'booking-step').length;
    const unwind = Math.min(stepEntries, sheetStep - step);
    if (unwind > 0) { navUnwind(unwind); return; }
  }
  sheetStep = step;
  renderSheet(direction);
}
/* Brief pause so the selection tick is visible, then slide to next step. */
function autoAdvance(step) {
  if (advancing) return;
  advancing = true;
  advanceTimer = setTimeout(() => {
  advancing = false;
  advanceTimer = null;
  if (!sheetOpen) return;
  /* The user may have changed the date in the meantime, clearing the
  chosen slot — never land on Details without a time. */
  if (step === 4 &&!booking.time) return;
  goStep(step, 'next');
  }, reducedMotion()? 0 : 220);
}

function renderSheet(direction = 'next') {
  const s = findStudio(booking.studioId);
  if (sheetStep === 4) normalizeBookedForMode();
  if (!s) return;
  const svcSel = selectedService();

  document.querySelectorAll('#sheetProgress span').forEach((seg, i) =>
  seg.classList.toggle('is-done', i < Math.min(sheetStep, 4)));
  $('sheetStepLabel').textContent = (booking.reschedule
 ? 'Pick a new date & time · same services, same booking ID'
 : sheetStep <= 4
 ? `Step ${sheetStep} of 4 · ${STEP_LABELS[sheetStep]}`
  : STEP_LABELS[5]);
  $('sheetTitle').textContent = sheetStep === 5? 'Booking confirmed'
 : booking.reschedule? 'Reschedule booking' : 'Book a slot';

  const body = $('sheetBody');
  body.innerHTML = `<div class="sheet-step ${direction === 'prev'? 'enter-prev' : 'enter-next'}">${stepHtml(s)}</div>`;
  body.scrollTop = 0; /* inside the sheet only — page never moves */
  wireStep(s);

  /* Footer stays fixed in the same place for every step. */
  const foot = $('sheetFoot');
  foot.style.display = sheetStep === 5? 'none' : 'flex';
  $('sheetBack').style.visibility = (sheetStep === 1 || booking.reschedule)? 'hidden' : 'visible';
  const picked = selectedServices();
  $('sheetTotal').innerHTML = picked.length
 ? `Pay at shop · ${picked.length} service${picked.length === 1? '' : 's'} · ${totalDuration()} mins<strong>${inr(totalPrice())}</strong>` : '';
  const next = $('sheetNext');
  next.textContent = booking.reschedule? 'Confirm new time ✓'
 : sheetStep === 4
 ? (!currentUser? 'Login to confirm' : 'Confirm booking ✓') : 'Next →';
  next.disabled = (sheetStep === 1 &&!picked.length) ||
  (sheetStep === 3 && (!booking.time || isPastSlot(booking.date, booking.time) || isClosedDay(s, booking.date))) ||
  (sheetStep === 4 && (!!blockedUntil() || (currentUser &&!emailVerified()) || bookingForConsistency().inconsistent || !picked.length || (currentUser && !booking.commitment)));
}

function stepHtml(s) {
  if (sheetStep === 1) {
  const picked = selectedServices();
  const pickedIds = new Set(picked.map(x => x.id));
  const suggestions = suggestionServices(s);
  const combos = comboOptions(s);
  return `
  ${booking.time ? `<p class="multi-hint">Selected time: <strong>${esc(fmtDate(booking.date))} · ${esc(fmtTime(booking.time))}</strong> — choose your services first, then barber. You will see this time again before confirming.</p>` : ''}
  <p class="multi-hint">Select one or more services — for example, Cut + Trim + Massage in one booking. The same service can be selected only once, even inside a combo. Total time is calculated, and the next slot starts only after your visit ends. One booking is for one person — kids and adult services need separate bookings.</p>
  ${combos.length? `<div class="combo-row">${combos.map((c, i) => `
  <button class="combo-chip" data-combo="${i}" type="button">
  <strong>★ ${esc(c.label)}</strong>
  <span>${c.duration} mins · ${inr(c.price)}</span>
  </button>`).join('')}</div>` : ''}
  <div class="option-list">${s.services.map(x => {
  const included = !pickedIds.has(x.id) && overlapWithSelection(x, picked);
  const incompatible = !pickedIds.has(x.id) && !included ? incompatibleWithSelection(x, picked) : null;
  return `
  <button class="option ${pickedIds.has(x.id)? 'is-selected' : ''} ${included || incompatible ? 'is-included' : ''}" data-service="${esc(x.id)}" aria-pressed="${pickedIds.has(x.id)}" ${included || incompatible ? 'aria-disabled="true"' : ''}>
  <span><strong>${esc(x.name)}${x.isPopular ? ' <span class="popular-badge">Popular</span>' : ''}</strong><p>${x.duration} mins${included ? ' · Already included in your selection' : incompatible ? ' · ' + esc(incompatible) : ''}</p></span>
  <span class="opt-price">${inr(x.price)}</span>
  <span class="check-mark">✓</span>
  </button>`; }).join('')}</div>
  ${suggestions.length? `<div class="suggest-box">
  <p class="suggest-title">Would you like to add these too?</p>
  <div class="suggest-row">${suggestions.map(x => `
  <button class="suggest-chip" data-suggest="${esc(x.id)}" type="button">
  + ${esc(x.name)}<span>${x.duration} mins · ${inr(x.price)}</span>
  </button>`).join('')}</div>
  </div>` : ''}
  <div class="multi-total" id="multiTotal">${multiTotalHtml()}</div>`;
  }
  if (sheetStep === 2) {
  const options = [{ id: 'any', name: 'Any barber', role: 'First available — fastest', rating: null },...s.barbers];
  return `<p class="multi-hint">Barber preference · subject to availability.</p>
  <div class="option-list">${options.map(b => `
  <button class="option ${booking.barberId === b.id? 'is-selected' : ''}${b.onlineEnabled === false ? ' is-offline-barber' : ''}" data-barber="${esc(b.id)}" aria-pressed="${booking.barberId === b.id}"${b.onlineEnabled === false ? ' disabled aria-disabled="true"' : ''}>
  <span><strong>${esc(b.name)}</strong>${b.onlineEnabled === false ? ' <span class="barber-off-tag">Not taking online bookings</span>' : ''}<p>${esc(b.role)}${b.exp? ' · ' + esc(b.exp) : ''}</p></span>
  ${b.rating? `<span class="stars">${stars(b.rating)}</span>` : ''}
  <span class="check-mark">✓</span>
  </button>`).join('')}</div>`;
  }
  if (sheetStep === 3) {
  return `
  <div class="date-strip" id="bookingDates">${nextDays(7).map((ds, i) => {
  const [yy, mm, dd] = ds.split('-').map(Number);
  const d = new Date(Date.UTC(yy, mm - 1, dd));
  const closed = isClosedDay(s, ds);
  return `<button class="date-btn ${booking.date === ds? 'is-selected' : ''} ${closed? 'is-closed' : ''}" data-date="${ds}"${closed? ` aria-label="${fmtDate(ds)} — studio closed"` : ''}>
  <small>${i === 0? 'Today' : d.toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</small>
  <strong>${dd}</strong><span>${isHoliday(s, ds)? 'Holiday' : d.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' })}</span>
  </button>`;
  }).join('')}</div>
  <p class="sheet-subhead">Pick a time · ${totalDuration()} mins</p>
  <p class="slot-duration-note" id="slotSummary">${esc(servicesLabel())} · ${totalDuration()} mins${booking.time? ` · <strong>${esc(timeRangeLabel(booking.time))}</strong>` : ''}</p>
  <div class="slot-groups" id="bookingSlots">${slotsHtml(s)}</div>`;
  }
  if (sheetStep === 4) {
  const svcSel = selectedService();
  const legacy = getCustomer();
  const blocked = blockedUntil();
  let details;
  if (!sb || demoMode) {
  details = `<div class="verify-card warn">
  <strong>Booking verification unavailable</strong>
  <p>Live booking could not be reached right now. Please check your internet and try again shortly — guest booking is closed to stop fake bookings.</p>
  </div>`;
  } else if (!authReady || profileLoading) {
  details = `<div class="verify-card"><strong>Checking login…</strong><p>One moment.</p></div>`;
  } else if (!currentUser) {
  details = `<div class="verify-card">
  <strong>Small verification to book</strong>
  <p>Login with Google so fake bookings with random numbers cannot be made. Your mobile number will be linked to your account.</p>
  <button class="btn btn-google btn-block" id="sheetGoogleLogin" type="button"><span class="google-g" aria-hidden="true">G</span> Continue with Google</button>
  <p class="fine">Your choices are saved — the slot locks only after login and confirm.</p>
  </div>`;
  } else if (blocked) {
  details = `<div class="verify-card warn">
  <strong>Booking blocked</strong>
  <p>Repeated no-shows: booking is blocked until ${esc(blocked.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }))}. Please contact support through the app if this is a mistake.</p>
  </div>`;
  } else if (!emailVerified()) {
  details = `<div class="verify-card warn">
  <strong>Email not verified</strong>
  <p>Please verify your email (${esc(currentUser.email || '')}) first, then login again to book.</p>
  </div>`;
  } else if (!verificationReady) {
  details = `<div class="verify-card warn">
  <strong>Verification update pending</strong>
  <p>Booking verification is being switched on. Please try again shortly.</p>
  </div>`;
  } else if (!profileMobile()) {
  details = `<div class="verify-card">
  <strong>✓ ${esc(profileName())}</strong>
  <p>${esc(currentUser.email || '')} · Google verified</p>
  </div>
  <div class="sheet-form">
  <label>Your name *<input id="custName" type="text" maxlength="60" placeholder="e.g. Arjun Kumar" autocomplete="name" aria-required="true" aria-describedby="errName" value="${esc(profileName() || (legacy? legacy.name : ''))}"><small class="err" id="errName" role="alert"></small></label>
  <label>Mobile number *<input id="custPhone" type="tel" inputmode="numeric" maxlength="10" placeholder="10-digit mobile" autocomplete="tel" aria-required="true" aria-describedby="errPhone" value="${esc(legacy? legacy.phone : '')}"><small class="err" id="errPhone" role="alert"></small></label>
  <p class="fine">Linked to your account · change once in 30 days.</p>
  </div>`;
  } else {
  details = `<div class="saved-customer verified">
  <div><strong>✓ ${esc(profileName())}</strong>
  <p>${esc(currentUser.email || '')}<br>+91 ${esc(profileMobile())} · linked to your account</p></div>
  </div>`;
  }
  return `
  ${details}
  <div class="sheet-form family-box">
  <p class="family-title">Who is this booking for?</p>
  <div class="family-row" role="radiogroup" aria-label="Booking for">
  <button type="button" class="family-chip ${booking.bookedForMode === 'myself'? 'is-selected' : ''} ${selectedServices().some(isKidsService) ? 'is-disabled' : ''}" data-booked-for="myself" role="radio" aria-checked="${String(booking.bookedForMode === 'myself')}" ${selectedServices().some(isKidsService) ? 'aria-disabled="true"' : ''}>Myself</button>
  <button type="button" class="family-chip ${booking.bookedForMode === 'child'? 'is-selected' : ''} ${selectedServices().some(isAdultOnlyService) ? 'is-disabled' : ''}" data-booked-for="child" role="radio" aria-checked="${String(booking.bookedForMode === 'child')}" ${selectedServices().some(isAdultOnlyService) ? 'aria-disabled="true"' : ''}>My child</button>
  <button type="button" class="family-chip ${booking.bookedForMode === 'other'? 'is-selected' : ''}" data-booked-for="other" role="radio" aria-checked="${String(booking.bookedForMode === 'other')}">Someone else</button>
  </div>
  ${selectedServices().some(isKidsService) && booking.bookedForMode === 'myself'? '<p class="fine">Kids service selected — please choose My child so the studio knows.</p>' : ''}
  ${selectedServices().some(isAdultOnlyService)? '<p class="fine">Adult services selected — kids need a separate booking.</p>' : ''}
  ${booking.bookedForMode !== 'myself'? `<label>${booking.bookedForMode === 'child' ? 'Child name *' : 'Their name *'}
  <input id="bookedForName" type="text" maxlength="60" placeholder="${booking.bookedForMode === 'child' ? 'e.g. Aarav, age 8' : 'e.g. Appa / Anna / Son name'}" aria-required="true" aria-describedby="errBookedFor" value="${esc(booking.bookedForName || '')}">
  <small class="err" id="errBookedFor" role="alert"></small>
  <small class="fine">Family members need separate bookings.</small>
  </label>` : ''}
  </div>
  <div class="sheet-form">
  <label>Note for the studio (optional)
  <textarea id="custNote" maxlength="200" rows="2" placeholder="e.g. Please keep it short on the sides" aria-describedby="errNote">${esc(booking.note || '')}</textarea>
  <small class="err" id="errNote" role="alert"></small>
  <small class="fine">No phone numbers, please.</small>
  </label>
  </div>
  <div class="summary">
  <div><span>Studio</span><strong>${esc(s.name)}, ${esc(s.area)} ${demoBadge(s)}</strong></div>
  <div><span>Services</span><strong>${esc(servicesLabel())}</strong></div>
  <div><span>Total time</span><strong>${totalDuration()} mins</strong></div>
  <div><span>Barber</span><strong>${esc(selectedBarberName())}</strong></div>
  <p class="fine">Barber preference · subject to availability.</p>
  <div><span>When</span><strong>${fmtDate(booking.date)} · ${esc(timeRangeLabel(booking.time))}</strong></div>
  ${booking.bookedForMode !== 'myself' && booking.bookedForName? `<div><span>Booking for</span><strong>${esc(booking.bookedForName)}</strong></div>` : ''}
  </div>
  ${payAtShopHtml(totalPrice())}
  <label class="commitment-check"><input type="checkbox" id="commitmentCheck" ${booking.commitment ? 'checked' : ''}>
  <span>I'll arrive 5 mins early — or cancel in the app if my plans change.</span></label>
  <p class="fine" style="text-align:center">Max 2 upcoming bookings per account.</p>`;
  }
  /* Step 5 — Done, still inside the same sheet */
  const b = lastBooking;
  return `
  <div class="success-wrap"><div class="confetti" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div><div class="success-ico">✓</div></div>
  <h3 class="done-title">You're booked!</h3>
  <p class="done-sub">Show this booking ID at the studio.</p>
  <div class="summary">
  <div><span>Booking ID</span><strong>${esc(b.id)}</strong></div>
  <div><span>Studio</span><strong>${esc(b.studioName)}, ${esc(b.area)}</strong></div>
  <div><span>Services</span><strong>${esc(b.serviceNames || b.serviceName)} with ${esc(b.barberName)}</strong></div>
  <div><span>When</span><strong>${fmtDate(b.date)} · ${esc(timeRangeLabel(b.time, b.totalDuration || b.duration))}${b.totalDuration? ` (${b.totalDuration} mins)` : ''}</strong></div>
  </div>
  ${payAtShopHtml(b.price)}
  <button class="btn btn-ghost btn-block" id="doneWhatsApp" type="button" style="margin-top:12px">Send confirmation to WhatsApp</button>
  <button class="btn btn-ghost btn-block" id="doneCalendar" type="button" style="margin-top:8px">Add to Calendar</button>
  <div class="btn-row">
  <button class="btn btn-gold" id="doneBookings">View my bookings</button>
  <button class="btn btn-ghost" id="doneClose">Done</button>
  </div>`;
}

/* Next day (within the 7-day window) that is not weekly-off. */
function nextBookableDate(s, afterDate) {
  return nextDays(7).find(ds => ds > afterDate &&!isClosedDay(s, ds)) || null;
}
function nextDayBtnHtml(s) {
  const nd = nextBookableDate(s, booking.date);
  if (!nd) return '';
  const label = nd === nextDays(2)[1]
 ? 'Book for tomorrow →'
  : `Book ${fmtDate(nd)} →`;
  return `<p class="no-slots-action"><button class="btn btn-gold btn-sm" data-next-day="${nd}">${label}</button></p>`;
}
function slotsHtml(s) {
  if (isClosedDay(s, booking.date))
  return `<p class="no-slots closed-day-msg">${esc(closedDayMessage(s, booking.date))}</p>${nextDayBtnHtml(s)}`;
  if (!demoMode && s.dbId && bookedCache[bookedKey(s, booking.date)] === 'loading') {
  return `<p class="no-slots">Loading available slots…</p>`;
  }
  /* Total duration of ALL selected services: a 75-min visit
  needs 75 free minutes, so starts that would overlap a
  booking or run past closing are Sold / hidden. */
  const dur = totalDuration();
  /* FUTURE slots only (IST): past times and slots that would run
  past closing are not shown at all — the list stays short. */
  const times = futureSlotTimes(s, booking.date, dur);
  if (!times.length) {
  const msg = booking.date === istToday()
 ? 'No slots left today — book for tomorrow.'
  : 'No slots left on this date — please pick another day.';
  return `<p class="no-slots sold-out-note">${msg}</p>${nextDayBtnHtml(s)}`;
  }
  const stateOf = (t) =>
  slotTaken(s.id, booking.date, t, booking.barberId, dur)? 'sold' : 'free';
  const anyFree = times.some(t => stateOf(t) === 'free');
  /* Future SOLD times stay visible (ticket style); past times
  are gone, so a sold-out evening reads short and clear. */
  const note = anyFree? ''
  : `<p class="no-slots sold-out-note">Sold out on this date — please pick another day.</p>${nextDayBtnHtml(s)}`;
  const chip = (t) => stateOf(t) === 'free'
 ? `<button class="slot ${booking.time === t? 'is-selected' : ''}" data-time="${t}" aria-label="Book ${esc(timeRangeLabel(t, dur))}">${fmtTime(t)}</button>`
  : `<button class="slot is-taken is-sold" data-waitlist-time="${t}" type="button" aria-label="${fmtTime(t)} sold — tap to join waiting list, not confirmed">${fmtTime(t)}<small class="slot-tag">SOLD</small></button>`;
  const groups = ['Morning', 'Afternoon', 'Evening']
 .map(g => ({ g, list: times.filter(t => slotGroupOf(t) === g) }))
 .filter(x => x.list.length);
  return soldNoticeHtml(s) + note + groups.map(x => `
  <div class="slot-group">
  <p class="slot-group-title">${x.g}</p>
  <div class="slot-grid">${x.list.map(chip).join('')}</div>
  </div>`).join('');
}

/* Wire slot chips + "book for tomorrow" switch inside the sheet. */
function wireSlotArea(s) {
  const grid = $('bookingSlots');
  if (!grid) return;
  grid.querySelectorAll('[data-time]:not(:disabled)').forEach(btn =>
  btn.addEventListener('click', () => {
  if (isPastSlot(booking.date, btn.dataset.time)) {
  refreshSlotGrid(s);
  toast('That time has passed — please choose another slot.');
  return;
  }
  booking.time = btn.dataset.time;
  grid.querySelectorAll('[data-time]').forEach(b => b.classList.toggle('is-selected', b === btn));
  const sum = $('slotSummary');
  if (sum) sum.innerHTML = `${esc(servicesLabel())} · ${totalDuration()} mins · <strong>${esc(timeRangeLabel(booking.time))}</strong>`;
  $('sheetNext').disabled = false;
  if (!booking.reschedule) autoAdvance(4);
  }));
  grid.querySelectorAll('[data-waitlist-time]').forEach(btn =>
  btn.addEventListener('click', () => joinWaitlist(s, btn.dataset.waitlistTime, btn)));
  grid.querySelectorAll('[data-sold-waitlist]').forEach(btn =>
  btn.addEventListener('click', () => joinWaitlist(s, btn.dataset.soldWaitlist, btn)));
  grid.querySelectorAll('[data-sold-dismiss]').forEach(btn =>
  btn.addEventListener('click', () => { soldNotice = null; refreshSlotGrid(s); }));
  grid.querySelectorAll('[data-next-day]').forEach(btn =>
  btn.addEventListener('click', () => pickBookingDate(s, btn.dataset.nextDay)));
}
function refreshSlotGrid(s) {
  const grid = $('bookingSlots');
  if (!grid ||!sheetOpen || sheetStep!== 3) return;
  grid.innerHTML = slotsHtml(s);
  grid.classList.remove('is-updating');
  wireSlotArea(s);
  $('sheetNext').disabled =!booking.time || isClosedDay(s, booking.date);
}
function pickBookingDate(s, ds) {
  if (!ds) return;
  cancelAdvance(); /* a slot picked just before must not auto-advance now */
  booking.date = ds;
  booking.time = null;
  soldNotice = null;
  $('sheetNext').disabled = true;
  const body = $('sheetBody');
  body.querySelectorAll('[data-date]').forEach(b =>
  b.classList.toggle('is-selected', b.dataset.date === ds));
  /* Slots refresh in place with a fade — nothing else moves. */
  const grid = $('bookingSlots');
  if (grid) grid.classList.add('is-updating');
  clearTimeout(slotTimer);
  slotTimer = setTimeout(async () => {
  if (!sheetOpen || sheetStep!== 3) return;
  if (!isClosedDay(s, booking.date)) await fetchBookedSlots(s, booking.date);
  refreshSlotGrid(s);
  }, reducedMotion()? 0 : 140);
}

function wireStep(s) {
  const body = $('sheetBody');
  if (sheetStep === 1) {
  /* Multi-select: tap toggles a service in/out. No auto-advance
  here — customer adds everything they need, then Next. The
  whole step re-renders so suggestions/combos/total stay
  live, without the sheet moving. */
  const refreshStep1 = () => {
  const scroll = body.scrollTop;
  renderSheet('next');
  $('sheetBody').scrollTop = scroll;
  };
  body.querySelectorAll('[data-service]').forEach(btn =>
  btn.addEventListener('click', () => {
  const svc0 = s.services.find(x => String(x.id) === String(btn.dataset.service));
  const id = svc0 ? svc0.id : btn.dataset.service;
  const ids = [...booking.serviceIds];
  const hadTime = booking.time;
  if (ids.some(x => String(x) === String(id))) {
  setSelectedServices(ids.filter(x => String(x) !== String(id)));
  } else {
  const svc = svc0;
  const incompat = svc && incompatibleWithSelection(svc, selectedServices());
  if (incompat) { toast(incompat); return; }
  if (svc && overlapWithSelection(svc, selectedServices())) {
  /* Switch variant: tapping an already-included service (e.g.
     Premium Haircut while Classic is picked) swaps it in,
     instead of trapping the customer on the first choice. */
  const kept = selectedServices().filter(x => !servicesOverlap(x, svc)).map(x => x.id);
  setSelectedServices([...kept, id]);
  refreshStep1();
  toast('Changed to ' + svc.name);
  return;
  }
  if (ids.length >= MAX_SERVICES) {
  toast(`Maximum ${MAX_SERVICES} services in one booking`);
  return;
  }
  setSelectedServices([...ids, id]);
  }
  refreshStep1();
  if (hadTime && !booking.time)
  toast('That selected time no longer fits these services — please choose another time at Step 3.');
  }));
  body.querySelectorAll('[data-suggest]').forEach(btn =>
  btn.addEventListener('click', () => {
  const svc = s.services.find(x => x.id === btn.dataset.suggest);
  const incompatS = svc && incompatibleWithSelection(svc, selectedServices());
  if (incompatS) { toast(incompatS); return; }
  if (svc && overlapWithSelection(svc, selectedServices())) {
  toast('Already included in your selection');
  return;
  }
  if (booking.serviceIds.length >= MAX_SERVICES) {
  toast(`Maximum ${MAX_SERVICES} services in one booking`);
  return;
  }
  const hadTime = booking.time;
  setSelectedServices([...booking.serviceIds, btn.dataset.suggest]);
  refreshStep1();
  if (hadTime && !booking.time)
  toast('That selected time no longer fits these services — please choose another time at Step 3.');
  }));
  body.querySelectorAll('[data-combo]').forEach(btn =>
  btn.addEventListener('click', () => {
  const combo = comboOptions(s)[Number(btn.dataset.combo)];
  if (!combo) return;
  const hadTime = booking.time;
  setSelectedServices(combo.ids);
  refreshStep1();
  if (hadTime && !booking.time)
  toast('That selected time no longer fits these services — please choose another time at Step 3.');
  }));
  }
  if (sheetStep === 2) {
  body.querySelectorAll('[data-barber]').forEach(btn =>
  btn.addEventListener('click', () => {
  booking.barberId = btn.dataset.barber;
  /* Keep a preselected time when it still fits this barber and the
  total duration; only clear it when it truly no longer works. */
  if (booking.time && booking.date &&
  (!futureSlotTimes(s, booking.date, totalDuration()).includes(booking.time) ||
  slotTaken(s.id, booking.date, booking.time, booking.barberId, totalDuration()))) {
  booking.time = null;
  toast('That selected time is not available with this barber — please choose another time.');
  }
  body.querySelectorAll('[data-barber]').forEach(b => b.classList.toggle('is-selected', b === btn));
  autoAdvance(3);
  }));
  }
  if (sheetStep === 3) {
  /* Load live booked slots for this date, then refresh grid in place. */
  if (!demoMode && s.dbId &&!isClosedDay(s, booking.date) &&!Array.isArray(bookedCache[bookedKey(s, booking.date)])) {
  fetchBookedSlots(s, booking.date).then(() => refreshSlotGrid(s));
  }
  wireSlotArea(s);
  body.querySelectorAll('[data-date]').forEach(btn =>
  btn.addEventListener('click', () => {
  if (booking.date!== btn.dataset.date) pickBookingDate(s, btn.dataset.date);
  }));
  }
  if (sheetStep === 4) {
  const g = $('sheetGoogleLogin');
  if (g) g.addEventListener('click', loginWithGoogle);
  body.querySelectorAll('[data-booked-for]').forEach(btn =>
  btn.addEventListener('click', () => {
  if (btn.dataset.bookedFor === 'child' && selectedServices().some(isAdultOnlyService)) {
    toast('Adult services selected — kids need a separate booking. Use Back to change services.');
    return;
  }
  if (btn.dataset.bookedFor === 'myself' && selectedServices().some(isKidsService)) {
    toast('Kids service selected — please choose My child.');
    return;
  }
  booking.bookedForMode = btn.dataset.bookedFor;
  if (booking.bookedForMode === 'myself') booking.bookedForName = '';
  renderSheet('next');
  const input = $('bookedForName');
  if (input) input.focus();
  }));
  const forEl = $('bookedForName');
  if (forEl) forEl.addEventListener('input', () => {
  booking.bookedForName = forEl.value.slice(0, 60);
  const err = $('errBookedFor');
  if (err) err.textContent = '';
  });
  const commitEl = $('commitmentCheck');
  if (commitEl) commitEl.addEventListener('change', () => {
  booking.commitment = commitEl.checked;
  const nextBtn = $('sheetNext');
  if (nextBtn) nextBtn.disabled = !booking.commitment || !!blockedUntil() ||
    (currentUser && !emailVerified()) || bookingForConsistency().inconsistent ||
    !selectedServices().length;
  });
  const noteEl = $('custNote');
  if (noteEl) noteEl.addEventListener('input', () => {
  booking.note = noteEl.value.slice(0, 200);
  const err = $('errNote');
  if (err) err.textContent = hasContactInfo(booking.note)? CONTACT_MSG : '';
  });
  }
  if (sheetStep === 5) {
  $('doneClose').addEventListener('click', closeSheet);
  $('doneBookings').addEventListener('click', () => closeSheet(() => showView('bookings')));
  const waBtn = $('doneWhatsApp');
  if (waBtn) waBtn.addEventListener('click', () => shareBookingWhatsApp(lastBooking, lastBooking && lastBooking.id));
  const calBtn = $('doneCalendar');
  if (calBtn) calBtn.addEventListener('click', () => downloadBookingIcs(lastBooking, lastBooking && lastBooking.id));
  }
}

function sheetNextAction() {
  cancelAdvance();
  if (sheetStep < 4) {
  if (sheetStep === 1 &&!selectedServices().length) { toast('Please select at least one service'); return; }
  if (sheetStep === 3 && isClosedDay(findStudio(booking.studioId), booking.date)) { toast(closedDayMessage(findStudio(booking.studioId))); return; }
  if (sheetStep === 3 && booking.time && isPastSlot(booking.date, booking.time)) {
  booking.time = null;
  refreshSlotGrid(findStudio(booking.studioId));
  toast('That time has passed — please choose another slot.');
  return;
  }
  if (sheetStep === 3 &&!booking.time) { toast('Please pick a time slot'); return; }
  if (sheetStep === 3 && booking.time &&
  slotTaken(booking.studioId, booking.date, booking.time, booking.barberId, totalDuration())) {
  handleSlotJustBooked(findStudio(booking.studioId), booking.time); return;
  }
  if (booking.reschedule && sheetStep === 3) { confirmReschedule(); return; }
  goStep(sheetStep + 1, 'next');
  return;
  }
  if (sheetStep === 4) { if (booking.reschedule) confirmReschedule(); else confirmBooking(); }
}

let __confirmInFlight = false;
async function confirmBooking() {
  if (__confirmInFlight) return;
  if (!navigator.onLine) { toast('You are offline — reconnect to confirm your booking.'); return; }
  __confirmInFlight = true;
  try { return await confirmBookingInner(); }
  finally { __confirmInFlight = false; }
}
async function confirmBookingInner() {
  if (booking.reschedule) { confirmReschedule(); return; }
  const s = findStudio(booking.studioId);
  if (!s) return;
  if (isClosedDay(s, booking.date)) { toast(closedDayMessage(s, booking.date)); booking.time = null; goStep(3, 'prev'); return; }
  if (!booking.time || isPastSlot(booking.date, booking.time)) {
  booking.time = null;
  toast('That time has passed — please choose another slot.');
  goStep(3, 'prev');
  return;
  }
  if (!sb || demoMode ||!s.dbId) {
  toast('Live booking unavailable right now — please try again shortly.');
  return;
  }
  if (!currentUser) { loginWithGoogle(); return; }
  if (!booking.commitment) { toast('Please tick the arrival promise to confirm.'); return; }
  if (blockedUntil()) { toast(friendlyVerifyError({ message: 'booking_blocked' })); return; }
  if (!emailVerified()) { toast(friendlyVerifyError({ message: 'email_not_verified' })); return; }
  if (!verificationReady) { toast('Verification update is not live yet — please try again shortly.'); return; }

  const next = $('sheetNext');
  next.disabled = true;
  next.textContent = 'Booking…';
  try {
  /* First booking: save + link the mobile to this account. */
  if (!profileMobile()) {
  const nameEl = $('custName');
  const phoneEl = $('custPhone');
  const name = nameEl? nameEl.value.trim() : profileName();
  const phone = phoneEl? phoneEl.value.trim() : '';
  let ok = true;
  if ($('errName')) $('errName').textContent = name.length >= 2? '' : 'Please enter your name';
  if (nameEl && name.length >= 2) nameEl.removeAttribute('aria-invalid');
  if (nameEl && name.length < 2) nameEl.setAttribute('aria-invalid', 'true');
  if (name.length < 2) ok = false;
  if ($('errPhone')) $('errPhone').textContent = /^[6-9]\d{9}$/.test(phone)? '' : 'Enter a valid 10-digit mobile number';
  if (phoneEl) {
  if (/^[6-9]\d{9}$/.test(phone)) phoneEl.removeAttribute('aria-invalid');
  else phoneEl.setAttribute('aria-invalid', 'true');
  }
  if (!/^[6-9]\d{9}$/.test(phone)) ok = false;
  if (!ok) { (name.length < 2? nameEl : phoneEl)?.focus(); return; }
  try {
  await saveProfileMobile(phone, name);
  } catch (e) {
  const message = friendlyVerifyError(e);
  if ($('errPhone') && /mobile|number/i.test(message)) $('errPhone').textContent = message;
  toast(message);
  return;
  }
  renderSheet('next'); /* now shows the verified card */
  const freshNext = $('sheetNext');
  freshNext.disabled = true;
  freshNext.textContent = 'Booking…';
  }

  const forEl = $('bookedForName');
  if (forEl) booking.bookedForName = forEl.value.trim().slice(0, 60);
  const bookedFor = booking.bookedForMode !== 'myself'
 ? (booking.bookedForName || '').trim() : '';
  const modeMsg = normalizeBookedForMode();
  if (modeMsg) { renderSheet('next'); toast(modeMsg); return; }
  if (!selectedServices().length) { toast('Please select at least one service'); goStep(1, 'prev'); return; }
  if (booking.bookedForMode !== 'myself' &&
  (bookedFor.length < 2 || hasContactInfo(bookedFor))) {
  if ($('errBookedFor')) $('errBookedFor').textContent =
  'Please enter their name (no phone numbers).';
  if (forEl) { forEl.setAttribute('aria-invalid', 'true'); forEl.focus(); }
  toast('Please enter the name of the person this booking is for.');
  return;
  }
  const noteEl = $('custNote');
  if (noteEl) booking.note = noteEl.value.trim().slice(0, 200);
  const note = (booking.note || '').trim();
  if (note && hasContactInfo(note)) {
  if ($('errNote')) $('errNote').textContent = CONTACT_MSG;
  if (noteEl) { noteEl.setAttribute('aria-invalid', 'true'); noteEl.focus(); }
  toast(CONTACT_MSG);
  return;
  }
  const name = profileName();
  const phone = profileMobile();
  const picked = selectedServices();
  const svcSel = picked[0];
  const barber = booking.barberId === 'any'? null
  : s.barbers.find(b => b.id === booking.barberId);
  let { data, error } = await sb.rpc('create_booking_multi', {
  p_studio_id: s.dbId,
  p_service_ids: picked.map(x => x.dbId),
  p_barber_id: barber? barber.dbId : null,
  p_date: booking.date,
  p_slot: booking.time,
  p_name: name,
  p_mobile: phone,
  p_note: note || null,
  p_booked_for_name: bookedFor || null
  });
  /* Migration not run yet: retry without the note (old RPC),
  single-service via create_booking; multi asks to pick one. */
  if (error && bookedFor && /function|schema cache|does not exist/i.test(String(error.message || ''))) {
  toast('Book-for-family is not live yet — please try again shortly.');
  return;
  }
  if (error && /function|schema cache|does not exist/i.test(String(error.message || ''))) {
  ({ data, error } = await sb.rpc('create_booking_multi', {
  p_studio_id: s.dbId,
  p_service_ids: picked.map(x => x.dbId),
  p_barber_id: barber? barber.dbId : null,
  p_date: booking.date,
  p_slot: booking.time,
  p_name: name,
  p_mobile: phone
  }));
  }
  if (error && /function|schema cache|does not exist/i.test(String(error.message || ''))) {
  if (picked.length === 1) {
  ({ data, error } = await sb.rpc('create_booking', {
  p_studio_id: s.dbId,
  p_service_id: svcSel.dbId,
  p_barber_id: barber? barber.dbId : null,
  p_date: booking.date,
  p_slot: booking.time,
  p_name: name,
  p_mobile: phone
  }));
  } else {
  toast('Multi-service booking is not live yet — please select one service for now.');
  goStep(1, 'prev');
  return;
  }
  }
  if (error) {
  const msg = String(error.message || '');
  if (msg.includes('slot_full')) {
  const takenTime = booking.time;
  await fetchBookedSlots(s, booking.date, true);
  handleSlotJustBooked(s, takenTime);
  } else if (msg.includes('slot_in_past')) {
  toast('That time has passed. Pick another slot.');
  booking.time = null;
  goStep(3, 'prev');
  } else if (msg.includes('studio_holiday')) {
  toast(closedDayMessage(s, booking.date));
  booking.time = null;
  goStep(3, 'prev');
  } else if (msg.includes('invalid_booked_for_name')) {
  toast('Please enter a valid name for the person this booking is for.');
  } else if (msg.includes('studio_closed_day')) {
  toast(closedDayMessage(s, booking.date));
  booking.time = null;
  goStep(3, 'prev');
  } else if (msg.includes('slot_outside_hours')) {
  toast(`These services need ${totalDuration()} mins — please choose a slot that finishes before closing time.`);
  booking.time = null;
  goStep(3, 'prev');
  } else if (/invalid_services|too_many_services|duplicate_service|service_not_found/.test(msg)) {
  toast('There is a problem with the service selection — please select the services again.');
  goStep(1, 'prev');
  } else if (msg.includes('studio_not_bookable')) {
  toast('This studio is not taking bookings right now.');
  closeSheet();
  } else if (msg.includes('contact_info_not_allowed')) {
  if ($('errNote')) $('errNote').textContent = CONTACT_MSG;
  toast(CONTACT_MSG);
  } else if (msg.includes('overlapping_services') || msg.includes('incompatible_services')) {
  toast(friendlyVerifyError(error));
  goStep(1, 'prev');
  } else if (msg.includes('studio_break')) {
  toast(friendlyVerifyError(error));
  booking.time = null;
  goStep(3, 'prev');
  } else if (msg.includes('barber_offline') || msg.includes('barber_not_found')) {
  toast(friendlyVerifyError(error));
  booking.barberId = 'any';
  goStep(2, 'prev');
  } else if (/login_required|mobile_|email_not_verified|booking_blocked|too_many|daily_booking|date_too_far|invalid_slot|invalid_name|jwt|token|session|failed to fetch|network|timeout/i.test(msg)) {
  toast(friendlyVerifyError(error));
  await loadProfile();
  renderSheet('next');
  } else {
  console.error('Booking error', error);
  toast('Booking failed — please try again. If it repeats, send feedback from Account.');
  }
  return;
  }
  const row = Array.isArray(data)? data[0] : data;
  if (!row ||!row.booking_code) { toast('Booking failed — please try again.'); return; }
  const assigned = s.barbers.find(b => b.dbId === row.barber_id);
  const record = {
  id: row.booking_code, studioId: s.id, studioName: s.name, area: s.area,
  serviceId: svcSel.id, serviceIds: picked.map(x => x.id),
  serviceName: svcSel.name,
  serviceNames: row.service_names || servicesLabel(),
  totalDuration: row.total_duration_min || totalDuration(),
  price: row.price,
  barberId: assigned? assigned.id : booking.barberId,
  barberName: assigned? assigned.name : selectedBarberName(),
  date: row.booking_date, time: String(row.slot_time).slice(0, 5),
  customerName: name, customerPhone: phone, status: row.status,
  customerNote: row.customer_note || note || null,
  bookedForName: row.booked_for_name || bookedFor || null,
  partnerMessage: row.partner_message || null
  };
  const mine = getMyBookings().filter(b => b.code!== record.id);
  mine.unshift({ code: record.id, mobile: phone, snapshot: record });
  saveMyBookings(mine);
  saveCustomer({ name, phone });
  accountBookingsLoadedFor = null; /* reload account list next view */
  delete bookedCache[bookedKey(s, booking.date)];
  /* Own booking must show SOLD to everyone (and on return to
  detail/cards) straight away — refresh availability now. */
  fetchBookedSlots(s, booking.date, true);
  fetchTodayAvailability(true);
  lastBooking = record;
  if (booking.waitlistId) {
  const wid = booking.waitlistId;
  booking.waitlistId = null;
  sb.rpc('claim_waitlist', { p_id: wid }).then(() => {
  myWaitlistLoadedFor = null; loadMyWaitlist(true);
  }).catch(() => {});
  }
  booking.note = '';
  booking.bookedForMode = 'myself';
  booking.bookedForName = '';
  refreshBadges();
  if (window.__mudizoPlaySound) window.__mudizoPlaySound();
  goStep(5, 'next');
  } finally {
  const btn = $('sheetNext');
  if (btn && sheetStep === 4) {
  btn.disabled =!!blockedUntil() || (currentUser &&!emailVerified());
  btn.textContent = currentUser? 'Confirm booking ✓' : 'Login to confirm';
  }
  }
}

/* ---------- My bookings (account + legacy device list) ---------- */
function renderAccountCard() {
  /* My Bookings shows bookings only. Account details, logout,
     reminders and mobile change live in Account / Settings.
     Here: a login prompt for guests, and the booking-block
     warning (booking-related) when it applies. */
  const wrap = $('bookingsLogin');
  if (!wrap) return;
  const sub = $('bookingsSub');
  if (!currentUser) {
    if (sub) sub.textContent = 'Login with Google to see your bookings on any device.';
    wrap.innerHTML = `<div class="account-card">
    <div><strong>Login to see your bookings</strong></div>
    <button class="btn btn-google" id="accountGoogleLogin" type="button"><span class="google-g" aria-hidden="true">G</span> Continue with Google</button>
    </div>`;
    const btn = $('accountGoogleLogin');
    if (btn) btn.addEventListener('click', loginWithGoogle);
    return;
  }
  if (sub) sub.textContent = 'Upcoming and past appointments.';
  const blocked = blockedUntil();
  wrap.innerHTML = blocked
    ? `<p class="account-warn">Booking blocked until ${esc(blocked.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }))} due to repeated no-shows.</p>`
    : '';
}


/* ---------- Profile page ---------- */
function renderProfilePage() {
  const wrap = $('profilePage'); if (!wrap) return;
  const settings = window.__mudizoSettings ? window.__mudizoSettings() : {};
  const langNames = { ta:'Tamil', en:'English', hi:'Hindi', te:'Telugu', ml:'Malayalam', kn:'Kannada' };
  const row = (icon,label,sub,action,pill) => `<button class="profile-row" type="button" data-profile-action="${action}"><span class="profile-row-icon" aria-hidden="true">${icon}</span><span class="profile-row-text"><strong>${label}</strong>${sub?`<small>${sub}</small>`:''}</span>${pill?`<span class="profile-new-pill">${pill}</span>`:''}<span class="profile-chev" aria-hidden="true">›</span></button>`;
  /* Help lives here (and in the footer) — no floating button. */
  const helpCard = `<div class="profile-section help-card">
    <div class="help-card-text"><strong>Need help?</strong>
    <p>Ask the Mudizo Assistant about booking, cancelling, payment or login.</p></div>
    <button class="btn btn-gold help-card-btn" type="button" data-help-open>Open Assistant</button>
    </div>`;
  if (!currentUser) {
    wrap.innerHTML = `<div class="profile-hero"><span class="auth-avatar large">M</span><div><h2>Welcome to Mudizo</h2><p>Your style, your way</p></div></div>
    <div class="profile-section">${row('♡','Favourites','Studios you love','favourites')}${row('⚙','Settings','Language, theme, reminders','settings')}${row('✎','Send feedback','Tell us what you think','feedback')}${row('?','How Mudizo works','Find, book, pay at shop','how')}${row('i','About Mudizo','Your style, your way','about')}</div>
    ${helpCard}
    <button class="btn btn-google profile-login" id="profileLogin" type="button"><span class="google-g" aria-hidden="true">G</span> Continue with Google</button>`;
  } else {
    const name = profileName() || 'Account';
    wrap.innerHTML = `<div class="profile-hero"><span class="auth-avatar large">${esc((name.trim()[0]||'M').toUpperCase())}</span><div><h2>${esc(name)}</h2><p>${esc(currentUser.email||'')}${emailVerified()?' · verified':''}</p><button class="profile-edit-link" id="profileEditToggle" type="button">Edit profile ›</button></div></div>
    <form class="profile-edit" id="profileEditForm" hidden>
      <label>Name<input id="profileNameInput" type="text" maxlength="60" autocomplete="name" aria-required="true" aria-describedby="profileEditErr" value="${esc(name)}"></label>
      <label>Mobile<input id="profileMobileInput" type="tel" inputmode="numeric" maxlength="10" autocomplete="tel" aria-required="true" aria-describedby="profileEditErr" value="${esc(profileMobile()||'')}" placeholder="10-digit mobile" ${profileMobile() && !canChangeMobile() ? 'disabled' : ''}></label>
      <p class="fine">${profileMobile() && !canChangeMobile() && mobileChangeDate() ? 'Next mobile change allowed on ' + esc(mobileChangeDate().toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'})) + '.' : 'Mobile can be changed once in 30 days.'}</p>
      <small class="err" id="profileEditErr" role="alert"></small>
      <button class="btn btn-gold" type="submit">Save profile</button>
    </form>
    <div class="profile-section"><h3>Your Mudizo</h3>
    ${row('♡','Favourites', favouriteIds.size ? favouriteIds.size+' favourite studio'+(favouriteIds.size>1?'s':'') : 'Studios you love','favourites')}</div>
    ${helpCard}
    <div class="profile-section"><h3>Your preferences</h3>
    ${row('文','Meaning language', langNames[settings.language]||'Tamil','settings')}
    ${row('◐','Appearance', (settings.theme||'system').replace(/^./,c=>c.toUpperCase()),'settings')}
    ${row('◷','Booking reminders', remindersEnabled()?'On':'Off','settings')}</div>
    <div class="profile-section"><h3>More</h3>
    ${row('✎','Send feedback','Tell us what you think','feedback')}
    ${row('i','About Mudizo','Your style, your way','about')}
    ${row('⏻','Log out','','logout')}</div>`;
  }
  const login=$('profileLogin'); if(login) login.addEventListener('click',loginWithGoogle);
  const toggle=$('profileEditToggle'); if(toggle) toggle.addEventListener('click',()=>{const f=$('profileEditForm');f.hidden=!f.hidden;});
  const form=$('profileEditForm'); if(form) form.addEventListener('submit',async(e)=>{e.preventDefault();const err=$('profileEditErr');const nm=$('profileNameInput').value.trim();const mob=$('profileMobileInput').value.trim();if(!nm){err.textContent='Enter your name';$('profileNameInput').setAttribute('aria-invalid','true');$('profileNameInput').focus();return;}if(!/^[6-9]\d{9}$/.test(mob)){err.textContent='Enter a valid 10-digit mobile number';$('profileMobileInput').setAttribute('aria-invalid','true');$('profileMobileInput').focus();return;}try{await saveProfileMobile(mob,nm);toast('Profile updated');renderAuthChrome();renderProfilePage();}catch(ex){err.textContent=friendlyVerifyError(ex);}});
  wrap.querySelectorAll('[data-help-open]').forEach(b=>b.addEventListener('click',()=>openAssistant()));
  wrap.querySelectorAll('[data-profile-action]').forEach(b=>b.addEventListener('click',()=>{
    const a=b.dataset.profileAction;
    if(a==='bookings') showView('bookings');
    else if(a==='favourites'){filters.favouritesOnly=true;showView('home');renderStudios();}
    else if(a==='updates') openUpdates();
    else if(a==='settings'&&window.__mudizoOpenSettings) window.__mudizoOpenSettings();
    else if(a==='feedback') openFeedback();
    else if(a==='how') openOnboarding();
    else if(a==='about') showView('about');
    else if(a==='logout'){logoutCustomer();showView('home');}
  }));
}

let accountBookingsAt = 0;
async function loadAccountBookings(force = false) {
  if (!sb ||!currentUser || demoMode) { accountBookings = []; return; }
  if (!force && accountBookingsLoadedFor === currentUser.id) return;
  /* Own bookings via privacy RPC (direct reads of
  customer_mobile are revoked server-side). Fallback only
  for pre-migration. */
  let data = null;
  const rpc = await sb.rpc('customer_my_bookings');
  if (!rpc.error && rpc.data) {
  data = rpc.data.map(row => ({
 ...row,
  studios: { name: row.studio_name, area: row.studio_area, slug: row.studio_slug },
  services: { name: row.service_name, slug: row.service_slug },
  barbers: { name: row.barber_name, slug: row.barber_slug }
  }));
  } else if (/function|schema cache|does not exist/i.test(String((rpc.error || {}).message || ''))) {
  const res = await sb.from('bookings')
 .select('*, studios(name, area, slug), services(name, slug), barbers(name, slug)')
 .eq('customer_id', currentUser.id)
 .order('booking_date', { ascending: false })
 .order('slot_time', { ascending: false })
 .limit(50);
  if (res.error) return;
  data = res.data;
  } else return; /* keep legacy list; never crash the view */
  accountBookings = (data || []).map(row => ({
  code: row.booking_code,
  mobile: row.customer_mobile,
  account: true,
  dbId: row.id,
  snapshot: {
  id: row.booking_code,
  studioId: row.studios? (row.studios.slug || row.studio_id) : row.studio_id,
  studioDbId: row.studio_id,
  studioName: row.studios? row.studios.name : 'Studio',
  area: row.studios? row.studios.area : '',
  serviceName: row.services? row.services.name : 'Service',
  serviceNames: row.service_names ||
  (row.services? row.services.name : 'Service'),
  totalDuration: row.total_duration_min || null,
  barberName: row.barbers? row.barbers.name : 'Any barber',
  date: row.booking_date,
  time: String(row.slot_time).slice(0, 5),
  price: row.price,
  customerName: row.customer_name,
  customerPhone: row.customer_mobile,
  status: row.status,
  cancelReason: row.cancel_reason || null,
  cancelNote: row.cancel_note || null,
  cancelledBy: row.cancelled_by || null,
  customerNote: row.customer_note || null,
  partnerMessage: row.partner_message || null,
  bookedForName: row.booked_for_name || null,
  serviceDbIds: Array.isArray(row.service_ids)? row.service_ids : null,
  rescheduleCount: Number(row.reschedule_count) || 0
  }
  }));
  accountBookingsLoadedFor = currentUser.id;
  accountBookingsAt = Date.now();
  refreshBadges();
  loadBookingStatusFeed().then(() => refreshBadges());
  renderRepeatPrompt();
  if (typeof renderBookingMiniBar === 'function') renderBookingMiniBar();
}

function mergedBookings() {
  const seen = new Set();
  const out = [];
  [...accountBookings,...getMyBookings()].forEach(e => {
  if (seen.has(e.code)) return;
  seen.add(e.code);
  out.push(e);
  });
  return out.sort((a, b) =>
  String((b.snapshot || {}).date || '').localeCompare(String((a.snapshot || {}).date || '')));
}


/* ---------- Customer feedback ("Tell us anything") ----------
  Separate from studio reviews: problem / suggestion / question
  for the Mudizo team. Logged-in customers see status + admin
  reply here; guests can send with optional name/mobile.
  Server rules live in submit_feedback() (feedback.sql). */
const FEEDBACK_CATEGORIES = [
  ['booking_issue', 'Booking issue'],
  ['studio_issue', 'Studio issue'],
  ['app_problem', 'App problem'],
  ['suggestion', 'Suggestion'],
  ['other', 'Other']
];
const feedbackCategoryLabel = (c) =>
  (FEEDBACK_CATEGORIES.find(([k]) => k === c) || ['', 'Other'])[1];
let myFeedback = [];
let myFeedbackLoadedFor = null;
let feedbackFormOpen = false;
let feedbackPrefill = null;

async function loadMyFeedback(force = false) {
  if (!sb ||!currentUser || demoMode) {
  myFeedback = []; myFeedbackLoadedFor = null; return;
  }
  if (!force && myFeedbackLoadedFor === currentUser.id) return;
  const { data, error } = await sb.rpc('my_feedback');
  if (error) return; /* migration not run yet — section stays quiet */
  myFeedback = data || [];
  myFeedbackLoadedFor = currentUser.id;
}

function feedbackStatusLabel(status) {
  return status === 'resolved'? '✓ Resolved'
  : status === 'seen'? 'Seen by Mudizo team'
  : 'Sent — waiting for Mudizo team';
}

function renderFeedbackSection() {
  const wrap = $('feedbackSection');
  if (!wrap) return;
  const guestFields = currentUser? '' : `
  <div class="feedback-grid">
  <label>Your name (optional)
  <input id="fbName" type="text" maxlength="60" autocomplete="name" placeholder="Your name">
  </label>
  <label>Mobile (optional — only if you want a reply)
  <input id="fbMobile" type="tel" inputmode="numeric" maxlength="13" autocomplete="tel" placeholder="10-digit mobile" aria-describedby="fbErr">
  </label>
  </div>`;
  const mine = currentUser && myFeedback.length? `
  <div class="my-feedback">
  <h4>Your feedback</h4>
  ${myFeedback.map(f => `
  <article class="feedback-item">
  <div class="booking-head">
  <strong>${esc(feedbackCategoryLabel(f.category))}${f.app_rating? ' · ' + esc(String(f.app_rating)) + '★' : ''}</strong>
  <span class="status ${f.status === 'resolved'? 'completed' : 'confirmed'}">${esc(feedbackStatusLabel(f.status))}</span>
  </div>
  <p>${esc(f.message)}</p>
  ${f.booking_code? `<p class="fine">Booking ID ${esc(f.booking_code)}</p>` : ''}
  ${f.admin_reply? `<p class="booking-note">Mudizo team: ${esc(f.admin_reply)}</p>` : ''}
  <p class="fine">${f.created_at? esc(fmtReviewDate(f.created_at)) : ''}</p>
  </article>`).join('')}
  </div>` : '';
  wrap.innerHTML = `<div class="account-card feedback-card" id="feedbackCard">
  <div class="feedback-head">
  <div>
  <strong>Tell us anything</strong>
  <p>Problem, suggestion or question — we read every message.</p>
  </div>
  <button class="btn btn-gold btn-sm" id="feedbackToggle" type="button" aria-expanded="${feedbackFormOpen}">
  ${feedbackFormOpen? 'Close' : 'Give feedback'}</button>
  </div>
  ${feedbackFormOpen? `
  <div class="feedback-form" id="feedbackForm">
  ${feedbackPrefill && feedbackPrefill.studioName ? `<p class="booking-note">Reporting: <strong>${esc(feedbackPrefill.studioName)}</strong> — this goes to the Mudizo team, not to the studio.</p>` : ''}
  <label>What is it about?
  <select id="fbCategory">
  ${FEEDBACK_CATEGORIES.map(([k, label]) =>
  `<option value="${k}">${label}</option>`).join('')}
  </select>
  </label>
  <div>
  <span class="feedback-label">How is the app? (optional)</span>
  <div class="review-stars" role="radiogroup" aria-label="App rating">
  ${[1, 2, 3, 4, 5].map(n =>
  `<button type="button" class="review-star" data-fb-star="${n}" role="radio" aria-checked="false" aria-label="${n} star${n === 1? '' : 's'}">★</button>`).join('')}
  </div>
  </div>
  <label>Your message
  <textarea id="fbMessage" maxlength="1000" rows="4" aria-required="true" aria-describedby="fbErr"
  placeholder="Tell us what happened, or your idea…"></textarea>
  </label>
  <div class="feedback-grid">
  <label>Booking ID (optional)
  <input id="fbBookingCode" type="text" maxlength="32" placeholder="e.g. MDZ-XXXXXX">
  </label>
  </div>
  ${guestFields}
  <small class="err" id="fbErr" role="alert"></small>
  <button class="btn btn-gold btn-block" id="fbSubmit" type="button">Send feedback</button>
  <p class="fine">${currentUser
 ? 'We will reply here in My Bookings.'
  : 'Login with Google to see our reply here. Guests can still send feedback.'}</p>
  </div>` : ''}
  ${mine}
  </div>`;
  $('feedbackToggle').addEventListener('click', () => {
  if (feedbackFormOpen) {
    if (!navRestoring && navHas('feedback')) { navCloseType('feedback'); return; }
    feedbackFormOpen = false;
    renderFeedbackSection();
    return;
  }
  feedbackFormOpen = true;
  if (!navRestoring && !navHas('feedback')) {
    navPush('feedback', () => { feedbackFormOpen = false; renderFeedbackSection(); });
  }
  renderFeedbackSection();
  const msg = $('fbMessage');
  if (msg) msg.focus({ preventScroll: true });
  });
  if (!feedbackFormOpen) return;
  if (feedbackPrefill) {
  if (feedbackPrefill.category && $('fbCategory')) $('fbCategory').value = feedbackPrefill.category;
  if (feedbackPrefill.message && $('fbMessage') &&!$('fbMessage').value)
  $('fbMessage').value = feedbackPrefill.message.slice(0, 1000);
  if (feedbackPrefill.bookingCode && $('fbBookingCode'))
  $('fbBookingCode').value = feedbackPrefill.bookingCode;
  }
  const form = $('feedbackForm');
  form.querySelectorAll('[data-fb-star]').forEach(star =>
  star.addEventListener('click', () => {
  const n = Number(star.dataset.fbStar);
  form.dataset.rating = form.dataset.rating === String(n)? '' : String(n);
  form.querySelectorAll('[data-fb-star]').forEach(x => {
  const on = Number(x.dataset.fbStar) <= Number(form.dataset.rating || 0);
  x.classList.toggle('is-on', on);
  x.setAttribute('aria-checked',
  String(Number(x.dataset.fbStar) === Number(form.dataset.rating || 0)));
  });
  }));
  $('fbSubmit').addEventListener('click', submitFeedback);
}

async function submitFeedback() {
  const err = $('fbErr');
  const btn = $('fbSubmit');
  const message = $('fbMessage').value.trim().slice(0, 1000);
  const mobile = $('fbMobile')? $('fbMobile').value.trim() : '';
  const msgEl = $('fbMessage'), mobEl = $('fbMobile');
  if (message.length < 5) {
  err.textContent = 'Please write a little more (at least 5 characters).';
  if (msgEl) { msgEl.setAttribute('aria-invalid', 'true'); msgEl.focus(); }
  return;
  }
  if (hasContactInfo(message)) {
  err.textContent = CONTACT_MSG;
  if (msgEl) { msgEl.setAttribute('aria-invalid', 'true'); msgEl.focus(); }
  return;
  }
  if (mobile &&!/^[6-9]\d{9}$/.test(mobile.replace(/[\s-]/g, '').replace(/^\+91/, ''))) {
  err.textContent = 'Enter a valid 10-digit mobile number, or leave it empty.';
  if (mobEl) { mobEl.setAttribute('aria-invalid', 'true'); mobEl.focus(); }
  return;
  }
  if (!sb || demoMode) {
  err.textContent = 'Feedback is not available right now — please try again shortly.';
  return;
  }
  btn.disabled = true;
  btn.textContent = 'Sending…';
  try {
  const reporting = feedbackPrefill && feedbackPrefill.studioDbId &&
    $('fbCategory').value === 'studio_issue';
  const { error } = reporting
    ? await sb.rpc('report_studio', {
        p_studio_id: feedbackPrefill.studioDbId,
        p_message: message,
        p_booking_code: $('fbBookingCode').value.trim().toUpperCase() || null,
        p_name: $('fbName') ? $('fbName').value.trim() || null : null,
        p_mobile: mobile || null
      })
    : await sb.rpc('submit_feedback', {
  p_category: $('fbCategory').value,
  p_message: message,
  p_app_rating: Number($('feedbackForm').dataset.rating || 0) || null,
  p_booking_code: $('fbBookingCode').value.trim().toUpperCase() || null,
  p_name: $('fbName')? $('fbName').value.trim() || null : null,
  p_mobile: mobile || null
  });
  if (error) throw error;
  feedbackFormOpen = false;
  feedbackPrefill = null;
  toast(reporting ? 'Report sent to the Mudizo team. Thank you.' : 'Thank you! Your feedback has been sent.');
  if (currentUser) await loadMyFeedback(true);
  renderFeedbackSection();
  if (!navRestoring && navHas('feedback')) navCloseType('feedback');
  } catch (e) {
  const msg = String((e && e.message) || '');
  err.textContent = msg.includes('contact_info_not_allowed')? CONTACT_MSG
  : msg.includes('feedback_rate_limited')
 ? 'You have sent 5 feedback messages today. Please try again tomorrow.'
  : msg.includes('invalid_mobile')
 ? 'Enter a valid 10-digit mobile number, or leave it empty.'
  : msg.includes('invalid_booking_code')
 ? 'That Booking ID does not look right — check it or leave it empty.'
  : /function|schema cache|does not exist/i.test(msg)
 ? 'Feedback is not live yet — please try again shortly.'
  : 'Feedback could not be sent — please try again.';
  btn.disabled = false;
  btn.textContent = 'Send feedback';
  }
}

/* Account / Assistant entry: Feedback has its own page. */
function openFeedback(prefill) {
  const wasOpen = feedbackFormOpen;
  feedbackFormOpen = true;
  if (prefill) feedbackPrefill = prefill;
  if (currentView !== 'feedback') showView('feedback');
  if (!navRestoring && !wasOpen && !navHas('feedback')) {
    navPush('feedback', () => { feedbackFormOpen = false; renderFeedbackSection(); });
  }
  renderFeedbackSection();
  const card = $('feedbackCard');
  if (card) card.scrollIntoView({
  behavior: reducedMotion()? 'auto' : 'smooth', block: 'start'
  });
  const msg = $('fbMessage');
  if (msg) setTimeout(() => msg.focus({ preventScroll: true }), 350);
}
function bindFeedbackButtons(root = document) {
  root.querySelectorAll('[data-feedback-open]').forEach(el => {
  if (el.dataset.fbBound) return;
  el.dataset.fbBound = '1';
  el.addEventListener('click', () => openFeedback());
  });
}


/* ---------- Mudizo Assistant (free rule-based help chat) ----------
  No external AI/API: keyword matching over a small knowledge
  base (English + common Tanglish words). If it cannot solve
  the problem, "Still need help" converts the chat into a
  feedback message for the Mudizo team (admin Feedback tab). */
const ASSISTANT_TOPICS = [
  { id: 'book', label: 'How to book?',
  keys: ['how to book', 'how do i book', 'how can i book', 'book panna', 'booking eppadi', 'eppadi book', 'book a slot', 'appointment', 'book'],
  answer: 'Easy. Pick a studio, choose your services (you can add more than one, like Cut + Trim), pick a barber and a free time slot, then confirm. Login with Google is needed only at the final confirm step.',
  actions: [['browse', 'Browse studios']] },
  { id: 'cancel', label: 'Cancel my booking',
  keys: ['cancel', 'cancel panna', 'vendam', 'booking cancel'],
  answer: 'Open My Bookings, tap "Cancel booking" on your upcoming booking, and confirm. The slot opens again immediately. Please cancel before your slot time so another customer can use it.',
  actions: [['bookings', 'Open My Bookings']] },
  { id: 'reschedule', label: 'Change my time',
  keys: ['reschedule', 'change time', 'time change', 'vera time', 'postpone', 'maathanum', 'shift'],
  answer: 'Open My Bookings and tap Reschedule on your upcoming booking. Pick a new date and time — same services, same booking ID. You can reschedule up to 3 times.',
  actions: [['bookings', 'Open My Bookings'], ['browse', 'Book a new slot']] },
  { id: 'unisex', label: 'Unisex salon',
  keys: ['unisex', 'ladies', 'women', 'female', 'girls'],
  answer: 'Unisex grooming is coming soon on Mudizo. It is not bookable yet — we will open it only when real unisex studios join. For now, browse the grooming studios on the home page.',
  actions: [['browse', 'Browse studios']] },
  { id: 'pay', label: 'How to pay?',
  keys: ['pay', 'payment', 'price', 'cost', 'evlo', 'upi', 'cash', 'refund', 'money back', 'advance'],
  answer: 'No advance payment in the app right now. You pay directly at the shop after your service — the exact amount is shown while booking ("Pay at shop"). If a shop asks for extra money beyond the booked amount, tell us through feedback.',
  actions: [['feedback', 'Tell us a payment problem']] },
  { id: 'login', label: 'Login / mobile problem',
  keys: ['login', 'google', 'mobile number', 'otp', 'sign in', 'account', 'number change', 'mobile change'],
  answer: 'Booking needs Google login (one tap, no password) plus your mobile number saved once — this stops fake bookings. Your mobile can be changed only once in 30 days, from My Bookings. No OTP is needed right now.',
  actions: [['bookings', 'Open My Bookings']] },
  { id: 'sold', label: 'Slot shows SOLD',
  keys: ['sold', 'slot illa', 'no slot', 'full', 'slot kedakala', 'booked out', 'available illa'],
  answer: 'SOLD means all barbers are busy at that time, and it updates live when someone books. If you wish, tap the sold slot to join the waiting list — but that is not a booking and does not guarantee the slot. We will inform you in My Bookings only if someone cancels, and then the first person in the queue gets 30 minutes to claim it. Or try the next free slot, another barber, or "Book for tomorrow".',
  actions: [['browse', 'See studios & slots']] },
  { id: 'closed', label: 'Studio closed',
  keys: ['closed', 'shop closed', 'kadai closed', 'weekly off', 'holiday', 'leave', 'open illa'],
  answer: 'Studios have a weekly off day and fixed opening hours. If a studio is closed today, its card shows the next open slot — or pick another studio nearby that is open now.',
  actions: [['browse', 'Find open studios']] },
  { id: 'late', label: 'I will be late',
  keys: ['late', 'delay', 'varen', 'reach', 'traffic', 'konjam late', 'wait panna'],
  answer: 'Please reach 5 minutes before your slot If you are running late, add a note next time while booking so the studio knows. If you cannot come, cancel in My Bookings — repeated no-shows block booking for 30 days.',
  actions: [['bookings', 'Open My Bookings']] },
  { id: 'noshow', label: 'Blocked / no-show',
  keys: ['blocked', 'block', 'no-show', 'no show', 'varala', 'booking varala', 'cannot book', 'book panna mudiyala', 'mudiyala'],
  answer: 'If 2 bookings are marked no-show, booking is blocked for 30 days to protect studio time. If you actually visited, or this is a mistake, send us feedback with your Booking ID — the Mudizo team will check and reply.',
  actions: [['feedback', 'Send feedback with Booking ID'], ['bookings', 'Open My Bookings']] },
  { id: 'review', label: 'Write a review',
  keys: ['review', 'rating', 'stars', 'feedback studio', 'nalla irundhuchu'],
  answer: 'After your visit, once the studio marks your booking Completed, a "Write a review" box appears in My Bookings. One review per studio, and it updates the studio rating for everyone.',
  actions: [['bookings', 'Open My Bookings']] },
  { id: 'partner', label: 'I own a studio',
  keys: ['partner', 'own studio', 'my shop', 'shop add', 'studio add', 'join', 'owner', 'salon add'],
  answer: 'Welcome! Studio owners use the separate Mudizo Partner app to register with shop photos and location. The Mudizo team approves each studio before customers can book it.',
  actions: [] },
  { id: 'where', label: 'Where is my booking?',
  keys: ['where is my booking', 'booking enga', 'booking id', 'confirmation', 'booked aacha', 'booking details'],
  answer: 'All your bookings are in My Bookings with date, time, studio and Booking ID After booking, you also get a success screen with the same details.',
  actions: [['bookings', 'Open My Bookings']] }
];
let assistantOpened = false;
let assistantUserMessages = [];

function assistantMatch(text) {
  const t = ' ' + String(text || '').toLowerCase().trim() + ' ';
  let best = null;
  let bestScore = 0;
  ASSISTANT_TOPICS.forEach(topic => {
  let score = 0;
  topic.keys.forEach(k => { if (t.includes(k)) score += k.length; });
  if (score > bestScore) { bestScore = score; best = topic; }
  });
  return bestScore > 0? best : null;
}
function assistantAction(action) {
  closeAssistant(() => {
    if (action === 'bookings') showView('bookings');
    else if (action === 'browse') showView('home');
    else if (action === 'feedback' || action === 'help') assistantEscalate(true);
  });
}
function assistantAddMessage(text, who, actions) {
  const wrap = $('assistantMessages');
  if (!wrap) return;
  const div = document.createElement('div');
  div.className = 'assistant-msg ' + who;
  div.innerHTML = esc(text) + (actions && actions.length
 ? '<div class="assistant-actions">' + actions.map(([a, label]) =>
  `<button type="button" class="btn btn-gold btn-sm" data-assistant-action="${esc(a)}">${esc(label)}</button>`).join('') + '</div>'
  : '');
  wrap.appendChild(div);
  div.querySelectorAll('[data-assistant-action]').forEach(btn =>
  btn.addEventListener('click', () => assistantAction(btn.dataset.assistantAction)));
  wrap.scrollTop = wrap.scrollHeight;
}
function assistantReply(text) {
  const topic = assistantMatch(text);
  if (topic) {
  assistantAddMessage(topic.answer, 'bot', topic.actions);
  } else {
  assistantAddMessage(
  'Sorry, I could not understand that fully Try a short question like "cancel booking" or "how to pay" — or tap "Still need help" and the Mudizo team will reply to you.',
  'bot', [['help', 'Still need help']]);
  }
  /* Always offer the human path after an answer. */
  const wrap = $('assistantMessages');
  const div = document.createElement('div');
  div.className = 'assistant-msg bot assistant-more';
  div.innerHTML = 'Did that solve it? <button type="button" class="assistant-link" data-assistant-action="help">Still need help</button>';
  wrap.appendChild(div);
  div.querySelector('[data-assistant-action]').addEventListener('click', () => assistantAction('help'));
  wrap.scrollTop = wrap.scrollHeight;
}
function assistantAsk(text) {
  const clean = String(text || '').trim().slice(0, 300);
  if (!clean) return;
  assistantUserMessages.push(clean);
  assistantAddMessage(clean, 'user');
  assistantReply(clean);
}
function assistantEscalate(alreadyClosed) {
  if (!alreadyClosed && !navRestoring && navHas('assistant')) {
    closeAssistant(() => assistantEscalate(true));
    return;
  }
  closeAssistantInternal();
  const summary = assistantUserMessages.length
 ? 'Assistant chat: ' + assistantUserMessages.join(' | ')
  : '';
  openFeedback({
  category: 'other',
  message: summary
 ? summary + '\n\nMy problem: '
  : 'My problem: '
  });
  toast('Tell us here — the Mudizo team will reply in My Bookings ');
}
function openAssistant() {
  const sheet = $('assistantSheet');
  if (!sheet.hidden) return;
  sheet.hidden = false;
  if (!navRestoring && !navHas('assistant')) {
    navPush('assistant', () => closeAssistantInternal());
  }
  const helpBtn = $('helpFooterBtn');
  if (helpBtn) helpBtn.setAttribute('aria-expanded', 'true');
  if (!assistantOpened) {
  assistantOpened = true;
  assistantAddMessage(
  'Hello! I am the Mudizo Assistant. Ask me about booking, cancelling, payment or login — or tap a topic below.', 'bot');
  $('assistantQuick').innerHTML = ASSISTANT_TOPICS.slice(0, 8).map(t =>
  `<button type="button" class="assistant-chip" data-assistant-topic="${esc(t.id)}">${esc(t.label)}</button>`).join('')
  + '<button type="button" class="assistant-chip is-help" data-assistant-topic="__help">Still need help</button>';
  $('assistantQuick').querySelectorAll('[data-assistant-topic]').forEach(btn =>
  btn.addEventListener('click', () => {
  if (btn.dataset.assistantTopic === '__help') { assistantEscalate(); return; }
  const topic = ASSISTANT_TOPICS.find(t => t.id === btn.dataset.assistantTopic);
  if (topic) assistantAsk(topic.label);
  }));
  }
  const input = $('assistantInput');
  if (input) setTimeout(() => input.focus({ preventScroll: true }), 60);
}
function closeAssistant(after) {
  if (typeof after !== 'function') after = null; /* click-event guard */
  if (!navRestoring && navHas('assistant')) {
    navCloseType('assistant', after);
    return;
  }
  closeAssistantInternal();
  if (after) after();
}
function closeAssistantInternal() {
  const sheet = $('assistantSheet');
  if (sheet) sheet.hidden = true;
  const helpBtn = $('helpFooterBtn');
  if (helpBtn) helpBtn.setAttribute('aria-expanded', 'false');
}
function bindAssistant() {
  const helpBtn = $('helpFooterBtn');
  if (helpBtn) helpBtn.addEventListener('click', () =>
  $('assistantSheet').hidden? openAssistant() : closeAssistant());
  $('assistantClose').addEventListener('click', closeAssistant);
  const send = () => {
  const input = $('assistantInput');
  assistantAsk(input.value);
  input.value = '';
  };
  $('assistantSend').addEventListener('click', send);
  $('assistantInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); send(); }
  if (e.key === 'Escape') closeAssistant();
  });
}

/* ---------- Review after complete ----------
  One review per customer per studio, completed booking only —
  enforced again in the submit_review RPC / RLS. myReviews maps
  studio db id -> the customer's own review (locked display). */
let myReviews = {};
let myReviewsLoadedFor = null;
async function loadMyReviews(force = false) {
  if (!sb ||!currentUser || demoMode) { myReviews = {}; myReviewsLoadedFor = null; return; }
  if (!force && myReviewsLoadedFor === currentUser.id) return;
  let { data, error } = await sb.rpc('my_reviews');
  if (error && /function|schema cache|does not exist/i.test(String(error.message || ''))) {
  ({ data, error } = await sb.from('reviews')
 .select('id, studio_id, rating, review_text, created_at')
 .eq('customer_id', currentUser.id));
  }
  if (error) return;
  myReviews = {};
  (data || []).forEach(r => { myReviews[r.studio_id] = r; });
  myReviewsLoadedFor = currentUser.id;
}
const studioDbIdOf = (b) => b.studioDbId ||
  ((findStudio(b.studioId) || {}).dbId || null);

function reviewBoxHtml(e, b) {
  const dbId = studioDbIdOf(b);
  if (!dbId) return '';
  const mine = myReviews[dbId];
  if (mine) {
  return `<div class="review-done">Your review: ${esc(String(mine.rating))}★ ${stars(mine.rating)}
  ${mine.review_text? `<p>${esc(mine.review_text)}</p>` : ''}
  ${mine.partner_reply? `<p class="review-reply">Studio reply: ${esc(mine.partner_reply)}</p>` : ''}
  </div>`;
  }
  if (!e.account) {
  return `<p class="fine">Reviews need a Google-login booking.</p>`;
  }
  if (!currentUser) return '';
  return `<div class="review-box" data-review-box="${esc(e.code)}">
  <strong>Write a review</strong>
  <div class="review-stars" role="radiogroup" aria-label="Star rating">
  ${[1, 2, 3, 4, 5].map(n =>
  `<button type="button" class="review-star" data-review-star="${n}" role="radio" aria-checked="false" aria-label="${n} star${n === 1? '' : 's'}">★</button>`).join('')}
  </div>
  <div class="review-chips" role="group" aria-label="Quick review tags">
  ${['On time','Clean cut','Friendly','Worth it'].map(t=>`<button type="button" class="review-chip" data-review-chip="${t}" aria-pressed="false">${t}</button>`).join('')}
  </div>
  <textarea class="review-text" data-review-text maxlength="500" rows="2" aria-label="Review text (optional)"
  placeholder="How was it? (optional)"></textarea>
  <small class="err" data-review-err role="alert"></small>
  <div class="review-actions">
  <button type="button" class="btn btn-gold btn-sm" data-review-submit="${esc(e.code)}">Submit review</button>
  </div>
  </div>`;
}

async function submitReview(code, box) {
  const entry = mergedBookings().find(x => x.code === code);
  if (!entry) return;
  const b = entry.snapshot || {};
  const dbId = studioDbIdOf(b);
  const err = box.querySelector('[data-review-err]');
  const btn = box.querySelector('[data-review-submit]');
  const rating = Number(box.dataset.rating || 0);
  if (!rating) { err.textContent = 'Please select a star rating first'; const st = box.querySelector('[data-review-star]'); if (st) st.focus(); return; }
  const chips=[...box.querySelectorAll('[data-review-chip].is-on')].map(x=>x.dataset.reviewChip);
  const typed = box.querySelector('[data-review-text]').value.trim();
  const text = [chips.join(' · '), typed].filter(Boolean).join(chips.length&&typed?' — ':'').slice(0, 500);
  if (text && hasContactInfo(text)) { err.textContent = CONTACT_MSG; const tx = box.querySelector('[data-review-text]'); if (tx) { tx.setAttribute('aria-invalid', 'true'); tx.focus(); } return; }
  btn.disabled = true;
  btn.textContent = 'Submitting…';
  try {
  let review = null, studioRating = null, studioCount = null;
  const { data, error } = await sb.rpc('submit_review', {
  p_studio_id: dbId, p_rating: rating, p_text: text || null
  });
  if (error) {
  throw error;
  } else {
  const row = Array.isArray(data)? data[0] : data;
  review = row && row.review;
  studioRating = row && row.studio_rating;
  studioCount = row && row.studio_review_count;
  }
  if (review) myReviews[dbId] = review;
  /* Reflect the new rating + review on the studio immediately. */
  const studio = findStudio(b.studioId);
  if (studio) {
  if (studioRating!= null) studio.rating = Number(studioRating);
  if (studioCount!= null) studio.reviews = Number(studioCount);
  else studio.reviews = (studio.reviews || 0) + 1;
  studio.reviewsList.unshift({
  name: profileName() || 'Customer', rating, text,
  date: (review && review.created_at) || new Date().toISOString()
  });
  }
  toast('Thanks! Your review has been submitted.');
  renderMyBookings();
  } catch (e2) {
  const msg = String((e2 && e2.message) || '');
  err.textContent = msg.includes('contact_info_not_allowed')
 ? CONTACT_MSG
  : msg.includes('already_reviewed') || msg.includes('duplicate') || msg.includes('unique')
 ? 'You have already reviewed this studio.'
  : msg.includes('review_not_allowed')
 ? 'You can review only after a completed booking.'
  : msg.includes('login_required')
 ? 'Please log in with Google to write a review.'
  : 'Review could not be submitted — please try again.';
  btn.disabled = false;
  btn.textContent = 'Submit review';
  if (err.textContent.includes('already')) loadMyReviews(true).then(() => renderMyBookings());
  }
}

/* ---------- Booking status messages (customer <-> studio) ----------
   1-tap status both ways, no phone numbers anywhere: the
   customer taps On the way / 10 mins late / Need help, the
   studio taps Chair ready / running late. Server RPCs:
   send_booking_status(p_booking_id, p_kind) and
   booking_status_feed() -> booking_id, kind, sender_role,
   created_at, delay_minutes. The RPCs may not be live yet —
   every path tolerates a missing function with a friendly
   toast / quiet section, never a crash. */
let bookingStatusFeed = [];
let bookingStatusFeedLoadedFor = null;
let bookingStatusKnownKeys = null; /* null = not baselined yet */
const bookingStatusKey = (r) => [r.booking_id, r.kind, r.sender_role, r.created_at].join('|');
let bookingStatusSending = {};
const CUSTOMER_STATUS_KINDS = [
  ['on_the_way', 'On the way'],
  ['late_10', '10 mins late'],
  ['need_help', 'Need help finding studio']
];
const customerStatusLabel = (kind) =>
  (CUSTOMER_STATUS_KINDS.find(([k]) => k === kind) || ['', ''])[1];
const statusDelayMins = (row) =>
  Number(row && row.delay_minutes) ||
  (row && row.kind === 'delay_15' ? 15 : 0);
function bookingStatusRowsFor(dbId) {
  return (bookingStatusFeed || [])
    .filter(r => r && String(r.booking_id) === String(dbId))
    .slice()
    .sort((a, b) =>
      String(b.created_at || '').localeCompare(String(a.created_at || '')));
}
function latestPartnerStatus(dbId) {
  return bookingStatusRowsFor(dbId).find(r =>
    (r.kind === 'chair_ready' || r.kind === 'delay_15') &&
    (!r.sender_role || r.sender_role === 'partner')) || null;
}
function latestOwnStatus(dbId) {
  return bookingStatusRowsFor(dbId).find(r =>
    customerStatusLabel(r.kind) &&
    (!r.sender_role || r.sender_role === 'customer')) || null;
}
async function loadBookingStatusFeed(force = false) {
  if (!sb || !currentUser || demoMode) {
    bookingStatusFeed = [];
    bookingStatusFeedLoadedFor = null;
    return;
  }
  if (!force && bookingStatusFeedLoadedFor === currentUser.id) return;
  const uid = currentUser.id;
  let changed = false;
  try {
    const { data, error } = await sb.rpc('booking_status_feed');
    if (!error && Array.isArray(data)) {
      const before = bookingStatusFeed.map(bookingStatusKey).join(';');
      const after = data.map(bookingStatusKey).join(';');
      changed = before !== after;
      if (bookingStatusKnownKeys === null) {
        bookingStatusKnownKeys = new Set(data.map(bookingStatusKey));
      } else if (changed) {
        const fresh = data.filter(r => !bookingStatusKnownKeys.has(bookingStatusKey(r)));
        fresh.forEach(r => bookingStatusKnownKeys.add(bookingStatusKey(r)));
        const partnerFresh = fresh.filter(r =>
          (r.kind === 'chair_ready' || r.kind === 'delay_15') &&
          (!r.sender_role || r.sender_role === 'partner'));
        if (partnerFresh.length) {
          const r = partnerFresh[0];
          toast(r.kind === 'chair_ready'
            ? 'Chair ready — the studio is ready for you.'
            : 'Studio running about ' + statusDelayMins(r) + ' mins late.');
          if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
        }
      }
      bookingStatusFeed = data;
    }
  } catch (e) { /* keep last known; refresh retries */ }
  bookingStatusFeedLoadedFor = uid;
  refreshBadges();
  if (typeof renderBookingMiniBar === 'function') renderBookingMiniBar();
  if (changed) {
    if (typeof renderNotificationSection === 'function') renderNotificationSection();
    const bv = $('view-bookings');
    if (bv && bv.classList.contains('is-active') &&
        typeof renderMyBookings === 'function') renderMyBookings();
    if (typeof renderProfilePage === 'function' &&
        $('view-profile') && $('view-profile').classList.contains('is-active'))
      renderProfilePage();
  }
}
function expectedStartLabel(b, row) {
  const delay = statusDelayMins(row);
  if (!b || !b.time || delay <= 0) return '';
  const mins = (toMins(b.time) + delay) % 1440;
  const pad = (x) => String(x).padStart(2, '0');
  return fmtTime(`${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`);
}
function partnerStatusHtml(e, b) {
  const row = e.dbId ? latestPartnerStatus(e.dbId) : null;
  if (!row) return '';
  if (row.kind === 'chair_ready')
    return '<p class="booking-status-line is-ready"><strong>Chair ready</strong> — the studio is ready for you.</p>';
  const delay = statusDelayMins(row);
  const expected = expectedStartLabel(b, row);
  return `<p class="booking-status-line is-delay"><strong>Studio is running a little late (about ${delay} mins)</strong>${expected ? ` — expected start around ${esc(expected)}` : ''}.</p>`;
}
function ownStatusHtml(e) {
  const row = e.dbId ? latestOwnStatus(e.dbId) : null;
  if (!row) return '';
  let when = '';
  const at = row.created_at ? new Date(row.created_at) : null;
  if (at && !Number.isNaN(at.getTime())) {
    try {
      when = at.toLocaleTimeString('en-IN', {
        hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata'
      });
    } catch (err) { when = ''; }
  }
  return `<p class="booking-status-own">You told the studio: ${esc(customerStatusLabel(row.kind))}${when ? ' · ' + esc(when) : ''}</p>`;
}
function bookingStatusActionsHtml(e, b) {
  /* Today / tomorrow confirmed account bookings only — the
     studio only needs this when the visit is near. */
  if (!currentUser || !e.dbId || demoMode || !sb) return '';
  const today = istToday();
  if (b.date !== today && b.date !== addDaysStr(today, 1)) return '';
  const own = latestOwnStatus(e.dbId);
  const sending = !!bookingStatusSending[e.dbId];
  return `<div class="booking-status-actions" role="group" aria-label="Tell the studio">
  <span class="booking-status-label">Tell the studio</span>
  ${CUSTOMER_STATUS_KINDS.map(([kind, label]) => {
    const sent = !!(own && own.kind === kind);
    return `<button class="btn btn-ghost btn-sm booking-status-btn${sent ? ' is-sent' : ''}" type="button" data-booking-status="${kind}" data-booking-code="${esc(e.code)}" aria-pressed="${sent}" ${sending ? 'disabled' : ''}>${sent ? '✓ ' : ''}${label}</button>`;
  }).join('')}
  </div>`;
}
async function sendBookingStatus(code, kind) {
  const entry = mergedBookings().find(e => e.code === code);
  if (!entry || !entry.dbId || bookingStatusSending[entry.dbId]) return;
  if (!sb || demoMode) {
    toast('Status updates need the live app — please refresh.');
    return;
  }
  bookingStatusSending[entry.dbId] = true;
  if ($('view-bookings').classList.contains('is-active')) renderMyBookings();
  let sentOk = false;
  try {
    const { error } = await sb.rpc('send_booking_status', {
      p_booking_id: entry.dbId, p_kind: kind
    });
    if (error) throw error;
    sentOk = true;
    /* Local echo of the confirmed send, replaced by the server
       row on the feed refresh below. */
    bookingStatusFeed = [{
      booking_id: entry.dbId, kind, sender_role: 'customer',
      created_at: new Date().toISOString(),
      delay_minutes: kind === 'late_10' ? 10 : 0, _localEcho: true
    }, ...bookingStatusFeed];
    toast(kind === 'on_the_way'
      ? 'Studio notified — you are on the way.'
      : kind === 'late_10'
        ? 'Studio notified — running about 10 minutes late.'
        : 'Studio notified — you need help finding the studio.');
  } catch (err) {
    const msg = String((err && err.message) || '');
    if (/function|schema cache|does not exist/i.test(msg))
      toast('Studio status updates are not live yet — please try again shortly.');
    else if (/too_soon|rate|wait/i.test(msg))
      toast('Already sent — please wait a little before sending again.');
    else if (/login_required|not_authorized|permission/i.test(msg))
      toast('Please login with Google to message the studio.');
    else
      toast('Could not send — please try again.');
  } finally {
    delete bookingStatusSending[entry.dbId];
    if ($('view-bookings').classList.contains('is-active')) {
      renderMyBookings();
      /* Re-rendering drops focus; put it back on the same button. */
      const btn = [...$('myBookings').querySelectorAll('[data-booking-status]')]
        .find(x => x.dataset.bookingStatus === kind &&
                   x.dataset.bookingCode === code);
      if (btn) btn.focus({ preventScroll: true });
    }
  }
  if (sentOk) {
    const before = JSON.stringify(bookingStatusFeed);
    loadBookingStatusFeed(true).then(() => {
      if (JSON.stringify(bookingStatusFeed) !== before &&
          $('view-bookings').classList.contains('is-active'))
        renderMyBookings();
    });
  }
}

/* ---------- 25-day repeat prompt (home, below search) ----------
   Logged-in customer whose last completed visit was 25+ days
   ago and who has no upcoming booking. Real account data
   only; dismiss hides it for 7 days on this device. */
const REPEAT_DISMISS_KEY = 'hg-repeat-prompt-dismissed';
function renderRepeatPrompt() {
  const wrap = $('repeatPrompt');
  if (!wrap) return;
  let html = '';
  let sig = 'empty';
  if (currentUser && accountBookingsLoadedFor === currentUser.id) {
    const entries = accountBookings || [];
    const hasUpcoming = entries.some(e => {
      const b = e.snapshot || {};
      return safeStatus(b.status) === 'confirmed' && b.date && b.time &&
        !isPastSlot(b.date, b.time);
    });
    const last = entries
      .filter(e => {
        const b = e.snapshot || {};
        return safeStatus(b.status) === 'completed' && b.date;
      })
      .sort((a, b) => `${b.snapshot.date} ${b.snapshot.time || ''}`
        .localeCompare(`${a.snapshot.date} ${a.snapshot.time || ''}`))[0];
    if (!hasUpcoming && last) {
      const b = last.snapshot;
      const days = Math.round(
        (Date.parse(istToday() + 'T00:00:00Z') -
         Date.parse(b.date + 'T00:00:00Z')) / 86400000);
      const dismissed = readLS(REPEAT_DISMISS_KEY, null);
      const dismissedRecently = !!(dismissed &&
        dismissed.userId === currentUser.id &&
        Number(dismissed.at) > Date.now() - 7 * 86400000);
      if (days >= 25 && !dismissedRecently) {
        sig = `${last.code}:${days}`;
        html = `<section class="repeat-prompt" aria-label="Book again suggestion">
        <div class="repeat-prompt-text">
        <strong>${days} days since your last visit</strong>
        <p>${esc(b.studioName || 'Your studio')}${b.area ? ' · ' + esc(b.area) : ''}${b.serviceNames ? ' · ' + esc(b.serviceNames) : ''} · last visit ${fmtDate(b.date)}</p>
        </div>
        <button class="btn btn-gold btn-sm" type="button" data-repeat-book="${esc(last.code)}">Book Same Again</button>
        <button class="repeat-prompt-dismiss" type="button" data-repeat-dismiss aria-label="Dismiss suggestion">✕</button>
        </section>`;
      }
    }
  }
  if (wrap.dataset.sig === sig) return;
  wrap.dataset.sig = sig;
  wrap.innerHTML = html;
  const book = wrap.querySelector('[data-repeat-book]');
  if (book) book.addEventListener('click', () => bookAgain(book.dataset.repeatBook));
  const dismiss = wrap.querySelector('[data-repeat-dismiss]');
  if (dismiss) dismiss.addEventListener('click', () => {
    writeLS(REPEAT_DISMISS_KEY, {
      userId: currentUser ? currentUser.id : null, at: Date.now()
    });
    wrap.dataset.sig = '';
    renderRepeatPrompt();
  });
}

/* ---------- Push booking alerts (Settings) ----------
   Functional only when the shared config carries a VAPID
   public key (window.MUDIZO_VAPID_PUBLIC_KEY). Until then the
   row says setup is pending — never a fake subscribe. The
   service worker push handler lives in sw.js (separate). */
const PUSH_SAVED_KEY = 'hg-push-saved-endpoint';
const vapidPublicKey = () =>
  String(window.MUDIZO_VAPID_PUBLIC_KEY || '').trim();
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding)
    .replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
async function renderPushAlertsRow() {
  const btn = $('pushAlertsBtn');
  const note = $('pushAlertsNote');
  if (!btn || !note) return;
  const set = (label, disabled, text) => {
    btn.textContent = label;
    btn.disabled = disabled;
    note.textContent = text;
  };
  const row = btn.closest('.settings-push');
  if (!vapidPublicKey()) {
    /* No dead toggle: hide the whole row until push is set up. */
    if (row) row.hidden = true;
    return;
  }
  if (row) row.hidden = false;
  if (!('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)) {
    set('Not supported', true,
      'Push alerts are not supported on this browser — in-app Updates still work.');
    return;
  }
  if (Notification.permission === 'denied') {
    set('Blocked', true,
      'Notifications are blocked in browser settings — allow them for Mudizo, then try again.');
    return;
  }
  if (!currentUser) {
    set('Enable', false,
      'Login with Google, then enable booking alerts on this device.');
    return;
  }
  set('Enable', false,
    'Get chair-ready and delay alerts on this device, even when Mudizo is closed.');
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    /* "On" only when this exact subscription was saved to the
       account — a browser subscription alone is not proof. */
    if (sub && readLS(PUSH_SAVED_KEY, '') === sub.endpoint)
      set('Alerts on', true, 'Booking alerts are on for this device.');
    else if (sub)
      set('Finish setup', false,
        'Almost there — tap to finish saving alerts for this device.');
  } catch (e) { /* keep the Enable state */ }
}
async function enablePushAlerts(btn) {
  if (!vapidPublicKey()) { toast('Push alerts setup pending.'); return; }
  if (!currentUser) {
    toast('Login with Google first, then enable booking alerts.');
    return;
  }
  if (!sb || demoMode) {
    toast('Push alerts need the live app — please refresh.');
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Enabling…'; }
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      toast('Notifications were not allowed — alerts stay off.');
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey())
      });
    }
    const json = sub.toJSON ? sub.toJSON() : {};
    const keys = json.keys || {};
    /* save_push_subscription is being added server-side; try
       the documented shape first, then the split-keys shape,
       only when the error says the arguments do not match. */
    const attempts = [
      { p_subscription: json, p_app_role: 'customer' },
      { p_endpoint: sub.endpoint, p_p256dh: keys.p256dh || null,
        p_auth: keys.auth || null, p_app_role: 'customer' },
      { p_subscription: json, p_role: 'customer' }
    ];
    let saved = false;
    let lastError = null;
    for (const args of attempts) {
      const { error } = await sb.rpc('save_push_subscription', args);
      if (!error) { saved = true; break; }
      lastError = error;
      if (!/function|schema cache|does not exist|argument|parameter|column/i
            .test(String(error.message || ''))) break;
    }
    if (!saved) throw lastError || new Error('save_failed');
    writeLS(PUSH_SAVED_KEY, sub.endpoint);
    toast('Booking alerts are on for this device.');
  } catch (err) {
    const msg = String((err && err.message) || '');
    if (/function|schema cache|does not exist/i.test(msg))
      toast('Push alerts are not live yet — please try again shortly.');
    else
      toast('Could not enable alerts — please try again.');
  } finally {
    renderPushAlertsRow();
  }
}
window.__mudizoSyncPushRow = renderPushAlertsRow;
window.__mudizoEnablePush = enablePushAlerts;

/* Fresh status every time My Bookings is opened (partner may
  have just marked Complete), on tab refocus, and on a gentle
  45s poll while the view is open — throttled so re-renders
  never loop. */
let bookingsRefreshAt = 0;
let bookingsRefreshing = false;
function refreshBookingsFresh() {
  if (!sb || demoMode || bookingsRefreshing) return;
  if (Date.now() - bookingsRefreshAt < 8000) return;
  bookingsRefreshAt = Date.now();
  bookingsRefreshing = true;
  Promise.all([
  currentUser? loadAccountBookings(true) : Promise.resolve(),
  currentUser? loadMyReviews(true) : Promise.resolve(),
  currentUser? loadMyFeedback(true) : Promise.resolve(),
  currentUser? loadMyWaitlist(true) : Promise.resolve(),
  currentUser? loadBookingStatusFeed(true) : Promise.resolve()
  ]).catch(() => {}).finally(() => {
  bookingsRefreshing = false;
  if ($('view-bookings').classList.contains('is-active')) renderMyBookings();
  refreshBadges();
  });
  refreshMyBookings(getMyBookings());
}


/* ---------- Upcoming booking mini bar (bottom) ---------- */
function nextUpcomingBooking() {
  const key = (e) => `${(e.snapshot || {}).date || ''} ${(e.snapshot || {}).time || ''}`;
  return mergedBookings().filter(e => {
    const b = e.snapshot || {};
    return safeStatus(b.status) === 'confirmed' && b.date && b.time &&
      !isPastSlot(b.date, b.time);
  }).sort((a, b) => key(a).localeCompare(key(b)))[0] || null;
}
function renderBookingMiniBar() {
  const bar = $('bookingMiniBar');
  if (!bar) return;
  const entry = currentUser ? nextUpcomingBooking() : null;
  const hide = !entry || currentView === 'bookings' || sheetOpen ||
    currentView === 'studio'; /* detail book bar owns the bottom there */
  if (hide) { bar.hidden = true; document.body.classList.remove('has-mini-bar'); return; }
  const b = entry.snapshot || {};
  const partner = entry.dbId ? latestPartnerStatus(entry.dbId) : null;
  const statusText = partner
    ? (partner.kind === 'chair_ready' ? 'Chair ready'
      : 'Running ' + statusDelayMins(partner) + ' mins late')
    : 'Confirmed';
  const dismissKey = 'hg-mini-dismiss:' + entry.code + ':' + statusText;
  try { if (sessionStorage.getItem(dismissKey)) { bar.hidden = true; document.body.classList.remove('has-mini-bar'); return; } } catch (e) {}
  const today = istToday();
  const day = b.date === today ? 'Today'
    : b.date === addDaysStr(today, 1) ? 'Tomorrow' : fmtDate(b.date);
  bar.innerHTML = `<button class="booking-mini-main" type="button" id="bookingMiniOpen">
    <span class="booking-mini-logo"><img src="./logo.png" alt="" width="34" height="34"></span>
    <span class="booking-mini-text"><strong>${esc(b.studioName || 'Studio')}</strong>
    <small>${esc(day)} ${esc(fmtTime(b.time))}${b.serviceNames ? ' · ' + esc(b.serviceNames) : ''}</small></span>
    <span class="booking-mini-status"><span class="booking-mini-dot" aria-hidden="true"></span>${esc(statusText)}</span>
    <span class="booking-mini-go" aria-hidden="true">›</span></button>
    <button class="booking-mini-close" type="button" id="bookingMiniClose" aria-label="Hide booking bar">✕</button>`;
  bar.hidden = false;
  document.body.classList.add('has-mini-bar');
  $('bookingMiniOpen').addEventListener('click', () => {
    showView('bookings');
    setTimeout(() => {
      const card = document.querySelector('[data-booking-card="' + entry.code + '"]');
      if (card) card.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
    }, 80);
  });
  $('bookingMiniClose').addEventListener('click', () => {
    try { sessionStorage.setItem(dismissKey, '1'); } catch (e) {}
    bar.hidden = true;
    document.body.classList.remove('has-mini-bar');
  });
}

const PASS_CACHE_KEY = 'hg-booking-pass-cache';
function clearBookingPassCache() {
  try { localStorage.removeItem(PASS_CACHE_KEY); } catch (e) {}
}
/* A pass stays useful through the visit itself (show it at the
   counter even a few minutes late), then expires at visit end. */
function bookingPassEnded(b) {
  if (!b || !b.date || !b.time) return true;
  const today = istToday();
  if (b.date < today) return true;
  if (b.date > today) return false;
  const dur = Number(b.totalDuration) || 30;
  return (toMins(b.time) + dur) * 60 <= istNowSeconds();
}
function isLivePassEntry(e) {
  const b = (e && e.snapshot) || {};
  return !!(e && e.code && safeStatus(b.status) === 'confirmed' &&
    b.date && b.time && !bookingPassEnded(b));
}
function cacheBookingPasses(entries) {
  try {
    const list = entries || [];
    const upcoming = list.filter(isLivePassEntry)
      .slice(0, 3).map(e => ({ code: e.code, snapshot: e.snapshot }));
    if (upcoming.length) {
      writeLS(PASS_CACHE_KEY, { userId: currentUser ? currentUser.id : null, at: Date.now(), entries: upcoming });
      return;
    }
    /* No live pass now. Clear the saved pass when this list is
       authoritative (account bookings actually loaded), or when
       a saved code now shows completed/cancelled/no-show/ended
       in the list. Never clear just because data has not loaded
       yet — that would defeat the offline pass. */
    const authoritative = !!(currentUser &&
      accountBookingsLoadedFor === currentUser.id);
    if (authoritative) { clearBookingPassCache(); return; }
    const c = readLS(PASS_CACHE_KEY, null);
    if (!c || !Array.isArray(c.entries) || !c.entries.length) return;
    const byCode = new Map(list.map(e => [e.code, e]));
    const kept = c.entries.filter(e =>
      isLivePassEntry(e) && !(byCode.has(e.code) && !isLivePassEntry(byCode.get(e.code))));
    if (!kept.length) clearBookingPassCache();
    else if (kept.length !== c.entries.length)
      writeLS(PASS_CACHE_KEY, { ...c, entries: kept });
  } catch (err) {}
}
function cachedBookingPassHtml() {
  const c = readLS(PASS_CACHE_KEY, null);
  if (!c || !Array.isArray(c.entries) || !c.entries.length) return '';
  /* A signed-in user's saved pass must never show to a guest or
     to a different account on the same phone. */
  const ownerId = currentUser ? currentUser.id : null;
  if ((c.userId || null) !== ownerId) { clearBookingPassCache(); return ''; }
  const live = c.entries.filter(isLivePassEntry);
  if (!live.length) { clearBookingPassCache(); return ''; }
  if (live.length !== c.entries.length)
    writeLS(PASS_CACHE_KEY, { ...c, entries: live });
  return `<h3 class="bookings-section-title">Booking Pass (saved on this phone)</h3>` + live.map(e => {
    const b = e.snapshot || {};
    return `<article class="booking-card simple confirmed"><div class="booking-pass">
    <span class="booking-pass-dot" aria-hidden="true"></span>
    <div class="booking-pass-main"><span class="booking-pass-label">Booking Pass</span><strong class="booking-pass-code">${esc(String(e.code).replace(/^MDZ-/, '').slice(-6))}</strong><span class="booking-pass-divider" aria-hidden="true"></span>
    <span>${esc(b.studioName || 'Studio')} · ${esc(b.barberName || 'Any barber')} · ${esc(fmtDate(b.date))} ${esc(fmtTime(b.time))}</span>
    <small>${esc(b.serviceNames || b.serviceName || '')} · Pay at shop ${inr(b.price || 0)} · Show this pass when you arrive. Works offline.</small></div></div></article>`;
  }).join('');
}
function visitNumberFor(e) {
  const b = e.snapshot || {};
  const same = mergedBookings().filter(x => {
    const y = x.snapshot || {};
    return safeStatus(y.status) === 'completed' &&
      ((b.studioDbId && y.studioDbId === b.studioDbId) || (b.studioId && y.studioId === b.studioId));
  }).length;
  return same + 1;
}
function bookingCardHtml(e) {
  const b = e.snapshot || {};
  const status = safeStatus(b.status);
  const past = !!(b.date && b.time && isPastSlot(b.date, b.time));
  const upcoming = status === 'confirmed' && !past;
  const byStudio = status === 'cancelled' && b.cancelledBy === 'partner';
  const reason = status === 'cancelled' ? cancelReasonLabel(b) : '';
  const statusLabel = byStudio ? 'Cancelled by studio'
    : status === 'no_show' ? 'No-show'
    : status === 'completed' ? '✓ Completed'
    : (status === 'confirmed' && past) ? 'Visit time over'
    : status === 'confirmed' ? '✓ Confirmed' : status;
  const studio = b.studioId ? findStudio(b.studioId) : null;
  const today = istToday();
  const dayLabel = b.date === today ? 'Today'
    : b.date === addDaysStr(today, 1) ? 'Tomorrow'
    : (b.date ? fmtDate(b.date) : '');
  return `
  <article class="booking-card simple ${status}" data-booking-card="${esc(e.code)}">
  <div class="booking-top">
    <div class="booking-when"><strong>${esc(dayLabel)}${b.time ? ' · ' + esc(fmtTime(b.time)) : ''}</strong>
    <span>${esc(b.date ? fmtDate(b.date) : '')}${b.totalDuration ? ' · ' + b.totalDuration + ' mins' : ''}</span></div>
    <span class="status ${status}">${esc(statusLabel)}</span>
  </div>
  <h3 class="booking-studio">${esc(b.studioName || 'Studio')}${b.area ? ' · ' + esc(b.area) : ''}</h3>
  <p class="booking-meta">${esc(b.serviceNames || b.serviceName || '')} · with ${esc(b.barberName || 'Any barber')}</p>
  ${upcoming ? `<div class="booking-pass">
    <span class="booking-pass-dot" aria-hidden="true"></span>
    <div class="booking-pass-main"><span class="booking-pass-label">Booking Pass</span><strong class="booking-pass-code">${esc(String(e.code).replace(/^MDZ-/, '').slice(-6))}</strong><span class="booking-pass-divider" aria-hidden="true"></span>
    <span>${esc(b.studioName || 'Studio')} · ${esc(b.barberName || 'Any barber')} · ${esc(dayLabel)} ${b.time ? esc(fmtTime(b.time)) : ''}</span>
    <small>Show this pass when you arrive.${visitNumberFor(e) >= 2 ? ' · Regular Visit #' + visitNumberFor(e) : ''}</small></div>
  </div>` : ''}
  ${upcoming ? `<p class="pay-line">Pay at shop: <strong>${inr(b.price || 0)}</strong></p>`
    : status === 'completed' ? `<p class="pay-line done">✓ Completed · ${inr(b.price || 0)} paid at shop</p>`
    : (status === 'confirmed' && past) ? '<p class="past-note">Visit time over — studio will mark it completed.</p>' : ''}
  ${b.bookedForName ? `<p class="booking-note">For: <strong>${esc(b.bookedForName)}</strong></p>` : ''}
  ${upcoming && studio && b.barberName && b.barberName !== 'Any barber' && studio.barbers.some(x => x.name === b.barberName && x.onlineEnabled === false)
    ? `<p class="booking-note">Your barber ${esc(b.barberName)} is currently offline for online bookings — another barber will serve you, or the studio will inform you here.</p>` : ''}
  ${status === 'confirmed' ? partnerStatusHtml(e, b) + ownStatusHtml(e) : ''}
  ${b.partnerMessage ? `<p class="booking-note">Studio message: ${esc(b.partnerMessage)}</p>` : ''}
  ${b.customerNote ? `<p class="booking-note">Your note: ${esc(b.customerNote)}</p>` : ''}
  ${reason ? `<p class="cancel-reason">${byStudio ? 'Studio said: ' : 'Reason: '}${esc(reason)}${b.cancelNote ? ' — ' + esc(b.cancelNote) : ''}</p>` : ''}
  ${status === 'no_show' ? '<p class="cancel-reason">Marked no-show. Repeated no-shows block booking for 30 days.</p>' : ''}
  ${upcoming ? bookingStatusActionsHtml(e, b) : ''}
  ${status === 'completed' ? reviewBoxHtml(e, b) : ''}
  <div class="booking-actions">
  ${upcoming ? `<button class="btn btn-gold btn-sm" data-wa-confirm="${esc(e.code)}">WhatsApp confirmation</button>
  <button class="btn btn-ghost btn-sm" data-ics="${esc(e.code)}">Add to Calendar</button>
  ${studio ? `<a class="btn btn-ghost btn-sm" href="${esc(directionsUrl(studio))}" target="_blank" rel="noopener">Directions</a>` : ''}
  ${e.dbId && (b.rescheduleCount || 0) < 3 ? `<button class="btn btn-ghost btn-sm" data-reschedule="${esc(e.code)}">Reschedule</button>` : ''}
  <button class="btn btn-danger btn-sm" data-cancel="${esc(e.code)}">Cancel</button>` : ''}
  ${b.studioId ? `<button class="btn btn-ghost btn-sm" data-rebook="${esc(e.code)}">Book again</button>` : ''}
  ${status === 'completed' ? `<button class="btn btn-ghost btn-sm" data-remind4="${esc(e.code)}">Remind me in 4 weeks</button>` : ''}
  </div>
  <p class="booking-id">Booking ID ${esc(e.code)}</p>
  </article>`;
}

function renderMyBookings() {
  renderAccountCard();
  renderWaitlistSection();
  if (currentUser && myWaitlistLoadedFor !== currentUser.id) {
  loadMyWaitlist().then(() => renderWaitlistSection());
  }
  if (currentUser && myFeedbackLoadedFor!== currentUser.id) {
  loadMyFeedback().then(() => { renderNotificationSection(); refreshBadges(); });
  }
  if (currentUser && accountBookingsLoadedFor!== currentUser.id) {
  loadAccountBookings().then(() => {
  if ($('view-bookings').classList.contains('is-active')) renderMyBookings();
  });
  }
  if (currentUser && sb && !demoMode &&
      bookingStatusFeedLoadedFor !== currentUser.id) {
  loadBookingStatusFeed().then(() => {
  if ($('view-bookings').classList.contains('is-active')) renderMyBookings();
  });
  }
  renderRepeatPrompt();
  if (currentUser && myReviewsLoadedFor!== currentUser.id) {
  loadMyReviews().then(() => {
  if ($('view-bookings').classList.contains('is-active')) renderMyBookings();
  });
  }
  const entries = mergedBookings();
  cacheBookingPasses(entries);
  if (!entries.length) {
  const cachedPass = cachedBookingPassHtml();
  if (cachedPass) { $('myBookings').innerHTML = cachedPass; watchReveal($('myBookings')); return; }
  $('myBookings').innerHTML = `
  <div class="empty"><div class="empty-ico">M</div>
  <h3>No bookings yet</h3><p>Find a studio near you and book your first slot.</p>
  <button class="btn btn-gold" data-nav="home">Browse studios</button></div>`;
  bindNav($('myBookings'));
  watchReveal($('myBookings'));
  refreshBookingsFresh();
  return;
  }
  /* Upcoming first (soonest first); completed / no-show /
  cancelled / visit-time-over go to the Past section, so a
  partner Complete mark visibly moves the booking there. */
  const key = (e) => `${(e.snapshot || {}).date || ''} ${(e.snapshot || {}).time || ''}`;
  const isUpcoming = (e) => {
  const b = e.snapshot || {};
  return safeStatus(b.status) === 'confirmed' &&
 !(b.date && b.time && isPastSlot(b.date, b.time));
  };
  const upcoming = entries.filter(isUpcoming)
 .sort((a, b) => key(a).localeCompare(key(b)));
  const past = entries.filter(e =>!isUpcoming(e))
 .sort((a, b) => key(b).localeCompare(key(a)));
  $('myBookings').innerHTML =
  (upcoming.length
 ? `<h3 class="bookings-section-title">Upcoming</h3>` +
  upcoming.map(bookingCardHtml).join('')
  : '') +
  (past.length
 ? `<h3 class="bookings-section-title">Past</h3>` +
  past.map(bookingCardHtml).join('')
  : '');
  $('myBookings').querySelectorAll('[data-cancel]').forEach(btn =>
  btn.addEventListener('click', () => cancelBooking(btn.dataset.cancel, btn)));
  $('myBookings').querySelectorAll('[data-rebook]').forEach(btn =>
  btn.addEventListener('click', () => bookAgain(btn.dataset.rebook)));
  $('myBookings').querySelectorAll('[data-remind4]').forEach(btn =>
  btn.addEventListener('click', () => {
  const entry = mergedBookings().find(x => x.code === btn.dataset.remind4);
  if (entry) downloadRemindIcs(entry.snapshot || {}, entry.code);
  }));
  $('myBookings').querySelectorAll('[data-reschedule]').forEach(btn =>
  btn.addEventListener('click', () => startReschedule(btn.dataset.reschedule)));
  $('myBookings').querySelectorAll('[data-booking-status]').forEach(btn =>
  btn.addEventListener('click', () =>
  sendBookingStatus(btn.dataset.bookingCode, btn.dataset.bookingStatus)));
  $('myBookings').querySelectorAll('[data-ics]').forEach(btn =>
  btn.addEventListener('click', () => {
  const entry = mergedBookings().find(x => x.code === btn.dataset.ics);
  if (entry) downloadBookingIcs(entry.snapshot || {}, entry.code);
  }));
  $('myBookings').querySelectorAll('[data-wa-confirm]').forEach(btn =>
  btn.addEventListener('click', () => {
  const entry = mergedBookings().find(x => x.code === btn.dataset.waConfirm);
  if (entry) shareBookingWhatsApp(entry.snapshot || {}, entry.code);
  }));
  /* Star picker: tap fills 1..n, value kept on the box. */
  $('myBookings').querySelectorAll('[data-review-box]').forEach(box => {
  box.querySelectorAll('[data-review-star]').forEach(star =>
  star.addEventListener('click', () => {
  const n = Number(star.dataset.reviewStar);
  box.dataset.rating = String(n);
  box.querySelectorAll('[data-review-star]').forEach(x => {
  const on = Number(x.dataset.reviewStar) <= n;
  x.classList.toggle('is-on', on);
  x.setAttribute('aria-checked', String(Number(x.dataset.reviewStar) === n));
  });
  const err = box.querySelector('[data-review-err]');
  if (err) err.textContent = '';
  }));
  box.querySelectorAll('[data-review-chip]').forEach(chip =>
  chip.addEventListener('click', () => {
  const on = chip.classList.toggle('is-on');
  chip.setAttribute('aria-pressed', String(on));
  }));
  const submit = box.querySelector('[data-review-submit]');
  if (submit) submit.addEventListener('click', () =>
  submitReview(submit.dataset.reviewSubmit, box));
  });
  watchReveal($('myBookings'));
  refreshBookingsFresh();
}

/* Refresh legacy device bookings' status (code+mobile lookup
  still works for bookings made before verification). */
async function refreshMyBookings(entries) {
  if (!sb || demoMode) return;
  let changed = false;
  for (const e of entries) {
  if (e.demo) continue;
  const { data, error } = await sb.rpc('get_my_booking', { p_code: e.code, p_mobile: e.mobile });
  const row = Array.isArray(data)? data[0] : data;
  if (!error && row && e.snapshot) {
  const next = {
  status: row.status,
  cancelReason: row.cancel_reason || null,
  cancelledBy: row.cancelled_by || null,
  serviceNames: row.service_names || e.snapshot.serviceNames || null,
  totalDuration: row.total_duration_min || e.snapshot.totalDuration || null,
  customerNote: row.customer_note || e.snapshot.customerNote || null,
  partnerMessage: row.partner_message || e.snapshot.partnerMessage || null,
  bookedForName: row.booked_for_name || e.snapshot.bookedForName || null,
  cancelNote: row.cancel_note || e.snapshot.cancelNote || null,
  price: row.price!= null? row.price : e.snapshot.price
  };
  if (next.status!== e.snapshot.status ||
  next.cancelReason!== (e.snapshot.cancelReason || null) ||
  next.cancelledBy!== (e.snapshot.cancelledBy || null) ||
  next.serviceNames!== (e.snapshot.serviceNames || null) ||
  next.partnerMessage!== (e.snapshot.partnerMessage || null) ||
  next.totalDuration!== (e.snapshot.totalDuration || null)) {
  Object.assign(e.snapshot, next);
  changed = true;
  }
  }
  }
  if (changed) {
  saveMyBookings(entries);
  if ($('view-bookings').classList.contains('is-active')) renderMyBookings();
  refreshBadges();
  }
}

async function cancelBooking(code, btn) {
  const entry = mergedBookings().find(e => e.code === code);
  if (!entry) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Cancelling…'; }
  if (!entry.demo && sb &&!demoMode) {
  let error = null;
  if (entry.account && entry.dbId) {
  ({ error } = await sb.rpc('cancel_own_booking', { p_booking_id: entry.dbId }));
  /* Migration not run yet: fall back to code+mobile. */
  if (error && /function|schema cache|does not exist/i.test(String(error.message || ''))) {
  const res = await sb.rpc('cancel_my_booking', { p_code: code, p_mobile: entry.mobile });
  error = res.error || (Array.isArray(res.data) &&!res.data.length
 ? new Error('booking_not_cancellable') : null);
  }
  } else {
  const res = await sb.rpc('cancel_my_booking', { p_code: code, p_mobile: entry.mobile });
  error = res.error || (Array.isArray(res.data) &&!res.data.length
 ? new Error('booking_not_cancellable') : null);
  }
  if (error) {
  toast('Could not cancel — the slot may have already started.');
  if (btn) { btn.disabled = false; btn.textContent = 'Cancel booking'; }
  return;
  }
  const studio = entry.snapshot && findStudio(entry.snapshot.studioId);
  if (studio) delete bookedCache[bookedKey(studio, entry.snapshot.date)];
  }
  entry.snapshot = {...(entry.snapshot || {}), status: 'cancelled' };
  const local = getMyBookings();
  const localEntry = local.find(e => e.code === code);
  if (localEntry) {
  localEntry.snapshot = {...(localEntry.snapshot || {}), status: 'cancelled' };
  saveMyBookings(local);
  }
  accountBookingsLoadedFor = null;
  toast('Booking cancelled. The slot is free again.');
  renderMyBookings();
  refreshBadges();
}



/* ---------- Slot waitlist ----------
  Tap a SOLD slot to queue for it. If a cancellation frees the
  slot, the first in queue is flagged "notified" server-side
  with a 30-minute claim window; they see it in My Bookings
  (no push server on the free plan, so the app shows it on
  open/refresh) and claim by completing the normal booking. */
async function joinWaitlist(s, time, btn) {
  if (!sb || demoMode || !s.dbId) {
  toast('Waiting list needs the live app — please refresh.');
  return;
  }
  if (!currentUser) {
  toast('Login with Google to join the waiting list (not confirmed).');
  loginWithGoogle();
  return;
  }
  if (!profileMobile()) {
  toast('Save your mobile first — book any free slot once, or add it in My Bookings.');
  closeSheet(() => showView('bookings'));
  return;
  }
  const picked = selectedServices();
  if (!picked.length) { toast('Please select a service first.'); return; }
  const barber = booking.barberId === 'any' ? null
  : s.barbers.find(b => b.id === booking.barberId);
  if (!window.confirm(
  `Join the waiting list for ${fmtDate(booking.date)} at ${fmtTime(time)}?\n` +
  `${servicesLabel()} · ${totalDuration()} mins at ${s.name}.\n` +
  'This is not a booking and does not guarantee the slot. ' +
  'We will inform you in My Bookings only if someone cancels and you are first in the queue — then you get 30 minutes to claim it.')) return;
  if (btn) btn.disabled = true;
  const { data, error } = await sb.rpc('join_waitlist', {
  p_studio_id: s.dbId,
  p_service_ids: picked.map(x => x.dbId),
  p_barber_id: barber ? barber.dbId : null,
  p_date: booking.date,
  p_slot: time
  });
  if (btn) btn.disabled = false;
  if (error) {
  const msg = String(error.message || '');
  if (/function|schema cache|does not exist/i.test(msg))
  toast('Waitlist is not live yet — please try again shortly.');
  else if (msg.includes('slot_available')) {
  toast('Good news — that slot is free now. Please book it.');
  delete bookedCache[bookedKey(s, booking.date)];
  refreshSlotGrid(s);
  } else if (msg.includes('waitlist_limit'))
  toast('You already have 3 waitlist entries. Cancel one in My Bookings first.');
  else if (msg.includes('waitlist_daily_limit'))
  toast('Waitlist limit for today reached — please try tomorrow.');
  else if (/login_required|mobile_required|booking_blocked/.test(msg))
  toast(friendlyVerifyError(error));
  else if (msg.includes('slot_in_past'))
  toast('That time has passed — please choose another slot.');
  else toast('Could not join the waitlist — please try again.');
  return;
  }
  const row = Array.isArray(data) ? data[0] : data;
  const pos = row && row.position ? row.position : 1;
  toast(row && row.already_waitlisted
  ? `You are already in this waiting list — position ${pos}. This is not a booking.`
  : `Added to waiting list — position ${pos}. Not confirmed: we will inform you in My Bookings only if someone cancels.`);
  myWaitlistLoadedFor = null;
  loadMyWaitlist(true).then(() => renderWaitlistSection());
}
async function loadMyWaitlist(force = false) {
  if (!sb || !currentUser || demoMode) { myWaitlist = []; return; }
  if (!force && myWaitlistLoadedFor === currentUser.id) return;
  const { data, error } = await sb.rpc('my_waitlist');
  if (error) return; /* migration not run yet */
  myWaitlist = data || [];
  myWaitlistLoadedFor = currentUser.id;
  refreshBadges();
}
function waitlistCardHtml(w) {
  const time = String(w.slot_time).slice(0, 5);
  const notified = w.status === 'notified';
  const deadline = w.claim_deadline ? new Date(w.claim_deadline) : null;
  const minsLeft = deadline
  ? Math.max(0, Math.round((deadline - Date.now()) / 60000)) : null;
  const statusLabel = notified ? 'Slot open — book now'
  : w.status === 'waiting' ? `Waiting · position ${w.position || 1}`
  : w.status === 'claimed' ? 'Booked'
  : w.status === 'expired' ? 'Expired' : 'Cancelled';
  return `<article class="booking-card waitlist-card ${esc(w.status)}">
  <div class="booking-head">
  <strong>${esc(w.studio_name)} · ${esc(w.studio_area || '')}</strong>
  <span class="status ${notified ? 'confirmed' : esc(w.status)}">${esc(statusLabel)}</span>
  </div>
  <p class="booking-meta">${esc(w.service_names || '')}${w.barber_name ? ' with ' + esc(w.barber_name) : ''}<br>
  ${fmtDate(w.booking_date)} · ${esc(timeRangeLabel(time, w.total_duration_min))} (${w.total_duration_min} mins) · Pay at shop ${inr(w.total_price || 0)}</p>
  ${notified ? `<p class="waitlist-open-note">Someone cancelled — this slot is open for you${minsLeft !== null ? ` for about ${minsLeft} more minute${minsLeft === 1 ? '' : 's'}` : ''}. Book it now before it goes to the next person.</p>` : ''}
  ${w.status === 'waiting' ? '<p class="booking-note">Waiting list only — this is not a booking and the slot is not guaranteed. If someone cancels, the first person in the queue gets 30 minutes to claim it. We will inform you here in My Bookings.</p>' : ''}
  ${(notified || w.status === 'waiting') ? `<div class="booking-actions">
  ${notified ? `<button class="btn btn-gold btn-sm" data-waitlist-claim="${esc(w.id)}" type="button">Book this slot now</button>` : ''}
  <button class="btn btn-ghost btn-sm" data-waitlist-cancel="${esc(w.id)}" type="button">Leave waitlist</button>
  </div>` : ''}
  </article>`;
}
function renderWaitlistSection() {
  const wrap = $('waitlistSection');
  if (!wrap) return;
  const active = (myWaitlist || []).filter(w =>
  w.status === 'waiting' || w.status === 'notified');
  if (!currentUser || !active.length) { wrap.innerHTML = ''; return; }
  const open = active.filter(w => w.status === 'notified');
  wrap.innerHTML = `<div class="account-card waitlist-section">
  <strong>Waiting list (not confirmed)</strong>
  ${open.length ? '<p class="waitlist-open-note">A waitlisted slot is open for you — book it within the claim window below.</p>' : ''}
  ${active.map(waitlistCardHtml).join('')}
  </div>`;
  wrap.querySelectorAll('[data-waitlist-cancel]').forEach(btn =>
  btn.addEventListener('click', () => cancelWaitlist(btn.dataset.waitlistCancel, btn)));
  wrap.querySelectorAll('[data-waitlist-claim]').forEach(btn =>
  btn.addEventListener('click', () => claimWaitlist(btn.dataset.waitlistClaim)));
}
async function cancelWaitlist(id, btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Leaving…'; }
  const { error } = await sb.rpc('cancel_waitlist', { p_id: id });
  if (error) {
  toast('Could not leave the waitlist — please try again.');
  if (btn) { btn.disabled = false; btn.textContent = 'Leave waitlist'; }
  return;
  }
  toast('Removed from the waitlist.');
  myWaitlistLoadedFor = null;
  await loadMyWaitlist(true);
  renderWaitlistSection();
}
function claimWaitlist(id) {
  const w = (myWaitlist || []).find(x => x.id === id);
  if (!w) return;
  const s = STUDIOS.find(x => x.dbId === w.studio_id)
  || findStudio(w.studio_slug);
  if (!s) { toast('This studio is not available right now.'); return; }
  const ids = (Array.isArray(w.service_ids) ? w.service_ids : [])
  .map(dbId => (s.services.find(x => x.dbId === dbId) || {}).id)
  .filter(Boolean);
  const barber = w.barber_id
  ? s.barbers.find(b => b.dbId === w.barber_id) : null;
  /* Fresh availability, then open booking preselected. */
  delete bookedCache[bookedKey(s, w.booking_date)];
  fetchBookedSlots(s, w.booking_date).then(() => {
  startBooking(s.id, ids[0] || null, {
  serviceIds: ids,
  barberId: barber ? barber.id : 'any',
  date: w.booking_date,
  time: String(w.slot_time).slice(0, 5),
  waitlistId: w.id
  });
  toast('This slot opened for you — confirm the booking now before the claim time ends.');
  });
}

/* ---------- Features batch 1: favourites, near me, offers,
  share, holidays, reminders, book again ---------- */
async function loadFavourites(force = false) {
  if (!sb ||!currentUser || demoMode) return;
  if (!force && favouritesLoadedFor === currentUser.id) return;
  const { data, error } = await sb.rpc('my_favourites');
  if (error) return; /* migration not run yet */
  favouriteIds = new Set((data || []).map(r => r.studio_id));
  favouritesLoadedFor = currentUser.id;
  renderStudios(true);
  if (currentStudioId && $('view-studio').classList.contains('is-active'))
  openStudio(currentStudioId);
}
async function toggleFavourite(studioId, reopenDetail = false) {
  const s = findStudio(studioId);
  if (!s ||!s.dbId || demoMode) { toast('Favourites need the live app — please refresh.'); return; }
  if (!currentUser) { toast('Login with Google to save favourites ♥'); loginWithGoogle(); return; }
  const was = favouriteIds.has(s.dbId);
  if (was) favouriteIds.delete(s.dbId); else favouriteIds.add(s.dbId);
  renderStudios(true);
  if (reopenDetail) openStudio(studioId);
  const { data, error } = await sb.rpc('toggle_favourite', { p_studio_id: s.dbId });
  if (error) {
  if (was) favouriteIds.add(s.dbId); else favouriteIds.delete(s.dbId);
  renderStudios(true);
  if (reopenDetail) openStudio(studioId);
  toast(/function|schema cache|does not exist/i.test(String(error.message || ''))
 ? 'Favourites are not live yet — please try again shortly.'
  : 'Could not update favourite — please try again.');
  return;
  }
  if (data === true) favouriteIds.add(s.dbId); else favouriteIds.delete(s.dbId);
  toast(data? '♥ Added to favourites' : 'Removed from favourites');
  renderStudios(true);
  if (reopenDetail) openStudio(studioId);
}
async function loadHolidays() {
  if (!sb || demoMode || holidaysLoaded) return;
  const from = istToday();
  const { data, error } = await sb.rpc('studio_holidays_range', {
  p_from: from, p_to: addDaysStr(from, 60)
  });
  if (error) return; /* migration not run yet */
  studioHolidays = {};
  (data || []).forEach(r => {
  const ds = String(r.holiday_date).slice(0, 10);
  (studioHolidays[r.studio_id] = studioHolidays[r.studio_id] || {})[ds] =
  r.reason || '';
  });
  holidaysLoaded = true;
  renderStudios(true);
  refreshAvailabilityUi();
  if (sheetOpen && sheetStep === 3) renderSheet('next');
}
function haversineKm(lat1, lng1, lat2, lng2) {
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return Infinity;
  const rad = (d) => d * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
  Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function distanceOf(s) {
  if (userLocation) {
    if (s.latitude == null || s.longitude == null) return Infinity;
    const km = haversineKm(userLocation.lat, userLocation.lng,
      Number(s.latitude), Number(s.longitude));
    return Number.isFinite(km) ? km : Infinity;
  }
  return Number(s.distanceKm) || 99;
}
function distanceLabel(s) {
  if (!userLocation || s.latitude == null || s.longitude == null) return '';
  const km = distanceOf(s);
  if (!Number.isFinite(km)) return '';
  return km < 1 ? `${Math.max(50, Math.round(km * 1000 / 50) * 50)} m away` : `${km.toFixed(1)} km away`;
}

/* ---------- Location: nearby-first, browser-only ----------
   Coordinates live only in this page's memory. They are never
   sent to Supabase or any server; distances are computed here. */
const LOC_CHOICE_KEY = 'hg-location-choice'; // granted | denied | dismissed
let locationWatchId = null;
const locChoice = () => { try { return localStorage.getItem(LOC_CHOICE_KEY); } catch (e) { return null; } };
const setLocChoice = (v) => { try { localStorage.setItem(LOC_CHOICE_KEY, v); } catch (e) { /* private mode */ } };
function nearMeShow(msg) {
  const status = $('nearMeStatus');
  if (status) { status.hidden = !msg; status.textContent = msg || ''; }
}
function syncLocationUi() {
  const nearBtn = $('locationNearBtn');
  if (nearBtn) nearBtn.textContent = userLocation
    ? '↻ Refresh my location — nearest first'
    : '◎ Use my location — Near me';
}
function applyUserLocation(pos, { sortNearest = true } = {}) {
  const lat = Number(pos && pos.coords && pos.coords.latitude);
  const lng = Number(pos && pos.coords && pos.coords.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)
      || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    nearMeShow('Could not get your location — browse by area instead.');
    return;
  }
  userLocation = { lat, lng };
  setLocChoice('granted');
  if (sortNearest) {
    filters.sort = 'distance';
    const sel = $('sortSelect'); if (sel) sel.value = 'distance';
  }
  nearMeShow('');
  syncLocationUi();
  renderStudios(true);
  startLocationWatch();
}
function startLocationWatch() {
  if (locationWatchId !== null || !navigator.geolocation) return;
  locationWatchId = navigator.geolocation.watchPosition((pos) => {
    if (!userLocation) return;
    const moved = haversineKm(userLocation.lat, userLocation.lng,
      pos.coords.latitude, pos.coords.longitude);
    if (moved >= 0.5) { /* only re-sort on a real move */
      const la = Number(pos.coords.latitude), lo = Number(pos.coords.longitude);
      if (Number.isFinite(la) && Number.isFinite(lo)) {
        userLocation = { lat: la, lng: lo };
        renderStudios(true);
      }
    }
  }, () => { /* watch errors are silent; manual refresh still works */ },
  { timeout: 20000, maximumAge: 120000 });
}
function useNearMe(btn) {
  if (!navigator.geolocation) {
    nearMeShow('Location is not available on this device — browse by area instead.');
    return;
  }
  const buttons = [btn, $('locationNearBtn')].filter(Boolean);
  buttons.forEach(b => { b.disabled = true; });
  nearMeShow('Finding your location…');
  navigator.geolocation.getCurrentPosition((pos) => {
    buttons.forEach(b => { b.disabled = false; });
    applyUserLocation(pos);
  }, (err) => {
    buttons.forEach(b => { b.disabled = false; });
    if (err && err.code === 1) { /* permission denied */
      setLocChoice('denied');
      if (!userLocation && filters.sort === 'distance') {
        filters.sort = 'rating';
        const sel = $('sortSelect'); if (sel) sel.value = 'rating';
        renderStudios(true);
      }
      nearMeShow('Location permission denied — no problem. Studios are sorted by rating; tap your area above anytime to try again.');
    } else {
      nearMeShow('Could not get your location — check GPS and tap your area above to retry.');
    }
    syncLocationUi();
  }, { timeout: 10000, maximumAge: 300000 });
}
/* On load: silently use location only if permission was already
   granted; otherwise show the gentle prompt (unless the customer
   dismissed/denied before — then Near me remains as the retry). */
function initLocation() {
  syncLocationUi();
  if (!navigator.geolocation) return;
  const silentRefresh = () => {
    if (!userLocation || document.hidden) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => applyUserLocation(pos, { sortNearest: false }),
      () => { /* silent */ }, { timeout: 10000, maximumAge: 60000 });
  };
  document.addEventListener('visibilitychange', silentRefresh);
  if (navigator.permissions && navigator.permissions.query) {
    navigator.permissions.query({ name: 'geolocation' }).then((st) => {
      if (st.state === 'granted') {
        navigator.geolocation.getCurrentPosition(
          (pos) => applyUserLocation(pos),
          () => { /* silent: area sheet Near me still available */ },
          { timeout: 10000, maximumAge: 300000 });
      } else if (st.state === 'denied') {
        setLocChoice('denied');
      }
      st.onchange = () => { if (st.state === 'granted' && !userLocation) useNearMe(null); };
    }).catch(() => { /* permissions API unsupported: area sheet only */ });
  }
}

/* ---------- Home sections ----------
  Suggestion sections (Recommended / Featured / Popular /
  Recently viewed) were removed 2027-01-01: shops show
  nearby-first and filters refine the one main list.
  Testimonials are built from REAL loaded data only, hidden
  in demo mode — never fake reviews. */
const RECENT_KEY = 'hg-recent-studios';
function recentStudioIds() {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
  } catch (e) { return []; }
}
function rememberRecentStudio(id) {
  try {
    const ids = [id, ...recentStudioIds().filter(x => x !== id)].slice(0, 6);
    localStorage.setItem(RECENT_KEY, JSON.stringify(ids));
  } catch (e) { /* private mode */ }
}
function miniStudioCard(s) {
  return `<button class="mini-card" data-mini-open="${esc(s.id)}" type="button">
  <img src="${esc(imgAt(s.photo, 600))}" srcset="${esc(imgSrcset(s.photo, [400, 600]))}" sizes="200px" alt="" loading="lazy" decoding="async">
  <span class="mini-card-body"><strong>${esc(s.name)} ${demoBadge(s)}</strong>
  <small>${esc(s.area)}${showRating(s) ? ' · ' + s.rating.toFixed(1) + ' ★' : ' · New studio'} · From ${esc(priceLabel(s))}</small></span>
  </button>`;
}
function wireMiniCards(wrap) {
  wrap.querySelectorAll('[data-mini-open]').forEach(btn =>
    btn.addEventListener('click', () => openStudio(btn.dataset.miniOpen)));
}
function renderHomeSections() {
  if (window.__renderMarketplaceHome) window.__renderMarketplaceHome();
  const studios = getAllStudios();
  /* No suggestion sections on home (Hari, 2027-01-01): the main
     list is nearby-first and filters refine it. Testimonials
     below the list stay — real review text only, hidden in demo
     mode and when no real review text exists. */
  const testiWrap = $('testimonials');
  if (testiWrap) {
    const seededTexts = new Set(DEMO_STUDIOS.flatMap(s =>
      (s.reviewsList || []).map(r => String(r.text || '').trim())));
    const real = demoMode ? [] : studios.flatMap(s =>
      (s.reviewsList || [])
        .filter(r => r.rating >= 4 && String(r.text || '').trim().length >= 12 &&
          !seededTexts.has(String(r.text || '').trim()))
        .map(r => ({ ...r, studioName: s.name, studioId: s.id })))
      .slice(0, 6);
    testiWrap.innerHTML = real.length ? `<div class="home-section">
      <h3>What customers say</h3>
      <div class="mini-row">${real.map(r => `
        <button class="testimonial-card" data-mini-open="${esc(r.studioId)}" type="button">
        <span class="rating">${'★'.repeat(Math.min(5, Math.round(r.rating)))}</span>
        <span class="testimonial-text">${esc(String(r.text).trim())}</span>
        <small>${esc(r.name || 'Mudizo customer')} · ${esc(r.studioName)}</small>
        </button>`).join('')}</div>
      </div>` : '';
    wireMiniCards(testiWrap);
  }
}


/* ---------- Onboarding (first visit, once per device) ---------- */
const ONBOARD_KEY = 'hg-onboarded-v1';
const ONBOARD_STEPS = [
  ['Find your studio', 'Search by studio, service or area. Compare price, rating and live slots — SOLD means all barbers are busy at that time.'],
  ['Book your chair', 'Pick services, barber and a free time. Login with Google only at confirm — your slot is confirmed instantly, no waiting for shop approval.'],
  ['Pay at the shop', 'No advance payment. Pay directly at the studio after your service. Cancel or reschedule anytime from My Bookings.']
];
let onboardStep = 0;
function renderOnboarding() {
  const wrap = $('onboardBackdrop');
  if (!wrap) return;
  const [head, text] = ONBOARD_STEPS[onboardStep];
  $('onboardHead').textContent = head;
  $('onboardText').textContent = text;
  $('onboardStepLabel').textContent = `Step ${onboardStep + 1} of ${ONBOARD_STEPS.length}`;
  $('onboardNext').textContent = onboardStep === ONBOARD_STEPS.length - 1 ? 'Start booking' : 'Next';
  [...$('onboardDots').children].forEach((d, i) =>
    d.classList.toggle('is-on', i === onboardStep));
}
function closeOnboarding() {
  const wrap = $('onboardBackdrop');
  if (wrap) wrap.hidden = true;
  try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e) { /* private mode */ }
  if (!navRestoring && navHas('onboarding')) navCloseType('onboarding');
}
function openOnboarding() {
  const wrap = $('onboardBackdrop');
  if (!wrap) return;
  onboardStep = 0;
  wrap.hidden = false;
  renderOnboarding();
  if (!navRestoring && !navHas('onboarding')) {
    navPush('onboarding', () => { wrap.hidden = true; });
  }
  const next = $('onboardNext');
  if (next) next.focus({ preventScroll: true });
}
function maybeShowOnboarding() {
  let seen = false;
  try { seen = localStorage.getItem(ONBOARD_KEY) === '1'; } catch (e) { seen = false; }
  if (seen) return;
  /* After the splash, only on the home view. */
  setTimeout(() => {
    if (currentView === 'home' && !sheetOpen) openOnboarding();
  }, reducedMotion() ? 400 : 1750);
}
function bindOnboarding() {
  const next = $('onboardNext'), skip = $('onboardSkip'), wrap = $('onboardBackdrop');
  if (!next || !skip || !wrap) return;
  next.addEventListener('click', () => {
    if (onboardStep < ONBOARD_STEPS.length - 1) {
      onboardStep += 1; renderOnboarding();
    } else closeOnboarding();
  });
  skip.addEventListener('click', closeOnboarding);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) closeOnboarding(); });
  ['howItWorksBtn', 'howItWorksBtnFooter'].forEach(id => {
    const b = $(id);
    if (b) b.addEventListener('click', () => {
      openOnboarding();
    });
  });
}

/* ---------- Report a studio ----------
  Goes to the Mudizo team (admin Feedback/complaints) with the
  studio attached server-side. Customers never contact the
  studio directly — contact privacy stays intact. */
function openReportStudio(s) {
  if (!s || !s.dbId || demoMode) {
    toast('Reporting needs the live app — please refresh.');
    return;
  }
  openFeedback({
    category: 'studio_issue',
    studioDbId: s.dbId,
    studioName: s.name,
    message: ''
  });
  toast('Tell the Mudizo team what happened at ' + s.name + '.');
}

/* ---------- In-app notification centre ----------
  Derived from the customer's own bookings / waitlist /
  feedback — no push server, no duplicates (stable event ids),
  read state kept on this device. */
const NOTIF_READ_KEY = 'hg-notif-read-v1';
function notifReadIds() {
  try {
    const v = JSON.parse(localStorage.getItem(NOTIF_READ_KEY) || '[]');
    return new Set(Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);
  } catch (e) { return new Set(); }
}
function notifDayLabel(date){
  if(!date) return '';
  const today=istToday();
  return date===today?'Today':date===addDaysStr(today,1)?'Tomorrow':fmtDate(date);
}
function notificationEvents() {
  const events = [];
  if (!currentUser) return events;
  mergedBookings().forEach(e => {
    const b = e.snapshot || {};
    const when = b.date && b.time ? `${notifDayLabel(b.date)} · ${fmtTime(b.time)}` : '';
    const meta = [when, b.serviceNames || ''].filter(Boolean).join(' · ');
    const studio = b.studioName || 'Studio';
    if (b.status === 'confirmed' && b.date && b.time && !isPastSlot(b.date, b.time)) {
      const start = new Date(`${b.date}T${b.time}:00+05:30`).getTime();
      const mins = Math.round((start - Date.now()) / 60000);
      if (mins > 0 && mins <= 120) {
        events.push({ id:`reminder:${e.code}:${b.date}:${b.time}`, icon:'◷', tone:'gold',
          title:`Reminder · in ${mins} min${mins===1?'':'s'}`, studio, meta,
          note:'Please reach 5 minutes early.', sort:Date.now()-3600000 });
      } else {
        events.push({ id:`confirmed:${e.code}:${b.date}:${b.time}`, icon:'✓', tone:'green',
          title:(b.rescheduleCount||0)>0?'Booking rescheduled':'Booking confirmed', studio, meta,
          note:'Pay at the shop.', sort:start-86400000 });
      }
    } else if (b.status === 'cancelled') {
      events.push({ id:`cancelled:${e.code}:${b.date}:${b.time}`, icon:'✕', tone:'red',
        title:b.cancelledBy==='partner'?'Cancelled by studio':'Booking cancelled', studio, meta,
        note:b.cancelNote||'', sort:b.date&&b.time?new Date(`${b.date}T${b.time}:00+05:30`).getTime():0 });
    } else if (b.status === 'completed') {
      events.push({ id:`completed:${e.code}`, icon:'★', tone:'gold', title:'Visit completed',
        studio, meta, note:'Rate your visit in My Bookings.',
        sort:b.date&&b.time?new Date(`${b.date}T${b.time}:00+05:30`).getTime():0 });
    }
  });
  const bookingsByDbId = new Map(mergedBookings().filter(e=>e.dbId).map(e=>[String(e.dbId),e]));
  (bookingStatusFeed || []).forEach(r => {
    if (!r || (r.kind !== 'chair_ready' && r.kind !== 'delay_15')) return;
    if (r.sender_role && r.sender_role !== 'partner') return;
    const entry = bookingsByDbId.get(String(r.booking_id)); if (!entry) return;
    const b = entry.snapshot || {}; if (safeStatus(b.status) !== 'confirmed') return;
    const when = b.date && b.time ? `${notifDayLabel(b.date)} · ${fmtTime(b.time)}` : '';
    const delay = statusDelayMins(r); const expected = expectedStartLabel(b, r);
    events.push({ id:`booking-status:${r.booking_id}:${r.kind}:${r.created_at||''}`,
      icon:r.kind==='chair_ready'?'✓':'◷', tone:r.kind==='chair_ready'?'green':'gold',
      title:r.kind==='chair_ready'?'Chair ready':'Studio running late',
      studio:b.studioName||'Studio', meta:[when,b.serviceNames||''].filter(Boolean).join(' · '),
      note:r.kind==='chair_ready'?'Your chair is ready.':`About ${delay} mins late${expected?' · expected '+expected:''}.`,
      sort:r.created_at?new Date(r.created_at).getTime():0 });
  });
  (myWaitlist || []).filter(w => w.status === 'notified').forEach(w => {
    events.push({ id:`waitlist:${w.id}`, icon:'↗', tone:'gold', title:'Slot open — book now',
      studio:w.studio_name||'Studio',
      meta:`${notifDayLabel(w.booking_date)} · ${fmtTime(String(w.slot_time).slice(0,5))}`,
      note:'Not confirmed until you book.', sort:Date.now() });
  });
  (myFeedback || []).forEach(f => {
    if (f.admin_reply) events.push({ id:`feedback-reply:${f.id}:${f.replied_at||''}`, icon:'✉', tone:'gold',
      title:'Mudizo team replied', studio:'', meta:'', note:f.admin_reply,
      sort:new Date(f.replied_at||f.created_at||0).getTime()||0 });
    else if (f.status === 'resolved') events.push({ id:`feedback-resolved:${f.id}`, icon:'✓', tone:'green',
      title:'Feedback resolved', studio:'', meta:'', note:feedbackCategoryLabel(f.category),
      sort:new Date(f.created_at||0).getTime()||0 });
  });
  const seen = new Set();
  return events.filter(ev=>!seen.has(ev.id)&&seen.add(ev.id))
    .sort((a,b)=>(Number(b.sort)||0)-(Number(a.sort)||0)).slice(0,30);
}
function unreadNotificationCount() {
  const read = notifReadIds();
  return notificationEvents().filter(ev => !read.has(ev.id)).length;
}
function renderNotificationSection() {
  const wrap = $('notificationSection'); if (!wrap) return;
  if (!currentUser) {
    wrap.innerHTML = `<div class="account-card">
    <div><strong>Login to see your updates</strong>
    <p class="fine">Booking confirmations, studio messages and feedback replies appear here.</p></div>
    <button class="btn btn-google" id="updatesGoogleLogin" type="button"><span class="google-g" aria-hidden="true">G</span> Continue with Google</button>
    </div>`;
    const loginBtn = $('updatesGoogleLogin');
    if (loginBtn) loginBtn.addEventListener('click', loginWithGoogle);
    return;
  }
  const events = notificationEvents(); const read = notifReadIds();
  const unread = events.filter(ev=>!read.has(ev.id)).length;
  wrap.innerHTML = `<div class="account-card notification-card">
    <div class="feedback-head"><div><strong>Updates</strong></div>
      ${unread?'<button class="btn btn-ghost btn-sm" id="notifMarkRead" type="button">Mark all read</button>':''}
    </div>
    ${events.length ? events.map(ev=>`
      <article class="notification-item${read.has(ev.id)?'':' is-unread'}">
        <span class="notif-icon tone-${esc(ev.tone||'gold')}" aria-hidden="true">${esc(ev.icon||'✓')}</span>
        <div class="notif-body">
          <div class="notif-title"><strong>${esc(ev.title)}</strong>${read.has(ev.id)?'':'<span class="notif-dot" aria-label="Unread"></span>'}</div>
          ${ev.studio?`<p class="notif-studio">${esc(ev.studio)}</p>`:''}
          ${ev.meta?`<p class="notif-meta">${esc(ev.meta)}</p>`:''}
          ${ev.note?`<p class="notif-note">${esc(ev.note)}</p>`:''}
        </div>
      </article>`).join('')
      : '<p class="fine">No updates yet.</p>'}
  </div>`;
  const btn = $('notifMarkRead');
  if (btn) btn.addEventListener('click', () => {
    try { localStorage.setItem(NOTIF_READ_KEY, JSON.stringify(events.map(ev=>ev.id).slice(0,100))); } catch(e){}
    renderNotificationSection(); refreshBadges();
    if (typeof renderProfilePage==='function') renderProfilePage();
  });
}
async function openUpdates() {
  if (currentUser) {
    await Promise.all([
      loadAccountBookings(true).catch(() => {}),
      loadBookingStatusFeed(true).catch(() => {})
    ]);
  }
  showView('updates');
  renderNotificationSection();
  refreshBadges();
}

/* ---------- Reschedule booking ----------
  Same services/barber choice, new date/time. Server rules in
  reschedule_booking() (audit-improvements.sql): own confirmed
  future booking, max 3 changes, overlap/weekly-off/holiday
  checks, old slot promotes the waiting list. */
function startReschedule(code) {
  const entry = mergedBookings().find(e => e.code === code);
  const b = (entry && entry.snapshot) || {};
  if (!entry || !entry.dbId) {
    toast('Reschedule is available for account bookings. Please login with Google.');
    return;
  }
  if ((b.rescheduleCount || 0) >= 3) {
    toast('This booking has already been rescheduled 3 times.');
    return;
  }
  const s = findStudio(b.studioId) ||
    STUDIOS.find(x => x.dbId && x.dbId === b.studioDbId);
  if (!s) { toast('This studio is not available right now.'); return; }
  let ids = [];
  if (Array.isArray(b.serviceDbIds) && b.serviceDbIds.length) {
    ids = b.serviceDbIds
      .map(dbId => (s.services.find(x => x.dbId === dbId) || {}).id)
      .filter(Boolean);
  }
  if (!ids.length && b.serviceNames) {
    const names = String(b.serviceNames).split(' + ').map(x => x.trim().toLowerCase());
    ids = s.services.filter(x => names.includes(x.name.toLowerCase())).map(x => x.id);
  }
  if (!ids.length && s.services.length) ids = [s.services[0].id];
  booking.studioId = s.id;
  setSelectedServices(ids);
  const barber = s.barbers.find(x => x.name === b.barberName);
  booking.barberId = barber ? barber.id : 'any';
  booking.waitlistId = null;
  booking.note = '';
  booking.bookedForMode = b.bookedForName ? 'other' : 'myself';
  booking.bookedForName = b.bookedForName || '';
  booking.reschedule = {
    id: entry.dbId, code: entry.code,
    oldDate: b.date, oldTime: b.time
  };
  soldNotice = null;
  booking.date = (b.date && nextDays(7).includes(b.date) &&
    !isClosedDay(s, b.date)) ? b.date : nextDays(7)[0];
  booking.time = null;
  editingCustomer = false;
  lastBooking = null;
  sheetStep = 3;
  openSheet();
  toast('Pick a new date and time. Same services, same booking ID.');
}
async function confirmReschedule() {
  if (__confirmInFlight) return;
  if (!navigator.onLine) { toast('You are offline — reconnect to reschedule.'); return; }
  __confirmInFlight = true;
  try { return await confirmRescheduleInner(); }
  finally { __confirmInFlight = false; }
}
async function confirmRescheduleInner() {
  const s = findStudio(booking.studioId);
  const r = booking.reschedule;
  if (!s || !r) return;
  if (!booking.time || isPastSlot(booking.date, booking.time)) {
    toast('Please pick a future time slot.');
    return;
  }
  if (!sb || demoMode || !currentUser) {
    toast('Please login with Google to reschedule.');
    return;
  }
  const next = $('sheetNext');
  next.disabled = true;
  next.textContent = 'Rescheduling…';
  const barber = booking.barberId === 'any' ? null
    : s.barbers.find(x => x.id === booking.barberId);
  const { data, error } = await sb.rpc('reschedule_booking', {
    p_booking_id: r.id,
    p_date: booking.date,
    p_slot: booking.time,
    p_barber_id: barber ? barber.dbId : null
  });
  if (error) {
    const msg = String(error.message || '');
    next.disabled = false;
    next.textContent = 'Confirm new time ✓';
    if (/function|schema cache|does not exist/i.test(msg)) {
      toast('Reschedule is not live yet — please try again shortly.');
    } else if (msg.includes('slot_full')) {
      const takenTime = booking.time;
      await fetchBookedSlots(s, booking.date, true);
      handleSlotJustBooked(s, takenTime);
    } else if (msg.includes('reschedule_limit')) {
      toast('This booking has already been rescheduled 3 times.');
      closeSheet();
    } else if (msg.includes('studio_holiday') || msg.includes('studio_closed_day')) {
      toast(closedDayMessage(s, booking.date));
      booking.time = null;
      renderSheet('next');
    } else if (msg.includes('slot_in_past')) {
      toast('That time has passed. Pick another slot.');
      booking.time = null;
      renderSheet('next');
    } else if (msg.includes('slot_outside_hours')) {
      toast('Please choose a slot that finishes before closing time.');
      booking.time = null;
      renderSheet('next');
    } else if (msg.includes('booking_not_reschedulable') ||
               msg.includes('booking_not_found')) {
      toast('This booking can no longer be rescheduled.');
      closeSheet(() => renderMyBookings());
    } else {
      toast('Reschedule failed — please try again.');
    }
    return;
  }
  const row = Array.isArray(data) ? data[0] : data;
  const newDate = row ? row.booking_date : booking.date;
  const newTime = row ? String(row.slot_time).slice(0, 5) : booking.time;
  /* Update local copies so My Bookings is correct immediately. */
  const mine = getMyBookings().map(e => {
    if (e.code === r.code && e.snapshot) {
      e.snapshot.date = newDate;
      e.snapshot.time = newTime;
      e.snapshot.rescheduleCount = (e.snapshot.rescheduleCount || 0) + 1;
    }
    return e;
  });
  saveMyBookings(mine);
  accountBookingsLoadedFor = null;
  delete bookedCache[bookedKey(s, r.oldDate)];
  delete bookedCache[bookedKey(s, newDate)];
  fetchTodayAvailability(true);
  booking.reschedule = null;
  toast(`Rescheduled to ${fmtDate(newDate)} at ${fmtTime(newTime)}. Same booking ID ${r.code}.`);
  closeSheet(() => { showView('bookings'); });
}

const mudizoUrl = () => window.location.origin + window.location.pathname;
function shareWhatsApp(text) {
  window.open('https://wa.me/?text=' + encodeURIComponent(text),
  '_blank', 'noopener');
}
function shareMudizoWhatsApp() {
  shareWhatsApp('No more waiting for a haircut! Book your chair on Mudizo — choose a grooming studio near you and pick your time slot: ' + mudizoUrl());
}
function shareStudioWhatsApp(s) {
  shareWhatsApp(`${s.name} (${s.area}) is on Mudizo — book your chair, no waiting: ${mudizoUrl()}?studio=${encodeURIComponent(s.id)}`);
}
/* Free WhatsApp confirmation: opens WhatsApp with the booking
  details prefilled; customer taps send. No emoji, plain text. */
function bookingWhatsAppText(b, code) {
  b = b || {};
  const s = (b.studioId && findStudio(b.studioId)) ||
  STUDIOS.find(x => x.dbId && b.studioDbId && x.dbId === b.studioDbId) || null;
  const lines = ['Mudizo booking confirmed', ''];
  const studio = [b.studioName || (s && s.name), b.area || (s && s.area)].filter(Boolean).join(', ');
  if (studio) lines.push('Studio: ' + studio);
  if (b.date) lines.push('Date: ' + fmtDate(b.date));
  if (b.time) lines.push('Time: ' + timeRangeLabel(b.time, b.totalDuration || b.duration) +
  (b.totalDuration? ' (' + b.totalDuration + ' mins)' : ''));
  const services = b.serviceNames || b.serviceName;
  if (services) lines.push('Services: ' + services);
  if (b.barberName) lines.push('Barber: ' + b.barberName);
  if (b.bookedForName) lines.push('Booking for: ' + b.bookedForName);
  if (b.price!= null) lines.push('Total: ' + inr(b.price) + ' (Pay at shop)');
  const id = code || b.id;
  if (id) lines.push('Booking ID: ' + id);
  if (s && addressLine(s)) lines.push('Address: ' + addressLine(s));
  if (s) lines.push('Directions: ' + directionsUrl(s));
  lines.push('', 'Book your chair, no waiting: https://mudizo.vercel.app');
  return lines.join('\n');
}
/* Add to Calendar (.ics download, Asia/Kolkata). */
function downloadBookingIcs(b, code) {
  b = b || {};
  if (!b.date || !b.time) { toast('Booking time not available.'); return; }
  const s = (b.studioId && findStudio(b.studioId)) ||
  STUDIOS.find(x => x.dbId && b.studioDbId && x.dbId === b.studioDbId) || null;
  const dur = Number(b.totalDuration || b.duration) || 30;
  const [y, mo, d] = String(b.date).slice(0, 10).split('-').map(Number);
  const [hh, mm] = String(b.time).slice(0, 5).split(':').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (dt) => dt.getUTCFullYear() + pad(dt.getUTCMonth() + 1) +
    pad(dt.getUTCDate()) + 'T' + pad(dt.getUTCHours()) + pad(dt.getUTCMinutes()) + '00';
  const start = new Date(Date.UTC(y, mo - 1, d, hh, mm));
  const end = new Date(start.getTime() + dur * 60000);
  const escIcs = (t) => String(t || '').replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const studioName = b.studioName || (s && s.name) || 'Studio';
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mudizo//Booking//EN',
    'BEGIN:VTIMEZONE', 'TZID:Asia/Kolkata',
    'BEGIN:STANDARD', 'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0530', 'TZOFFSETTO:+0530', 'TZNAME:IST',
    'END:STANDARD', 'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'UID:' + escIcs(code || b.id || ('mudizo-' + b.date + b.time)) + '@mudizo',
    'DTSTAMP:' + stamp(new Date()) + 'Z',
    'DTSTART;TZID=Asia/Kolkata:' + stamp(start),
    'DTEND;TZID=Asia/Kolkata:' + stamp(end),
    'SUMMARY:' + escIcs('Mudizo — ' + studioName),
    'LOCATION:' + escIcs(s ? addressLine(s) : [studioName, b.area].filter(Boolean).join(', ')),
    'DESCRIPTION:' + escIcs([
      (b.serviceNames || b.serviceName) ? 'Services: ' + (b.serviceNames || b.serviceName) : '',
      b.barberName ? 'Barber: ' + b.barberName : '',
      b.price != null ? 'Pay at shop: ' + inr(b.price) : '',
      (code || b.id) ? 'Booking ID: ' + (code || b.id) : '',
      'Please reach 5 minutes early.'
    ].filter(Boolean).join('\n')),
    'BEGIN:VALARM', 'TRIGGER:-PT60M', 'ACTION:DISPLAY',
    'DESCRIPTION:' + escIcs('Mudizo booking in 1 hour — ' + studioName),
    'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'
  ];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'mudizo-booking-' + String(code || b.id || b.date).replace(/[^A-Za-z0-9-]/g, '') + '.ics';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('Calendar file downloaded — open it to add the booking.');
}
function downloadRemindIcs(b, code) {
  b = b || {};
  const base = b.date ? new Date(String(b.date).slice(0,10) + 'T10:00:00') : new Date();
  const when = new Date(Math.max(base.getTime() + 28*86400000, Date.now() + 28*86400000));
  const pad = (n) => String(n).padStart(2,'0');
  const stamp = (dt) => dt.getFullYear()+pad(dt.getMonth()+1)+pad(dt.getDate())+'T100000';
  const escIcs = (t) => String(t||'').replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,');
  const studioName = b.studioName || 'your studio';
  const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Mudizo//Reminder//EN',
  'BEGIN:VTIMEZONE','TZID:Asia/Kolkata','BEGIN:STANDARD','DTSTART:19700101T000000','TZOFFSETFROM:+0530','TZOFFSETTO:+0530','TZNAME:IST','END:STANDARD','END:VTIMEZONE',
  'BEGIN:VEVENT','UID:remind-'+escIcs(code||Date.now())+'@mudizo',
  'DTSTART;TZID=Asia/Kolkata:'+stamp(when),'DTEND;TZID=Asia/Kolkata:'+stamp(when).replace('T100000','T103000'),
  'SUMMARY:'+escIcs('Time for a fresh cut? Book '+studioName+' on Mudizo'),
  'DESCRIPTION:'+escIcs('Your last visit was 4 weeks ago. Book your usual: https://mudizo.vercel.app'),
  'BEGIN:VALARM','TRIGGER:-PT0M','ACTION:DISPLAY','DESCRIPTION:'+escIcs('Book your next cut on Mudizo'),'END:VALARM',
  'END:VEVENT','END:VCALENDAR'];
  const blob = new Blob([lines.join('\r\n')], {type:'text/calendar;charset=utf-8'});
  const url = URL.createObjectURL(blob); const a=document.createElement('a');
  a.href=url; a.download='mudizo-remind-4-weeks.ics'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),4000);
  toast('Reminder file downloaded — open it to add to your calendar.');
}
function shareBookingWhatsApp(b, code) {
  shareWhatsApp(bookingWhatsAppText(b, code));
}
function openStudioFromLink() {
  try {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('studio');
  if (id && findStudio(id)) {
    /* In-shop walk-in QR: ?studio=<slug>&walkin=1 */
    if (params.get('walkin') === '1') walkinStudioId = id;
    /* Root history entry stays clean home; studio layer pushes
       the ?studio= URL, so Back returns home without a loop. */
    const url = new URL(window.location.href);
    url.searchParams.delete('studio');
    url.searchParams.delete('walkin');
    navReplaceUrl(url.pathname + url.search + url.hash);
    openStudio(id);
  }
  } catch (e) { /* ignore */ }
}
function bookAgain(code) {
  const entry = mergedBookings().find(e => e.code === code);
  const b = (entry && entry.snapshot) || {};
  const s = findStudio(b.studioId) ||
  STUDIOS.find(x => x.dbId && x.dbId === b.studioDbId);
  if (!s) { toast('This studio is not available right now.'); return; }
  /* Clean fallback: if anything from the last visit is gone
     (a removed service, or the barber left / is offline for
     online booking), open the studio page fresh instead of a
     half-filled booking sheet with silent substitutions. */
  const fallbackToStudio = (msg) => {
    booking.studioId = null;
    booking.serviceIds = [];
    booking.serviceId = null;
    booking.barberId = 'any';
    booking.date = null;
    booking.time = null;
    booking.reschedule = null;
    openStudio(s.id);
    toast(msg);
  };
  if (!s.services.length) {
    fallbackToStudio('Services are being updated at this studio — please check back soon.');
    return;
  }
  let ids = [];
  let expected = 0;
  if (Array.isArray(b.serviceDbIds) && b.serviceDbIds.length) {
    expected = b.serviceDbIds.length;
    ids = b.serviceDbIds
      .map(dbId => (s.services.find(x => x.dbId === dbId) || {}).id)
      .filter(Boolean);
  } else if (Array.isArray(b.serviceIds) && b.serviceIds.length) {
    expected = b.serviceIds.length;
    ids = b.serviceIds.filter(id => s.services.some(x => x.id === id));
  } else if (b.serviceId) {
    expected = 1;
    ids = s.services.some(x => x.id === b.serviceId) ? [b.serviceId] : [];
  } else if (b.serviceNames) {
    const names = String(b.serviceNames).split(' + ')
      .map(x => x.trim().toLowerCase()).filter(Boolean);
    expected = names.length;
    ids = names
      .map(n => (s.services.find(x => x.name.toLowerCase() === n) || {}).id)
      .filter(Boolean);
  }
  ids = [...new Set(ids)];
  /* The old combination must still be selectable as-is: no
     removed service, and no overlap/kids-adult conflict that
     setSelectedServices would silently strip. */
  const pickedSvcs = ids.map(id => s.services.find(x => x.id === id)).filter(Boolean);
  const cleanSvcs = [];
  pickedSvcs.forEach(svc => {
    if (!overlapWithSelection(svc, cleanSvcs) &&
        !incompatibleWithSelection(svc, cleanSvcs)) cleanSvcs.push(svc);
  });
  if (!expected || ids.length !== expected ||
      cleanSvcs.length !== pickedSvcs.length ||
      ids.length > MAX_SERVICES) {
    fallbackToStudio('Some services from your last visit are no longer available — pick from the current services.');
    return;
  }
  const wantsBarber = b.barberName && b.barberName !== 'Any barber';
  const barber = wantsBarber
    ? s.barbers.find(x => x.name === b.barberName) : null;
  if (wantsBarber && (!barber || barber.onlineEnabled === false)) {
    fallbackToStudio('Your last barber is not available for online booking — pick a barber or Any barber.');
    return;
  }
  startBooking(s.id, ids[0], {
    serviceIds: ids, step: 3,
    barberId: barber ? barber.id : 'any'
  });
  toast('Same services selected — pick your slot.');
}
/* Reminders: opt-in browser notifications + in-app banner.
  No push server on the free plan, so notifications fire
  while the app/PWA is open (checked every minute); the
  banner always shows for bookings within 2 hours. */
const REMINDER_KEY = 'hg-reminders';
const reminderPrefs = () => {
  const p = readLS(REMINDER_KEY, null);
  return (p && typeof p === 'object')
 ? { enabled:!!p.enabled, sent: p.sent || {} }
  : { enabled: false, sent: {} };
};
const saveReminderPrefs = (p) => writeLS(REMINDER_KEY, p);
const remindersEnabled = () => reminderPrefs().enabled;
function reminderStatusText() {
  if (!('Notification' in window))
  return 'Notifications are not supported on this browser — in-app Updates will still show.';
  if (Notification.permission === 'denied')
  return 'Notifications are blocked in browser settings — allow them for Mudizo to get reminders. In-app Updates still show.';
  return remindersEnabled()
 ? 'Reminders are ON for your upcoming bookings.'
  : 'Turn on to get a reminder before your haircut.';
}
async function toggleReminders() {
  const prefs = reminderPrefs();
  if (prefs.enabled) {
  prefs.enabled = false;
  saveReminderPrefs(prefs);
  toast('Reminders turned off');
  if (currentView === 'profile') renderProfilePage();
  return;
  }
  if ('Notification' in window && Notification.permission === 'default') {
  try { await Notification.requestPermission(); } catch (e) { /* ignore */ }
  }
  prefs.enabled = true;
  saveReminderPrefs(prefs);
  toast('Reminders on — we will remind you before your slot.');
  if (currentView === 'profile') renderProfilePage();
  checkReminders();
}
function upcomingSoonBookings(withinMins = 120) {
  const today = istToday();
  const nowMins = istNowSeconds() / 60;
  return mergedBookings().map(e => e.snapshot || {}).filter(b => {
  if (safeStatus(b.status)!== 'confirmed' ||!b.date ||!b.time) return false;
  const days = (Date.parse(b.date + 'T00:00:00Z') -
  Date.parse(today + 'T00:00:00Z')) / 86400000;
  const mins = days * 1440 + toMins(b.time) - nowMins;
  return mins > 0 && mins <= withinMins;
  }).map(b => {
  const days = (Date.parse(b.date + 'T00:00:00Z') -
  Date.parse(today + 'T00:00:00Z')) / 86400000;
  return {...b, minsLeft: Math.round(days * 1440 + toMins(b.time) - nowMins) };
  }).sort((a, b) => a.minsLeft - b.minsLeft);
}
function renderReminderBanners() {
  /* Removed: the bottom booking bar and Updates already show
     the upcoming booking — no duplicate banner. */
  ['reminderBanner', 'reminderBannerBookings'].forEach(id => {
    const el = $(id); if (el) el.innerHTML = '';
  });
}
function checkReminders() {
  renderReminderBanners();
  const prefs = reminderPrefs();
  if (!prefs.enabled ||!('Notification' in window) ||
  Notification.permission!== 'granted') return;
  let changed = false;
  upcomingSoonBookings(70).forEach(b => {
  [60, 15].forEach(mark => {
  const key = `${b.id}-${mark}`;
  if (b.minsLeft <= mark + 5 && b.minsLeft > mark - 10 &&
 !prefs.sent[key]) {
  prefs.sent[key] = Date.now();
  changed = true;
  const title = 'Mudizo reminder';
  const body = `${b.studioName || 'Your studio'} at ${fmtTime(b.time)} — about ${b.minsLeft} mins to your chair. Pay at shop ${inr(b.price || 0)}.`;
  try {
  if (navigator.serviceWorker && navigator.serviceWorker.ready) {
  navigator.serviceWorker.ready.then(reg =>
  reg.showNotification(title, { body, icon: 'icons/icon-192.png' }))
 .catch(() => new Notification(title, { body }));
  } else {
  new Notification(title, { body });
  }
  } catch (e) { /* banner still shows */ }
  }
  });
  });
  if (changed) saveReminderPrefs(prefs);
}
let reminderTimer = null;
function startReminderChecks() {
  if (reminderTimer) return;
  checkReminders();
  reminderTimer = setInterval(checkReminders, 60000);
}
function bindHomeActions() {
  initLocation();
  ['shareMudizoBtn', 'shareMudizoBtnFooter'].forEach(id => {
  const btn = $(id);
  if (btn) btn.addEventListener('click', shareMudizoWhatsApp);
  });
}


/* ---------- Wiring ---------- */
function bindNav(root = document) {
  root.querySelectorAll('[data-nav]').forEach(el => {
  if (el.dataset.bound) return;
  el.dataset.bound = '1';
  el.addEventListener('click', (ev) => {
  ev.preventDefault();
  if (el.dataset.nav === 'updates') openUpdates();
  else showView(el.dataset.nav);
  });
  });
}
function bindBottomNav() {
  document.querySelectorAll('[data-bottom-nav]').forEach(el => {
    el.addEventListener('click', () => {
      const target = el.dataset.bottomNav;
      if (target === currentView) {
        window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
        return;
      }
      if (target === 'updates') openUpdates();
      else showView(target);
    });
  });
  syncNavActive(currentView);
  bindKeyboardNavHide();
}
/* Hide the bottom nav while typing (search, note, feedback, assistant):
   focus on a text field, or the visual viewport shrinking for the
   on-screen keyboard, adds body.keyboard-open; blur restores it. */
let keyboardNavBound = false;
function bindKeyboardNavHide() {
  if (keyboardNavBound) return;
  keyboardNavBound = true;
  const isField = (el) => !!el && (
    el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' ||
    el.isContentEditable ||
    (el.tagName === 'INPUT' &&
      !/^(button|submit|checkbox|radio|file|range|color|hidden)$/i.test(el.type || 'text')));
  let viewportKeyboard = false;
  const sync = () => document.body.classList.toggle('keyboard-open',
    viewportKeyboard || isField(document.activeElement));
  document.addEventListener('focusin', sync);
  document.addEventListener('focusout', () => setTimeout(sync, 0));
  if (window.visualViewport) {
    const base = () => Math.max(window.innerHeight,
      document.documentElement.clientHeight || 0);
    let full = base();
    window.visualViewport.addEventListener('resize', () => {
      full = Math.max(full, base());
      viewportKeyboard = isField(document.activeElement) &&
        (full - window.visualViewport.height) > 120;
      sync();
    });
  }
}

/* Restore a booking interrupted by the Google redirect. */
function restorePendingBooking() {
  let pending = null;
  try {
  const raw = localStorage.getItem(SS_PENDING)
    || sessionStorage.getItem(SS_PENDING);
  if (raw) pending = JSON.parse(raw);
  } catch (e) { return; }
  if (!pending || !currentUser || demoMode || window.__hgPendingRestored) return;
  if (!pending.ts || Date.now() - pending.ts > 30 * 60 * 1000) {
    try { localStorage.removeItem(SS_PENDING); } catch (e) {}
    return;
  }
  const s = findStudio(pending.studioId);
  const pendingIds = (Array.isArray(pending.serviceIds) && pending.serviceIds.length
 ? pending.serviceIds : [pending.serviceId])
 .filter(id => s && s.services.some(x => x.id === id));
  if (!s ||!pendingIds.length) return;
  if (!nextDays(7).includes(pending.date) || isClosedDay(s, pending.date)) return;
  booking.studioId = pending.studioId;
  booking.barberId = (pending.barberId === 'any' ||
  s.barbers.some(b => b.id === pending.barberId))? pending.barberId : 'any';
  booking.date = pending.date;
  booking.time = null;
  setSelectedServices(pendingIds);
  booking.time = (pending.time &&!isPastSlot(pending.date, pending.time) &&
  futureSlotTimes(s, pending.date, totalDuration()).includes(pending.time))
 ? pending.time : null;
  booking.commitment = !!pending.commitment;
  booking.bookedForMode = ['myself','child','other'].includes(pending.bookedForMode)
    ? pending.bookedForMode : 'myself';
  booking.bookedForName = String(pending.bookedForName || '').slice(0, 60);
  booking.note = String(pending.note || '').slice(0, 200);
  editingCustomer = false;
  lastBooking = null;
  window.__hgPendingRestored = true;
  try { localStorage.removeItem(SS_PENDING);
    sessionStorage.removeItem(SS_PENDING); } catch (e) {}
  sheetStep = booking.time? 4 : 3;
  openSheet();
  toast('Welcome back — your slot selection is ready.');
}

async function initAuth() {
  renderAuthChrome();
  if (!sb) { authReady = true; renderAuthChrome(); return; }
  try {
  const { data } = await sb.auth.getSession();
  currentUser = data && data.session? data.session.user : null;
  } catch (e) { currentUser = null; }
  if (currentUser) { await loadProfile(); loadFavourites(); loadAccountBookings().then(renderReminderBanners); }
  authReady = true;
  if (!currentUser) showWebviewBanner(false);
  renderAuthChrome();
  refreshBadges();
  if (sheetOpen) renderSheet('next');
  if ($('view-bookings').classList.contains('is-active')) renderMyBookings();
  sb.auth.onAuthStateChange(async (event, session) => {
  const nextUser = session? session.user : null;
  const changed = (nextUser && nextUser.id)!== (currentUser && currentUser.id);
  if (event === 'SIGNED_OUT' && changed && !window.__hgLoggingOut) {
  toast('Your session has expired. Please login again to continue.');
  }
  window.__hgLoggingOut = false;
  currentUser = nextUser;
  if (changed) {
  accountBookings = [];
  accountBookingsLoadedFor = null;
  if (currentUser) { await loadProfile(); loadFavourites(); loadAccountBookings().then(renderReminderBanners); }
  else { try { localStorage.removeItem('hg-booking-pass-cache'); } catch (e) {} currentProfile = null; favouriteIds = new Set(); favouritesLoadedFor = null; myReviews = {}; myReviewsLoadedFor = null; myFeedback = []; myFeedbackLoadedFor = null; myWaitlist = []; myWaitlistLoadedFor = null; bookingStatusFeed = []; bookingStatusFeedLoadedFor = null; accountBookings = []; renderStudios(true); }
  }
  authReady = true;
  renderAuthChrome();
  refreshBadges();
  if (sheetOpen) renderSheet('next');
  if ($('view-bookings').classList.contains('is-active')) renderMyBookings();
  if (currentUser && changed) restorePendingBooking();
  });
}

/* ---------- Real-time slot clock (IST) ----------
  Every 15s: a slot whose time just passed disappears from the
  picker/strip/cards, a selected slot that expired is cleared,
  and at IST midnight "today" rolls over. Refresh only happens
  at slot boundaries (:00/:30) so nothing flickers in between. */
let lastIstDate = istToday();
let lastSlotBoundary = '';
function realTimeTick() {
  const today = istToday();
  if (today!== lastIstDate) {
  lastIstDate = today;
  lastSlotBoundary = '';
  todayAvailLoaded = false;
  fetchTodayAvailability();
  refreshBadges();
  if (sheetOpen && booking.date && booking.date < today) {
  booking.date = today;
  booking.time = null;
  cancelAdvance();
  toast("New day — showing today's slots.");
  if (sheetStep >= 3 && sheetStep <= 4) renderSheet('next');
  } else if (sheetOpen && sheetStep === 3) {
  refreshSlotGrid(findStudio(booking.studioId));
  }
  return;
  }
  if (sheetOpen && booking.date && booking.time &&
  isPastSlot(booking.date, booking.time)) {
  booking.time = null;
  cancelAdvance();
  toast('That time has passed — please choose another slot.');
  if (sheetStep === 4) goStep(3, 'prev');
  else if (sheetStep === 3) refreshSlotGrid(findStudio(booking.studioId));
  }
  const p = istParts();
  const boundary = `${today}-${p.hour}-${p.minute < 30? 0 : 30}`;
  if (boundary!== lastSlotBoundary) {
  const first = lastSlotBoundary === '';
  lastSlotBoundary = boundary;
  if (!first) {
  refreshAvailabilityUi();
  refreshBadges();
  if (sheetOpen && sheetStep === 3 && booking.date === today)
  refreshSlotGrid(findStudio(booking.studioId));
  }
  }
}

let inited = false;
function init() {
  if (inited) return;
  inited = true;
  navInit();
  $('year').textContent = new Date().getFullYear();
  bindNav();
  bindBottomNav();
  if (window.location.hash === '#about') showView('about', { noPush: true });
  bindFeedbackButtons();
  bindAssistant();
  bindOnboarding();
  maybeShowOnboarding();
  bindHomeActions();
  startReminderChecks();
  watchHeaderShadow();
  if (sb) {
  showStudioSkeletons(); /* shimmer placeholders, replaced by live studios */
  } else {
  renderAreaChips();
  renderStudios(true); /* demo data first paint */
  }
  watchReveal(document);
  refreshBadges();
  /* Studios + auth in parallel; pending booking restores once
  both are ready (Google redirect lands back here). */
  Promise.all([loadStudios(), initAuth()]).then(restorePendingBooking);
  /* Watchdog: skeleton must never hang forever (slow network,
  backend down, or a script error) — fall back to sample
  studios with a Retry button; live data replaces them if it
  arrives late. */
  setTimeout(() => {
  const grid = $('studioGrid');
  if (grid && grid.querySelector('.skeleton-card')) {
  let sd = true; try { sd = localStorage.getItem('hg-show-demo') !== '0'; } catch (e) { /* ignore */ }
  if (sd) showDemoNote(); else { STUDIOS = []; demoMode = false; }
  renderAreaChips(); renderStudios(true);
  }
  }, 15000);


  /* Filtering updates the grid in place — the page never moves. */
  $('searchInput').addEventListener('input', (e) => { filters.query = e.target.value; syncSearchClear(); renderStudios(); renderSuggestions(); });
  $('searchInput').addEventListener('focus', () => { if ($('searchInput').value.trim()) renderSuggestions(); });
  $('searchInput').addEventListener('blur', () => setTimeout(hideSuggestions, 120));
  $('searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if ($('searchSuggest').hidden) renderSuggestions(); moveSuggestion(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveSuggestion(-1); }
    else if (e.key === 'Enter' && suggestActive >= 0) { e.preventDefault(); pickSuggestion(suggestItems[suggestActive]); }
    else if (e.key === 'Escape') { hideSuggestions(); }
  });
  $('searchClear').addEventListener('click', () => {
  filters.query = '';
  $('searchInput').value = '';
  syncSearchClear();
  hideSuggestions();
  renderStudios();
  $('searchInput').focus();
  });
  $('ratingFilter').addEventListener('change', (e) => { filters.rating = Number(e.target.value); renderStudios(); });
  $('priceFilter').addEventListener('change', (e) => { filters.price = Number(e.target.value); renderStudios(); });
  $('openFilter').addEventListener('change', (e) => { filters.openNow = e.target.checked; renderStudios(); });
  const atFilter = $('availableTodayFilter');
  if (atFilter) atFilter.addEventListener('change', (e) => {
    filters.availableToday = e.target.checked;
    if (filters.availableToday && !todayAvailLoaded) fetchTodayAvailability();
    renderStudios();
  });
  $('sortSelect').addEventListener('change', (e) => {
    filters.sort = e.target.value;
    renderStudios();
    if (filters.sort === 'distance' && !userLocation) useNearMe(null);
  });
  $('clearFilters').addEventListener('click', clearAllFilters);
  $('emptyClear').addEventListener('click', clearAllFilters);
  $('filtersToggle').addEventListener('click', () => {
  const panel = $('filtersPanel');
  if (!panel.hidden) {
    if (navHas('filters')) { navCloseType('filters'); return; }
    panel.hidden = true;
    $('filtersToggle').setAttribute('aria-expanded', 'false');
    return;
  }
  panel.hidden = false;
  $('filtersToggle').setAttribute('aria-expanded', 'true');
  if (!navRestoring && !navHas('filters')) {
    navPush('filters', () => {
      panel.hidden = true;
      $('filtersToggle').setAttribute('aria-expanded', 'false');
    });
  }
  });

  /* Booking sheet controls */
  $('sheetClose').addEventListener('click', closeSheet);
  $('sheetBack').addEventListener('click', () => { cancelAdvance(); if (sheetStep > 1) goStep(sheetStep - 1, 'prev'); });
  $('sheetNext').addEventListener('click', sheetNextAction);
  $('sheetBackdrop').addEventListener('click', (e) => { if (e.target === $('sheetBackdrop')) closeSheet(); });
  /* The customer should see the partner's Complete mark quickly:
  refresh on tab refocus + every 45s while the view is open
  (throttled inside). */
  document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  realTimeTick();
  pollAvailability();
  if (currentUser) {
    loadBookingStatusFeed(true);
    loadAccountBookings(true).then(() => {
      refreshBadges();
      if (typeof renderBookingMiniBar === 'function') renderBookingMiniBar();
    });
  }
  if ($('view-bookings').classList.contains('is-active'))
  refreshBookingsFresh();
  });
  window.addEventListener('focus', () => {
    if (currentUser && !document.hidden) loadBookingStatusFeed(true);
  });
  /* Coordination poll everywhere (not only My Bookings): partner
     Chair ready / delay must reach Updates + avatar dot + mini
     bar while the customer is on any screen. */
  setInterval(() => {
    if (!document.hidden && currentUser) loadBookingStatusFeed(true);
  }, 20000);
  setInterval(realTimeTick, 15000);
  setInterval(pollAvailability, 12000);
  window.addEventListener('focus', pollAvailability);
  setInterval(() => {
  if (!document.hidden && $('view-bookings').classList.contains('is-active'))
  refreshBookingsFresh();
  }, 45000);
  document.addEventListener('keydown', (e) => {
  if (!sheetOpen) return;
  if (e.key === 'Escape') closeSheet();
  if (e.key === 'Tab') {
  /* Keep keyboard focus inside the open sheet. */
  const focusable = [...$('sheetBackdrop').querySelectorAll('button:not(:disabled), input, select, a[href]')]
 .filter(el => el.offsetParent!== null && getComputedStyle(el).visibility!== 'hidden');
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  });

}

document.addEventListener('DOMContentLoaded', init);


/* ---------- Polish: header shrink + button ripple ---------- */
(function polishMotion() {
  try {
  const header = document.querySelector('.header');
  let ticking = false;
  const onScroll = () => {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => {
      if (header) header.classList.toggle('is-shrunk', window.scrollY > 24);
      ticking = false;
    });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
  if (reducedMotion()) return;
  document.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest && e.target.closest('.btn, .chip, .slot, .offer-card');
    if (!btn || btn.disabled) return;
    const r = btn.getBoundingClientRect();
    const ink = document.createElement('span');
    ink.className = 'ripple-ink';
    const d = Math.max(r.width, r.height) * 1.1;
    ink.style.width = ink.style.height = d + 'px';
    ink.style.left = (e.clientX - r.left - d / 2) + 'px';
    ink.style.top = (e.clientY - r.top - d / 2) + 'px';
    btn.classList.add('has-ripple');
    btn.appendChild(ink);
    setTimeout(() => ink.remove(), 550);
  }, { passive: true });
  } catch (e) { /* polish only */ }
})();

/* ---------- Offline banner (online/offline events) ----------
   Plain truth, no fake "saved" claims: browsing the cached shell
   still works, live actions need the connection back. */
(function initOfflineBanner() {
  const banner = document.getElementById('offlineBanner');
  if (!banner) return;
  let onlineTimer = null;
  const showOffline = () => {
    clearTimeout(onlineTimer);
    banner.classList.remove('is-online');
    banner.textContent = 'You are offline — bookings will refresh when you reconnect.';
    banner.hidden = false;
  };
  const showOnline = () => {
    banner.classList.add('is-online');
    banner.textContent = 'Back online.';
    banner.hidden = false;
    clearTimeout(onlineTimer);
    onlineTimer = setTimeout(() => { banner.hidden = true; }, 2600);
  };
  window.addEventListener('offline', showOffline);
  window.addEventListener('online', showOnline);
  if (!navigator.onLine) showOffline();
})();
/* Inline validation: typing in a field clears its own error. */
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el || !el.getAttribute || el.getAttribute('aria-invalid') !== 'true') return;
  el.removeAttribute('aria-invalid');
  const errId = el.getAttribute('aria-describedby');
  const err = errId && document.getElementById(errId);
  if (err && err.classList.contains('err')) err.textContent = '';
});


/* ---------- PWA: installable app + offline shell ---------- */
(function initPwa() {
  try {
  if ('serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
  window.addEventListener('load', () => {
  navigator.serviceWorker.register('sw.js').catch(() => { /* app still works online */ });
  });
  }
  const standalone = window.matchMedia('(display-mode: standalone)').matches
  || window.navigator.standalone === true;
  const banner = document.getElementById('installBanner');
  const iosHint = document.getElementById('iosInstallHint');
  if (standalone) return; /* already installed */
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent)
  &&!/crios|fxios/i.test(navigator.userAgent);
  if (isIos && iosHint) iosHint.hidden = false;
  if (!banner) return;
  let dismissed = false;
  try { dismissed = localStorage.getItem('hg-install-dismissed') === '1'; } catch (e) { /* private mode */ }
  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredPrompt = event;
  if (!dismissed) { banner.hidden = false; document.body.classList.add('has-install-banner'); }
  });
  window.addEventListener('appinstalled', () => { banner.hidden = true; document.body.classList.remove('has-install-banner'); deferredPrompt = null; });
  const installBtn = document.getElementById('installBtn');
  if (installBtn) installBtn.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  try { await deferredPrompt.userChoice; } catch (e) { /* ignore */ }
  deferredPrompt = null;
  banner.hidden = true;
  document.body.classList.remove('has-install-banner');
  });
  const dismissBtn = document.getElementById('installDismiss');
  if (dismissBtn) dismissBtn.addEventListener('click', () => {
  banner.hidden = true;
  document.body.classList.remove('has-install-banner');
  try { localStorage.setItem('hg-install-dismissed', '1'); } catch (e) { /* ignore */ }
  });
  } catch (e) { /* PWA is progressive enhancement only */ }
})();

/* Error fallback: never leave a silent broken screen. No error
   details are sent anywhere (privacy) — user just gets a clear
   refresh message. */
let errorFallbackShown = false;
window.addEventListener('error', () => {
  if (errorFallbackShown) return;
  errorFallbackShown = true;
  try { toast('Something went wrong — please refresh the page. Your bookings are safe.'); }
  catch (e) { /* toast not ready yet */ }
});

/* ---- Settings ----
   Meaning language, theme, text size and reminders only.
   Saved on this device (hg-settings). */
(function mudizoSettings() {
  const KEY = 'hg-settings';
  const defaults = { language: 'ta', theme: 'system', textSize: 'normal' };
  let prefs = { ...defaults };
  try { const saved = JSON.parse(localStorage.getItem(KEY) || 'null'); if (saved && typeof saved === 'object') prefs = { ...defaults, ...saved }; } catch (e) { /* defaults */ }
  delete prefs.sound; delete prefs.reduceMotion; /* retired options */
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch (e) { /* ignore */ } };
  if (!['ta', 'en', 'hi', 'te', 'ml', 'kn'].includes(prefs.language)) prefs.language = 'ta';
  try { if (!localStorage.getItem('hg-lang-ta-v1')) { prefs.language = 'ta'; localStorage.setItem('hg-lang-ta-v1', '1'); save(); } } catch (e) { prefs.language = 'ta'; }
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function apply() {
    const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && mq && mq.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    document.documentElement.setAttribute('data-text-size', prefs.textSize === 'large' ? 'large' : 'normal');
    document.documentElement.setAttribute('data-reduce-motion', '0');
  }
  apply();
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);
  window.__mudizoSettings = () => ({ ...prefs });
  /* Soft confirmation chime on booking success. */
  window.__mudizoPlaySound = function () {
    
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = window.__mudizoAudioCtx || (window.__mudizoAudioCtx = new AC());
      if (ctx.state === 'suspended') ctx.resume();
      [660, 880].forEach((freq, i) => {
        const osc = ctx.createOscillator(); const gain = ctx.createGain();
        osc.type = 'sine'; osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + i * 0.14 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.14 + 0.32);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.14); osc.stop(ctx.currentTime + i * 0.14 + 0.36);
      });
    } catch (e) { /* sound is optional */ }
  };
  const modal = document.getElementById('settingsModal');
  if (!modal) return;
  const $id = (id) => document.getElementById(id);
  function syncForm() {
    $id('setLanguage').value = prefs.language;
    $id('setTheme').value = prefs.theme;
    $id('setTextSize').value = prefs.textSize;
    try { $id('setReminders').checked = remindersEnabled(); } catch (e) { $id('setReminders').checked = false; }
    if (window.__mudizoSyncPushRow) window.__mudizoSyncPushRow();
  }
  function open() { syncForm(); modal.hidden = false; }
  function close() { modal.hidden = true; }
  window.__mudizoOpenSettings = open;
  $id('settingsClose').addEventListener('click', close);
  const pushBtn = $id('pushAlertsBtn');
  if (pushBtn) pushBtn.addEventListener('click', () => {
    if (window.__mudizoEnablePush) window.__mudizoEnablePush(pushBtn);
  });
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close(); });
  $id('setLanguage').addEventListener('change', (e) => { prefs.language = e.target.value; save(); });
  $id('setTheme').addEventListener('change', (e) => { prefs.theme = e.target.value; save(); apply(); });
  $id('setTextSize').addEventListener('change', (e) => { prefs.textSize = e.target.value; save(); apply(); });
  $id('setReminders').addEventListener('change', async (e) => {
    try {
      if (e.target.checked !== remindersEnabled()) await toggleReminders();
      e.target.checked = remindersEnabled();
    } catch (err) { e.target.checked = false; }
  });
})();

/* ---- Header scroll (Hari, exact): at the top logo left, kural
   centre, account right. Scroll down: account completely hides
   and the kural moves to the account's place (right side), centre
   left as a gap. Back to top: account relaunches with animation
   and the kural returns to centre. Transform-only (measured shift)
   so layout never jumps; same duration/easing both directions. ---- */
(function headerScroll() {
  const header = document.querySelector('.header');
  if (!header) return;
  const headerIn = header.querySelector('.header-in');
  const kural = document.getElementById('headerKural');
  let scrolled = false;
  let ticking = false;
  let shift = 0;
  function measureShift() {
    if (!headerIn || !kural || kural.hidden) return;
    const lines = kural.querySelectorAll('.header-kural-line');
    let textRight = 0;
    lines.forEach((line) => {
      if (!line.textContent) return;
      const range = document.createRange();
      range.selectNodeContents(line);
      /* Older webviews may lack Range rects: fall back to the
         line element's own rect instead of throwing. */
      const rect = typeof range.getBoundingClientRect === 'function'
        ? range.getBoundingClientRect() : line.getBoundingClientRect();
      if (rect.width) textRight = Math.max(textRight, rect.right);
    });
    if (!textRight) return;
    const inRect = headerIn.getBoundingClientRect();
    const padRight = parseFloat(getComputedStyle(headerIn).paddingRight) || 0;
    /* rects include the current transform; un-shift to get the
       top-state position, then aim the text's right edge at the
       header's right inner edge (where the account sits). */
    const unshiftedRight = textRight - (scrolled ? shift : 0);
    shift = Math.max(0, Math.round(inRect.right - padRight - unshiftedRight));
    header.style.setProperty('--kural-shift', shift + 'px');
  }
  window.__mudizoMeasureKuralShift = measureShift;
  function apply() {
    const y = window.scrollY || document.documentElement.scrollTop || 0;
    if (!scrolled && y > 48) { measureShift(); scrolled = true; header.classList.add('is-scrolled'); }
    else if (scrolled && y < 12) { scrolled = false; header.classList.remove('is-scrolled'); }
  }
  window.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; apply(); });
  }, { passive: true });
  window.addEventListener('resize', () => { if (scrolled) measureShift(); });
  apply();
})();

/* ---- Daily Thirukkural (header centre) ----
   Only the kural, small, two lines, in the header centre gap.
   Tap/click does nothing; LONG PRESS shows the meaning in the
   Settings language (Tamil default; kural always Tamil).
   Embedded verified dataset (kural-data.js, lazy-loaded) so the
   daily kural never depends on a third-party API. Rotation is
   deterministic by IST date: same kural all day for everyone,
   next kural at IST midnight. Mostly curated chapters Hari chose
   — education, friendship and motivation only
   (4 of every 5 days, categories rotating equally) — with every
   5th day mixed from all 1330. Trusted embedded sources only. */
(function dailyKural() {
  const box = document.getElementById('headerKural');
  if (!box) return;
  let current = null;
  function istDayNumber(now) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now || new Date());
    const get = (type) => Number(parts.find((x) => x.type === type).value);
    return Math.floor(Date.UTC(get('year'), get('month') - 1, get('day')) / 86400000);
  }
  /* Curated chapters (1-based): education Kalvi/Kelvi/Arivudaimai,
     friendship Natpu/Natparaydal/Pazhamai, motivation Ookkam/
     Madiyinmai/Aalvinai/Idumban Azhiyamai/Vinai Thooimai/
     Vinai Thitpam/Vinai Seyal Vagai. Strides are coprime to each pool
     size, so kurals do not repeat on nearby days. */
  const KURAL_POOLS = [
    { chapters: [40, 42, 43], stride: 7 },
    { chapters: [79, 80, 81], stride: 11 },
    { chapters: [60, 61, 62, 63, 66, 67, 68], stride: 17 }
  ].map((pool) => {
    const idxs = [];
    pool.chapters.forEach((ch) => { for (let i = 0; i < 10; i++) idxs.push((ch - 1) * 10 + i); });
    return { idxs, stride: pool.stride };
  });
  function kuralIndexForDay(day) {
    const rem = ((day % 5) + 5) % 5;
    const cycle = (day - rem) / 5;
    if (rem === 0) { /* mixed day: any other kural, never a curated repeat */
      let idx = ((cycle * 271 + 461) % 1330 + 1330) % 1330;
      while (KURAL_POOLS.some((pool) => pool.idxs.includes(idx))) idx = (idx + 1) % 1330;
      return idx;
    }
    const ordinal = cycle * 4 + (rem - 1);
    const pool = KURAL_POOLS[((ordinal % 3) + 3) % 3];
    const n = Math.floor(ordinal / 3);
    return pool.idxs[((n * pool.stride + 3) % pool.idxs.length + pool.idxs.length) % pool.idxs.length];
  }
  window.__mudizoKuralIndexForDay = kuralIndexForDay;
  window.__mudizoIstDayNumber = istDayNumber;
  /* Fit scaling: shrink font until both lines fit (ellipsis-safe). */
  function fit() {
    if (!current || box.hidden) return;
    box.style.fontSize = '';
    let size = parseFloat(getComputedStyle(box).fontSize) || 11;
    const lines = box.querySelectorAll('.header-kural-line');
    let guard = 0;
    while (guard++ < 30 && size > 7) {
      const over = Array.from(lines).some((l) => l.scrollWidth > l.clientWidth + 1);
      if (!over) break;
      size -= 0.5;
      box.style.fontSize = size + 'px';
    }
  }
  window.__mudizoFitKural = fit;
  window.addEventListener('resize', fit);
  window.addEventListener('load', fit);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit).catch(() => {});
  function render() {
    const data = window.MUDIZO_KURAL;
    if (!data || !data.kurals || data.kurals.length !== 1330) return;
    const idx = kuralIndexForDay(istDayNumber());
    const k = data.kurals[idx];
    const chapter = data.chapters[Math.floor(idx / 10)] || [];
    current = { number: idx + 1, line1: k[0], line2: k[1], meaningEn: k[2], meaningTa: k[3] || '', chapterTa: chapter[0] || '', chapterEn: chapter[1] || '' };
    document.getElementById('headerKuralLine1').textContent = k[0];
    document.getElementById('headerKuralLine2').textContent = k[1];
    box.hidden = false;
    fit();
    if (window.__mudizoMeasureKuralShift) window.__mudizoMeasureKuralShift();
  }
  function load() {
    if (window.MUDIZO_KURAL) { render(); return; }
    const s = document.createElement('script');
    s.src = 'kural-data.js';
    s.async = true;
    s.onload = render;
    document.head.appendChild(s);
  }
  if ('requestIdleCallback' in window) requestIdleCallback(load, { timeout: 2500 });
  else setTimeout(load, 600);
  setInterval(render, 60 * 60 * 1000); /* picks up IST midnight if app stays open */
  const modal = document.getElementById('kuralModal');
  /* Other-state meaning languages (CICT, CC BY 4.0) load on demand
     only — kural-hi.js / kural-te.js / kural-ml.js / kural-kn.js. */
  const meaningLoads = {};
  function loadMeaning(lang) {
    if (window.MUDIZO_KURAL_MEANING && window.MUDIZO_KURAL_MEANING[lang]) return Promise.resolve(window.MUDIZO_KURAL_MEANING[lang]);
    if (!meaningLoads[lang]) {
      meaningLoads[lang] = new Promise((resolve) => {
        const s = document.createElement('script');
        s.src = 'kural-' + lang + '.js';
        s.async = true;
        s.onload = () => resolve((window.MUDIZO_KURAL_MEANING || {})[lang] || null);
        s.onerror = () => resolve(null);
        document.head.appendChild(s);
      });
    }
    return meaningLoads[lang];
  }
  async function openMeaning() {
    if (!current || !modal) return;
    const lang = (window.__mudizoSettings ? window.__mudizoSettings().language : 'ta');
    const textEl = document.getElementById('kuralModalText');
    textEl.textContent = current.line1 + '\n' + current.line2;
    textEl.style.whiteSpace = 'pre-line';
    const meaningEl = document.getElementById('kuralModalMeaning');
    const sourceEl = document.getElementById('kuralModalSource');
    if (['hi', 'te', 'ml', 'kn'].includes(lang)) {
      const arr = await loadMeaning(lang);
      if (arr && arr[current.number - 1]) {
        meaningEl.textContent = arr[current.number - 1];
        meaningEl.setAttribute('lang', lang);
        sourceEl.textContent = 'Source: CICT, Govt. of India (CC BY 4.0)';
      } else { /* load failed — fall back to Tamil meaning */
        meaningEl.textContent = current.meaningTa || current.meaningEn;
        meaningEl.setAttribute('lang', 'ta');
        sourceEl.textContent = 'Source: Marabugal (CC-BY-SA 4.0)';
      }
    } else if (lang === 'en') {
      meaningEl.textContent = current.meaningEn;
      meaningEl.setAttribute('lang', 'en');
      sourceEl.textContent = 'Source: Drew–Lazarus (public domain)';
    } else {
      meaningEl.textContent = current.meaningTa || current.meaningEn;
      meaningEl.setAttribute('lang', 'ta');
      sourceEl.textContent = 'Source: Marabugal (CC-BY-SA 4.0)';
    }
    modal.hidden = false;
  }
  window.__mudizoOpenKuralMeaning = openMeaning;
  /* Long press only — a normal tap/click opens nothing. */
  let pressTimer = null; let startX = 0; let startY = 0;
  function cancelPress() {
    if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    box.classList.remove('is-pressing');
  }
  box.addEventListener('pointerdown', (e) => {
    startX = e.clientX; startY = e.clientY;
    box.classList.add('is-pressing');
    cancelPressKeepClass();
    pressTimer = setTimeout(() => { pressTimer = null; box.classList.remove('is-pressing'); openMeaning(); }, 550);
  });
  function cancelPressKeepClass() { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } }
  box.addEventListener('pointermove', (e) => {
    if (pressTimer && (Math.abs(e.clientX - startX) > 12 || Math.abs(e.clientY - startY) > 12)) cancelPress();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => box.addEventListener(ev, cancelPress));
  box.addEventListener('contextmenu', (e) => e.preventDefault());
  box.addEventListener('click', (e) => e.preventDefault());
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMeaning(); }
  });
  const close = () => { if (modal) modal.hidden = true; };
  const closeBtn = document.getElementById('kuralModalClose');
  if (closeBtn) closeBtn.addEventListener('click', close);
  if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
})();

/* ---------- Marketplace-style home (Mudizo-adapted) ----------
   Location selector, rotating search placeholder + voice,
   banner carousel, service category circles, quick filter
   chips. Real data only: categories come from loaded
   studios/services; offer
   and rating badges show only when the studio really has
   them. Rows scroll internally — page never scrolls sideways. */
(function marketplaceHome() {
  const AREA_KEY = 'hg-area';
  let savedAreaApplied = false;
  let bannerIdx = 0, bannerTimer = null;

  const areasWithCounts = () => {
    const map = new Map();
    getAllStudios().forEach(s => { if (s.area) map.set(s.area, (map.get(s.area) || 0) + 1); });
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  };

  window.__syncLocationLabel = function () {
    const label = $('locationLabel'), sub = $('locationSub');
    if (!label) return;
    label.textContent = filters.area === 'All' ? 'All areas' : filters.area;
    if (sub) sub.textContent = (filters.area === 'All' ? 'Coimbatore' : filters.area + ', Coimbatore') + ' · Tap to change area';
  };

  function applySavedArea() {
    if (savedAreaApplied) return;
    let saved = null;
    try { saved = localStorage.getItem(AREA_KEY); } catch (e) { /* private mode */ }
    if (!saved || saved === 'All') { savedAreaApplied = true; return; }
    if (areasWithCounts().some(([a]) => a === saved)) {
      savedAreaApplied = true;
      if (filters.area !== saved) { filters.area = saved; renderAreaChips(); renderStudios(true); }
    }
  }

  function setArea(area) {
    filters.area = area;
    savedAreaApplied = true;
    try { localStorage.setItem(AREA_KEY, area); } catch (e) { /* ignore */ }
    renderAreaChips();
    renderStudios(true);
  }

  function renderLocationList() {
    const list = $('locationList');
    if (!list) return;
    const q = (($('locationSearch') || {}).value || '').trim().toLowerCase();
    const total = getAllStudios().length;
    const row = (area, count) => `<button type="button" class="location-item ${filters.area === area ? 'is-active' : ''}" data-loc-area="${esc(area)}">
      <span>${area === 'All' ? 'All areas' : esc(area)}</span><small>${count} studio${count === 1 ? '' : 's'}</small></button>`;
    const areas = areasWithCounts().filter(([a]) => !q || a.toLowerCase().includes(q));
    list.innerHTML = (!q || 'all areas'.includes(q) ? row('All', total) : '') +
      areas.map(([a, n]) => row(a, n)).join('') +
      (areas.length ? '' : '<p class="location-empty">No area matches — try another name, or use my location.</p>');
    list.querySelectorAll('[data-loc-area]').forEach(btn =>
      btn.addEventListener('click', () => { setArea(btn.dataset.locArea); closeLocationSheet(); }));
  }
  function openLocationSheet() {
    const sheet = $('locationSheet'); if (!sheet) return;
    const search = $('locationSearch');
    if (search) search.value = '';
    renderLocationList();
    sheet.hidden = false;
    $('locationBtn').setAttribute('aria-expanded', 'true');
    if (search && window.innerWidth > 640) search.focus();
  }
  function closeLocationSheet() {
    const sheet = $('locationSheet'); if (!sheet) return;
    sheet.hidden = true;
    const btn = $('locationBtn'); if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  /* Banner carousel — brand banners only, no fake offers. */
  const BANNERS = [
    { kicker: 'MUDIZO', title: 'Your style, your way', sub: 'Book your chair in seconds. Pay at the shop.', cls: 'is-gold' },
    { kicker: 'NO WAITING', title: 'Book your chair, no waiting', sub: 'Live slots — SOLD means all barbers are busy.', cls: 'is-teal' },
    { kicker: 'QUALITY FIRST', title: 'Quality of service, always', sub: 'Verified studios, honest live slots, pay at the shop.', cls: 'is-dark' },
    { kicker: 'COMING SOON', title: 'Unisex grooming', sub: 'Opens when real unisex partners join.', cls: 'is-dark' }
  ];
  function renderBanners() {
    const wrap = $('bannerCarousel');
    if (!wrap || wrap.dataset.built) return;
    wrap.dataset.built = '1';
    wrap.innerHTML = `<div class="banner-viewport"><div class="banner-track" id="bannerTrack">${BANNERS.map(b => `
      <div class="banner-slide ${b.cls}">
        <img class="banner-logo" src="logo.png" alt="" width="54" height="54" loading="lazy" decoding="async">
        <div class="banner-text"><small>${b.kicker}</small><strong>${b.title}</strong><span>${b.sub}</span></div>
      </div>`).join('')}</div></div>
      <div class="banner-dots" id="bannerDots">${BANNERS.map((_, i) =>
        `<button type="button" data-banner-dot="${i}" aria-label="Banner ${i + 1} of ${BANNERS.length}" aria-current="${i === 0}" class="${i === 0 ? 'is-active' : ''}"></button>`).join('')}</div>`;
    const track = $('bannerTrack');
    const go = (i) => {
      bannerIdx = (i + BANNERS.length) % BANNERS.length;
      track.style.transform = `translateX(-${bannerIdx * 100}%)`;
      wrap.querySelectorAll('[data-banner-dot]').forEach((d, j) => { d.classList.toggle('is-active', j === bannerIdx); d.setAttribute('aria-current', String(j === bannerIdx)); });
    };
    wrap.querySelectorAll('[data-banner-dot]').forEach(d =>
      d.addEventListener('click', () => { go(Number(d.dataset.bannerDot)); restartBanner(); }));
    let startX = null;
    track.addEventListener('pointerdown', (e) => { startX = e.clientX; });
    track.addEventListener('pointerup', (e) => {
      if (startX === null) return;
      const dx = e.clientX - startX; startX = null;
      if (Math.abs(dx) > 40) { go(bannerIdx + (dx < 0 ? 1 : -1)); restartBanner(); }
    });
    function restartBanner() {
      clearInterval(bannerTimer);
      if (reducedMotion()) return;
      bannerTimer = setInterval(() => { if (!document.hidden) go(bannerIdx + 1); }, 4000);
    }
    restartBanner();
  }

  /* Service category circles from real services. */
  const CATS = [
    ['Haircut', 'haircut'], ['Beard', 'beard'], ['Shave', 'shave'],
    ['Facial', 'facial'], ['Hair colour', 'colour'], ['Massage', 'massage'],
    ['Styling', 'styling'], ['Kids', 'kids']
  ];
  function renderServiceCats() {
    const wrap = $('serviceCats');
    if (!wrap) return;
    const studios = getAllStudios();
    const usedPhotos = new Set();
    const cats = CATS.map(([label, term], ci) => {
      const offering = studios.filter(s => (s.services || []).some(x =>
        String(x.name || '').toLowerCase().includes(term) ||
        (term === 'colour' && /color/.test(String(x.name || '').toLowerCase()))));
      /* Distinct image per category: first unused studio photo,
         else an unused gallery photo, else reuse with a shifted crop. */
      let photo = null;
      for (const st of offering) {
        for (const cand of [st.photo, ...(st.gallery || [])]) {
          if (cand && !usedPhotos.has(cand)) { photo = cand; break; }
        }
        if (photo) break;
      }
      if (!photo && offering[0]) photo = offering[0].photo;
      if (photo) usedPhotos.add(photo);
      return { label, term, count: offering.length, photo, crop: ci % 3 };
    }).filter(c => c.count > 0);
    if (!cats.length) { wrap.innerHTML = ''; return; }
    wrap.innerHTML = `<div class="cat-row" role="group" aria-label="Service categories">${cats.map(c => `
      <button type="button" class="cat-item ${filters.query.trim().toLowerCase() === c.term ? 'is-active' : ''}" data-cat="${esc(c.term)}" aria-pressed="${filters.query.trim().toLowerCase() === c.term}">
        <span class="cat-circle">${c.photo ? `<img class="cat-crop-${c.crop}" src="${esc(imgAt(c.photo, 300))}" srcset="${esc(imgSrcset(c.photo, [200, 300]))}" sizes="72px" alt="" loading="lazy" decoding="async">` : ''}</span>
        <span class="cat-label">${esc(c.label)}</span>
      </button>`).join('')}</div>`;
    wrap.querySelectorAll('[data-cat]').forEach(btn =>
      btn.addEventListener('click', () => {
        const term = btn.dataset.cat;
        filters.query = filters.query.trim().toLowerCase() === term ? '' : term;
        $('searchInput').value = filters.query;
        syncSearchClear();
        renderStudios(true);
        $('studioGrid').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
      }));
  }

  /* Quick filter chips row. */
  function renderQuickChips() {
    const wrap = $('quickChips');
    if (!wrap) return;
    const nearFast = filters.availableToday && filters.sort === 'distance';
    wrap.innerHTML = `
      <button type="button" class="quick-chip ${nearFast ? 'is-active' : ''}" data-quick="nearfast" aria-pressed="${nearFast}">Near &amp; Fast</button>
      <button type="button" class="quick-chip ${filters.openNow ? 'is-active' : ''}" data-quick="open" aria-pressed="${filters.openNow}">Open now</button>
      <button type="button" class="quick-chip ${filters.sort === 'rating' && filters.rating >= 4.5 ? 'is-active' : ''}" data-quick="top" aria-pressed="${filters.sort === 'rating' && filters.rating >= 4.5}">Top rated</button>
      <button type="button" class="quick-chip ${filters.availableToday ? 'is-active' : ''}" data-quick="today" aria-pressed="${filters.availableToday}">Available today</button>
      <button type="button" class="quick-chip ${filters.favouritesOnly ? 'is-active' : ''}" data-quick="fav" aria-pressed="${filters.favouritesOnly}">♥ Favourites</button>`;
    wrap.querySelectorAll('[data-quick]').forEach(btn =>
      btn.addEventListener('click', () => {
        const k = btn.dataset.quick;
        if (k === 'nearfast') {
          const on = !(filters.availableToday && filters.sort === 'distance');
          filters.availableToday = on;
          filters.sort = on ? 'distance' : (userLocation ? 'distance' : 'rating');
          $('availableTodayFilter').checked = on;
          $('sortSelect').value = filters.sort;
          if (on && !todayAvailLoaded) fetchTodayAvailability();
          if (on && !userLocation) useNearMe(null);
        } else if (k === 'open') {
          filters.openNow = !filters.openNow;
          $('openFilter').checked = filters.openNow;
        } else if (k === 'top') {
          const on = !(filters.sort === 'rating' && filters.rating >= 4.5);
          filters.sort = on ? 'rating' : (userLocation ? 'distance' : 'rating');
          filters.rating = on ? 4.5 : 0;
          $('sortSelect').value = filters.sort;
          $('ratingFilter').value = on ? '4.5' : '0';
        } else if (k === 'fav') {
          if (!currentUser) { toast('Login with Google to see your favourites ♥'); loginWithGoogle(); return; }
          filters.favouritesOnly = !filters.favouritesOnly;
          if (filters.favouritesOnly && !favouriteIds.size)
            toast('No favourites yet — tap ♡ on a studio to save it.');
        } else if (k === 'today') {
          filters.availableToday = !filters.availableToday;
          $('availableTodayFilter').checked = filters.availableToday;
          if (filters.availableToday && !todayAvailLoaded) fetchTodayAvailability();
        }
        renderStudios(true);
      }));
  }

  window.__syncHomeFilters = function () {
    renderQuickChips();
    document.querySelectorAll('[data-cat]').forEach(btn => {
      const on = filters.query.trim().toLowerCase() === btn.dataset.cat;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  };
  window.__renderMarketplaceHome = function () {
    applySavedArea();
    renderBanners();
    renderServiceCats();
    renderQuickChips();
    window.__syncLocationLabel();
  };

  /* Rotating search placeholder. */
  function initSearchExtras() {
    const input = $('searchInput');
    if (!input || input.dataset.marketplaceBound) return;
    input.dataset.marketplaceBound = '1';
    const phrases = ['Search "haircut"', 'Search "beard trim"', 'Search "facial"',
      'Search "hair colour"', 'Search studio or area'];
    let pi = 0;
    if (!reducedMotion()) setInterval(() => {
      if (input.value || document.activeElement === input || document.hidden) return;
      pi = (pi + 1) % phrases.length;
      input.classList.add('ph-fade');
      setTimeout(() => { input.placeholder = phrases[pi]; input.classList.remove('ph-fade'); }, 220);
    }, 2800);
  }

  function initMarketplaceHome() {
    const locBtn = $('locationBtn');
    if (locBtn && !locBtn.dataset.bound) {
      locBtn.dataset.bound = '1';
      locBtn.addEventListener('click', () => {
        const sheet = $('locationSheet');
        if (sheet.hidden) openLocationSheet(); else closeLocationSheet();
      });
      $('locationClose').addEventListener('click', closeLocationSheet);
      const locSearch = $('locationSearch');
      if (locSearch) {
        locSearch.addEventListener('input', renderLocationList);
        locSearch.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          const first = document.querySelector('#locationList [data-loc-area]:not([data-loc-area="All"])')
            || document.querySelector('#locationList [data-loc-area]');
          if (first) first.click();
        });
      }
      $('locationNearBtn').addEventListener('click', () => { closeLocationSheet(); useNearMe(null); });
      document.addEventListener('click', (e) => {
        const sheet = $('locationSheet');
        if (sheet && !sheet.hidden && !sheet.contains(e.target) && !locBtn.contains(e.target)) closeLocationSheet();
      });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeLocationSheet(); });
    }
    initSearchExtras();
    if (window.__renderMarketplaceHome) window.__renderMarketplaceHome();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initMarketplaceHome);
  else initMarketplaceHome();
})();
