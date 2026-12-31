'use strict';
/* =========================================================
   HARI GROOMING STUDIO — PARTNER site (Phase 1 demo)
   Studio owners + Hari admin only: login, dashboard, approvals.
   Customers live in ../customer/. Both sites share data via the
   same localStorage keys (same origin as /customer/ + /partner/).
   Demo studio data below is duplicated from the customer site with
   identical IDs — Phase 2 backend replaces this duplication.
   Data layer: replace DEMO_STUDIOS / services / barbers below with
   API calls in Phase 2 (backend + database + login). UI code only
   talks to the store functions, so the swap stays small.
========================================================= */

/* ---------- Demo data ---------- */
const IMG = (id, w = 900) => `https://images.unsplash.com/photo-${id}?q=80&w=${w}&auto=format&fit=crop`;
const FACE = (n) => `https://randomuser.me/api/portraits/men/${n}.jpg`;

const SERVICE_CATALOG = {
  'classic':  { name: 'Classic Haircut',    desc: 'Timeless scissor & clipper cut, tailored to your face.', duration: 30 },
  'premium':  { name: 'Premium Haircut',    desc: 'Precision fade or design cut with wash & styling.',       duration: 45 },
  'beard':    { name: 'Beard Trim',         desc: 'Sharp shaping and line-up with hot towel prep.',          duration: 20 },
  'combo':    { name: 'Hair + Beard',       desc: 'Most popular combo — full haircut and beard grooming.',   duration: 45 },
  'styling':  { name: 'Hair Styling',       desc: 'Wash, blow-dry and styling with premium products.',       duration: 25 },
  'kids':     { name: 'Kids Haircut',       desc: 'Gentle, patient cuts for ages 12 and under.',              duration: 25 },
  'massage':  { name: 'Head Massage',       desc: 'Relaxing scalp massage with warm oils.',                   duration: 30 },
  'facial':   { name: 'Facial & Cleanup',   desc: 'Deep cleanse, scrub and glow facial.',                     duration: 40 },
  'colour':   { name: 'Hair Colour',        desc: 'Global colour or highlights with ammonia-free colour.',   duration: 60 },
  'royal':    { name: 'Royal Grooming',     desc: 'Haircut, beard, hot towel shave, facial & styling.',       duration: 75 }
};
const svc = (id, price) => ({ id, price, ...SERVICE_CATALOG[id] });

const DEMO_STUDIOS = [
  {
    id: 'hari-flagship', name: 'Hari Grooming Studio', area: 'Race Course', city: 'Coimbatore',
    address: '45, Race Course Road, Near Brookefields Mall, Coimbatore 641018',
    phone: '+91 98765 43210', rating: 4.9, reviews: 1284, distanceKm: 1.2,
    offer: '20% OFF first booking', openHour: 10, closeHour: 21, hoursLabel: '10 AM – 9 PM · All days',
    tags: ['Premium', 'Skin fade', 'Hot towel shave'],
    photo: IMG('1622286342621-4bd786c2447c'),
    gallery: [IMG('1503951914875-452162b0f3f1', 700), IMG('1599351431202-1e0f0137899a', 700), IMG('1521490878406-4d6cb6e4ec13', 700)],
    about: 'Our flagship premium grooming lounge — precision cuts, classic hot-towel shaves and modern styling with old-school craftsmanship.',
    services: [svc('classic', 250), svc('premium', 450), svc('beard', 150), svc('combo', 350), svc('styling', 200), svc('massage', 300), svc('royal', 799)],
    barbers: [
      { id: 'hari', name: 'Hari', role: 'Founder & Master Barber', exp: '12+ yrs', rating: 5.0, img: FACE(32) },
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
    phone: '+91 98765 43210', rating: 4.8, reviews: 862, distanceKm: 2.4,
    offer: 'Flat ₹100 OFF above ₹499', openHour: 9, closeHour: 21, hoursLabel: '9 AM – 9 PM · All days',
    tags: ['Hair colour', 'Beard design', 'Family friendly'],
    photo: IMG('1585747860715-2ba37e788b70'),
    gallery: [IMG('1605497788044-5a32c7078486', 700), IMG('1596728325488-58c87691e9af', 700), IMG('1503951914875-452162b0f3f1', 700)],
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
    phone: '+91 98765 43210', rating: 4.7, reviews: 640, distanceKm: 3.8,
    offer: 'Student offer 15% OFF', openHour: 10, closeHour: 22, hoursLabel: '10 AM – 10 PM · All days',
    tags: ['Skin fade', 'Trending styles', 'Student friendly'],
    photo: IMG('1503951914875-452162b0f3f1'),
    gallery: [IMG('1622286342621-4bd786c2447c', 700), IMG('1599351431202-1e0f0137899a', 700), IMG('1605497788044-5a32c7078486', 700)],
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
    phone: '+91 98765 43210', rating: 4.9, reviews: 431, distanceKm: 4.5,
    offer: 'Free head massage on Royal', openHour: 10, closeHour: 20, hoursLabel: '10 AM – 8 PM · Tue closed',
    tags: ['Premium', 'Hot towel shave', 'Quiet & calm'],
    photo: IMG('1521490878406-4d6cb6e4ec13'),
    gallery: [IMG('1585747860715-2ba37e788b70', 700), IMG('1622286342621-4bd786c2447c', 700), IMG('1596728325488-58c87691e9af', 700)],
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
    phone: '+91 98765 43210', rating: 4.6, reviews: 918, distanceKm: 2.9,
    offer: 'Combo from ₹299', openHour: 9, closeHour: 22, hoursLabel: '9 AM – 10 PM · All days',
    tags: ['Budget friendly', 'Quick service', 'Walk-ins'],
    photo: IMG('1599351431202-1e0f0137899a'),
    gallery: [IMG('1503951914875-452162b0f3f1', 700), IMG('1605497788044-5a32c7078486', 700), IMG('1585747860715-2ba37e788b70', 700)],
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
    phone: '+91 98765 43210', rating: 4.7, reviews: 356, distanceKm: 6.1,
    offer: '20% OFF facial', openHour: 10, closeHour: 21, hoursLabel: '10 AM – 9 PM · All days',
    tags: ['Facial', 'Hair spa', 'IT corridor'],
    photo: IMG('1605497788044-5a32c7078486'),
    gallery: [IMG('1521490878406-4d6cb6e4ec13', 700), IMG('1599351431202-1e0f0137899a', 700), IMG('1622286342621-4bd786c2447c', 700)],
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
    phone: '+91 98765 43210', rating: 4.5, reviews: 289, distanceKm: 5.4,
    offer: 'Kids cut ₹149', openHour: 9, closeHour: 20, hoursLabel: '9 AM – 8 PM · Sun 10 AM – 2 PM',
    tags: ['Family friendly', 'Kids haircut', 'Classic cuts'],
    photo: IMG('1596728325488-58c87691e9af'),
    gallery: [IMG('1585747860715-2ba37e788b70', 700), IMG('1503951914875-452162b0f3f1', 700), IMG('1521490878406-4d6cb6e4ec13', 700)],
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
    phone: '+91 98765 43210', rating: 4.6, reviews: 502, distanceKm: 4.9,
    offer: 'Hair + Beard ₹299', openHour: 10, closeHour: 21, hoursLabel: '10 AM – 9 PM · All days',
    tags: ['Beard design', 'Combo offers', 'Quick service'],
    photo: IMG('1621605815971-fbc98d665033'),
    gallery: [IMG('1599351431202-1e0f0137899a', 700), IMG('1605497788044-5a32c7078486', 700), IMG('1503951914875-452162b0f3f1', 700)],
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

const SEED_APPLICATIONS = [
  {
    id: 'app-seed-1', status: 'pending', appliedAt: 'Demo application',
    owner: 'Prakash Kumar', phone: '9843000001', studio: 'PK Hair Lounge', area: 'Kuniyamuthur',
    address: '22, Palakkad Road, Kuniyamuthur, Coimbatore 641008', price: 180,
  },
  {
    id: 'app-seed-2', status: 'pending', appliedAt: 'Demo application',
    owner: 'Mohammed Rizwan', phone: '9843000002', studio: 'Rizwan Royal Salon', area: 'Ukkadam',
    address: '9, Sungam Bypass Road, Ukkadam, Coimbatore 641001', price: 160,
  }
];

const SLOT_TIMES = ['09:00','09:30','10:00','10:30','11:00','11:30','12:00','12:30','13:00','14:00','14:30','15:00','15:30','16:00','16:30','17:00','17:30','18:00','18:30','19:00','19:30','20:00','20:30','21:00','21:30'];
/* A studio only offers slots inside its own opening hours —
   no 8 PM booking at a studio that closes at 8 PM. */
const studioSlotTimes = (studio) => SLOT_TIMES.filter(t => {
  const h = Number(t.split(':')[0]) + Number(t.split(':')[1]) / 60;
  return h >= studio.openHour && h < studio.closeHour;
});

/* ---------- Store (localStorage demo; swap for API in Phase 2) ---------- */
/* Shared with the customer site (same origin):
   hgp_bookings · hgp_approved_studios · hgp_studio_overrides
   Partner-only: hgp_applications, hgp_seeded_v1, hgp_partner_session,
   hgp_partner_seeded_v1. Customer-only: hgp_customer. */
const LS = { bookings: 'hgp_bookings', applications: 'hgp_applications', approved: 'hgp_approved_studios', overrides: 'hgp_studio_overrides', seeded: 'hgp_seeded_v1', session: 'hgp_partner_session', partnerSeeded: 'hgp_partner_seeded_v1' };
const readLS = (k, fb) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } };
const writeLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } };

function seedIfNeeded() {
  if (!readLS(LS.seeded, false)) {
    writeLS(LS.applications, SEED_APPLICATIONS);
    writeLS(LS.seeded, true);
  }
}
const getBookings = () => readLS(LS.bookings, []);
const saveBookings = (list) => writeLS(LS.bookings, list);
const getApplications = () => readLS(LS.applications, []);
const saveApplications = (list) => writeLS(LS.applications, list);
const getApprovedStudios = () => readLS(LS.approved, []);
const saveApprovedStudios = (list) => writeLS(LS.approved, list);
const getOverrides = () => readLS(LS.overrides, {});
const saveOverrides = (o) => writeLS(LS.overrides, o);
/* Price edits + open/closed toggle from the dashboard are stored as
   overrides; the customer site applies the same overrides. */
function applyOverrides(studio) {
  const o = getOverrides()[studio.id];
  if (!o) return studio;
  return {
    ...studio,
    closedManually: !!o.closedManually,
    services: studio.services.map(s =>
      o.servicePrices && o.servicePrices[s.id] ? { ...s, price: o.servicePrices[s.id] } : s)
  };
}
const getAllStudios = () => [...getApprovedStudios(), ...DEMO_STUDIOS].map(applyOverrides);
const findStudio = (id) => getAllStudios().find(s => s.id === id);

/* ---------- Utils ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');
const startPrice = (studio) => Math.min(...studio.services.map(s => s.price));
const isOpenNow = (studio) => { if (studio.closedManually) return false; const h = new Date().getHours(); return h >= studio.openHour && h < studio.closeHour; };
const stars = (r) => '★★★★★'.slice(0, Math.round(r)) + '☆☆☆☆☆'.slice(0, 5 - Math.round(r));
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function fmtTime(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const d = new Date(); d.setHours(h, m);
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
}
function fmtDate(ds) {
  return new Date(ds + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}


function nextDays(n) {
  const days = [];
  for (let i = 0; i < n; i++) {
    const d = new Date();
    d.setDate(d.getDate() + i);
    /* Local date, not toISOString() (UTC) — in IST the UTC date is
       still "yesterday" between midnight and 5:30 AM. */
    const pad = (x) => String(x).padStart(2, '0');
    days.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }
  return days;
}

/* ---------- Partner session (demo login) ---------- */
const DEMO_PARTNER_STUDIO_ID = 'hari-flagship';
const getSession = () => readLS(LS.session, null);
const saveSession = (s) => writeLS(LS.session, s);
const clearSession = () => { try { localStorage.removeItem(LS.session); } catch (e) {} };

/* Seed a few demo bookings for the demo partner's studio so the
   dashboard is not empty. Flagged demo:true — the customer site
   hides them from My Bookings but they still block slots. */
function seedPartnerBookings() {
  if (readLS(LS.partnerSeeded, false)) return;
  const studio = DEMO_STUDIOS.find(s => s.id === DEMO_PARTNER_STUDIO_ID);
  const days = nextDays(3);
  const seeds = [
    { customerName: 'Arjun Kumar', customerPhone: '9843011111', serviceId: 'combo', barberId: 'hari', date: days[0], time: '11:00' },
    { customerName: 'Vikram S.', customerPhone: '9843022222', serviceId: 'premium', barberId: 'rohan', date: days[0], time: '17:30' },
    { customerName: 'Aman Gupta', customerPhone: '9843033333', serviceId: 'classic', barberId: 'any', date: days[1], time: '10:30' },
    { customerName: 'Karthik R.', customerPhone: '9843044444', serviceId: 'royal', barberId: 'hari', date: days[2], time: '16:00' }
  ].map((x, i) => {
    const svcSel = studio.services.find(s => s.id === x.serviceId);
    const barber = studio.barbers.find(b => b.id === x.barberId);
    return {
      id: 'HGS-DEMO' + (i + 1), studioId: studio.id, studioName: studio.name, area: studio.area,
      serviceId: svcSel.id, serviceName: svcSel.name, price: svcSel.price, duration: svcSel.duration,
      barberId: x.barberId, barberName: barber ? barber.name : 'Any barber',
      date: x.date, time: x.time, customerName: x.customerName, customerPhone: x.customerPhone,
      status: 'confirmed', demo: true, createdAt: new Date().toISOString()
    };
  });
  saveBookings([...seeds, ...getBookings()]);
  writeLS(LS.partnerSeeded, true);
}

/* ---------- View switching (in place, animated, no scroll jumping) ---------- */
const VIEWS = ['landing', 'dashboard', 'admin'];
function showView(name) {
  if ((name === 'dashboard' || name === 'admin') && !getSession()) {
    toast('Please login first');
    name = 'landing';
  }
  VIEWS.forEach(v => $('view-' + v).classList.toggle('is-active', v === name));
  document.querySelectorAll('.nav-link[data-nav]').forEach(b =>
    b.classList.toggle('is-active', b.dataset.nav === name));
  $('mobileNav').hidden = true;
  $('hamburger').setAttribute('aria-expanded', 'false');
  if (window.scrollY > 10) window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
  if (name === 'dashboard') renderDashboard();
  if (name === 'admin') renderAdmin();
  refreshChrome();
}
function refreshChrome() {
  const loggedIn = !!getSession();
  $('partnerNav').hidden = !loggedIn;
  $('hamburger').hidden = !loggedIn;
  const pending = getApplications().filter(a => a.status === 'pending').length;
  $('pendingCount').hidden = pending === 0;
  $('pendingCount').textContent = pending;
}

/* ---------- Landing: login / register tabs ---------- */
function showAuth(which) {
  $('tabLogin').classList.toggle('is-active', which === 'login');
  $('tabRegister').classList.toggle('is-active', which === 'register');
  $('tabLogin').setAttribute('aria-selected', String(which === 'login'));
  $('tabRegister').setAttribute('aria-selected', String(which === 'register'));
  $('loginForm').hidden = which !== 'login';
  $('partnerForm').hidden = which !== 'register';
  $('partnerSuccess').hidden = true;
}

function submitLogin(ev) {
  ev.preventDefault();
  const phone = $('loginPhone').value.trim();
  if (!/^[6-9]\d{9}$/.test(phone)) {
    $('loginErr').textContent = 'Enter a valid 10-digit mobile number';
    return;
  }
  $('loginErr').textContent = '';
  saveSession({ phone, studioId: DEMO_PARTNER_STUDIO_ID, loggedInAt: new Date().toISOString() });
  toast('Welcome back! Demo partner dashboard opened.');
  showView('dashboard');
}

function logout() {
  clearSession();
  toast('Logged out');
  showView('landing');
}

/* ---------- Partner registration (essentials only) ---------- */
function submitPartnerForm(ev) {
  ev.preventDefault();
  const fields = {
    pOwner: v => v.length >= 2 || 'Enter owner name',
    pPhone: v => /^[6-9]\d{9}$/.test(v) || 'Enter a valid 10-digit mobile',
    pStudio: v => v.length >= 3 || 'Enter studio name',
    pArea: v => v.length >= 3 || 'Enter area',
    pAddress: v => v.length >= 10 || 'Enter the address',
    pPrice: v => (Number(v) >= 50 && Number(v) <= 5000) || 'Enter starting price (₹50–₹5000)'
  };
  let ok = true;
  const values = {};
  Object.entries(fields).forEach(([id, rule]) => {
    const v = $(id).value.trim();
    values[id] = v;
    const result = rule(v);
    document.querySelector(`[data-err="${id}"]`).textContent = result === true ? '' : result;
    if (result !== true) ok = false;
  });
  if (!ok) { toast('Please fix the highlighted fields'); return; }

  const app = {
    id: 'app-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    status: 'pending',
    appliedAt: new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
    owner: values.pOwner, phone: values.pPhone, studio: values.pStudio,
    area: values.pArea.split(',')[0].trim(), address: values.pAddress,
    price: Number(values.pPrice)
  };
  const apps = getApplications();
  apps.unshift(app);
  saveApplications(apps);
  $('partnerForm').reset();
  document.querySelectorAll('#partnerForm .err').forEach(e => { e.textContent = ''; });
  $('partnerForm').hidden = true;
  $('partnerSuccess').hidden = false;
  $('partnerSuccessText').textContent =
    `Thanks ${app.owner}! "${app.studio}" (${app.area}) has been submitted for approval.`;
  toast('Studio application submitted');
  refreshChrome();
}

/* ---------- Partner dashboard ---------- */
function myStudio() {
  const session = getSession();
  return findStudio(session ? session.studioId : DEMO_PARTNER_STUDIO_ID);
}
function bookingCard(b, showCustomer = true) {
  return `
    <article class="booking-card ${b.status}">
      <div class="booking-head">
        <strong>${esc(b.serviceName)} · ${fmtTime(b.time)}</strong>
        <span class="status ${b.status}">${esc(b.status)}</span>
      </div>
      <p class="booking-meta">${fmtDate(b.date)} · with ${esc(b.barberName)} · ${inr(b.price)} · ${esc(b.id)}
      ${showCustomer ? `<br>👤 ${esc(b.customerName)} · 📞 ${esc(b.customerPhone)}` : ''}</p>
    </article>`;
}

function renderDashboard() {
  const studio = myStudio();
  if (!studio) return;
  const today = nextDays(1)[0];
  const mine = getBookings()
    .filter(b => b.studioId === studio.id && b.status === 'confirmed')
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const todays = mine.filter(b => b.date === today);
  const upcoming = mine.filter(b => b.date > today);
  const earnings = mine.reduce((sum, b) => sum + b.price, 0);
  const open = isOpenNow(studio);
  const manuallyClosed = !!studio.closedManually;

  $('dashboardSub').textContent = `Logged in as +91 ${getSession().phone} · demo partner account`;
  $('dashboardBody').innerHTML = `
    <div class="panel studio-status-card">
      <img src="${esc(studio.photo)}" alt="${esc(studio.name)}">
      <div>
        <h3>${esc(studio.name)} <span class="status live">Live</span></h3>
        <p>📍 ${esc(studio.area)} · ${esc(studio.hoursLabel)}</p>
        <p><span class="rating">${studio.rating.toFixed(1)} ★</span> ${studio.reviews.toLocaleString('en-IN')} reviews · From ${inr(startPrice(studio))}</p>
        <p class="${open ? 'open-now' : 'closed-now'}">${manuallyClosed ? 'Closed by you — customers see "Closed"' : open ? 'Open now — customers can book' : 'Closed now (outside hours)'}</p>
      </div>
      <div class="toggle-row">
        <span class="toggle-label" id="openToggleLabel">${manuallyClosed ? 'Studio closed' : 'Studio open'}</span>
        <button class="switch" id="openToggle" role="switch" aria-checked="${String(!manuallyClosed)}" aria-labelledby="openToggleLabel"></button>
      </div>
    </div>

    <div class="admin-stats">
      <div class="admin-stat"><strong>${todays.length}</strong><span>Today's bookings</span></div>
      <div class="admin-stat"><strong>${mine.length}</strong><span>Total upcoming bookings</span></div>
      <div class="admin-stat"><strong>${inr(earnings)}</strong><span>Earnings estimate (upcoming)</span></div>
      <div class="admin-stat"><strong>${studio.services.length}</strong><span>Services listed</span></div>
    </div>

    <div class="dash-grid">
      <div>
        <h3 class="admin-head">Today's bookings</h3>
        ${todays.length ? todays.map(b => bookingCard(b)).join('')
          : '<div class="empty"><div class="empty-ico">✂</div><h3>No bookings today</h3><p>New customer bookings will appear here.</p></div>'}
        <h3 class="admin-head">Upcoming bookings</h3>
        ${upcoming.length ? upcoming.map(b => bookingCard(b)).join('')
          : '<p style="color:var(--muted)">No upcoming bookings yet.</p>'}
      </div>
      <div class="panel">
        <h3>Services &amp; prices</h3>
        <p style="color:var(--muted);font-size:.9rem;margin-bottom:8px">Edit a price and save — customers see the new price on the customer site.</p>
        ${studio.services.map(s => `
          <div class="price-edit-row">
            <div><strong>${esc(s.name)}</strong><p>${s.duration} mins</p></div>
            <span class="price-input">₹<input type="number" min="50" max="10000" value="${s.price}" data-price-for="${esc(s.id)}" aria-label="Price for ${esc(s.name)}"></span>
          </div>`).join('')}
        <button class="btn btn-gold btn-block" id="savePrices" style="margin-top:16px">Save prices</button>
      </div>
    </div>`;

  $('openToggle').addEventListener('click', () => {
    const overrides = getOverrides();
    const current = overrides[studio.id] || {};
    current.closedManually = !current.closedManually;
    overrides[studio.id] = current;
    saveOverrides(overrides);
    toast(current.closedManually
      ? 'Studio marked closed — customer site now shows "Closed"'
      : 'Studio open — customers can book again');
    renderDashboard();   /* in place — no scroll change */
  });

  $('savePrices').addEventListener('click', () => {
    const overrides = getOverrides();
    const current = overrides[studio.id] || {};
    current.servicePrices = { ...(current.servicePrices || {}) };
    let valid = true;
    document.querySelectorAll('[data-price-for]').forEach(input => {
      const price = Number(input.value);
      if (!price || price < 50 || price > 10000) { valid = false; return; }
      current.servicePrices[input.dataset.priceFor] = price;
    });
    if (!valid) { toast('Prices must be between ₹50 and ₹10,000'); return; }
    overrides[studio.id] = current;
    saveOverrides(overrides);
    toast('Prices saved — live on the customer site');
    renderDashboard();
  });
}

/* ---------- Admin (Hari) ---------- */
function applicationToStudio(app) {
  return {
    id: 'studio-' + app.id,
    name: app.studio, area: app.area, city: 'Coimbatore',
    address: app.address, phone: '+91 ' + app.phone,
    rating: 4.5, reviews: 0, distanceKm: 3.0,
    offer: 'New on platform', openHour: 10, closeHour: 21,
    hoursLabel: '10 AM – 9 PM · All days', tags: ['Newly added', 'Verified'],
    photo: IMG('1585747860715-2ba37e788b70'),
    gallery: [],
    about: `${app.studio} in ${app.area} — newly listed and verified on Hari Grooming Studio.`,
    services: [svc('classic', app.price), svc('beard', Math.max(80, Math.round(app.price * 0.6))), svc('combo', Math.round(app.price * 1.5))],
    barbers: [{ id: 'owner', name: app.owner, role: 'Owner & Barber', exp: '', rating: 4.5, img: FACE(11) }],
    reviewsList: [{ name: 'Platform team', rating: 5, text: 'Newly verified studio. Be the first to review after your visit!' }]
  };
}

function renderAdmin() {
  const apps = getApplications();
  const pending = apps.filter(a => a.status === 'pending');
  const bookings = getBookings();
  const studios = getAllStudios();
  $('adminStats').innerHTML = `
    <div class="admin-stat"><strong>${studios.length}</strong><span>Live studios</span></div>
    <div class="admin-stat"><strong>${pending.length}</strong><span>Pending approvals</span></div>
    <div class="admin-stat"><strong>${bookings.filter(b => b.status === 'confirmed').length}</strong><span>Active bookings</span></div>
    <div class="admin-stat"><strong>${inr(bookings.filter(b => b.status === 'confirmed').reduce((sum, b) => sum + b.price, 0))}</strong><span>Booking value (demo)</span></div>`;

  $('pendingList').innerHTML = pending.length ? pending.map(a => `
    <article class="app-card">
      <div class="booking-head"><strong>${esc(a.studio)}</strong><span class="status pending">Pending</span></div>
      <div class="app-grid">
        <p>👤 Owner: <strong style="color:var(--ink)">${esc(a.owner)}</strong></p>
        <p>📞 Mobile: ${esc(a.phone)}</p>
        <p>📍 Area: ${esc(a.area)}</p>
        <p>💈 From: ${inr(a.price)}</p>
        <p>🗓 Applied: ${esc(a.appliedAt)}</p>
      </div>
      <p>${esc(a.address)}</p>
      <div class="booking-actions">
        <button class="btn btn-gold btn-sm" data-approve="${esc(a.id)}">✓ Approve &amp; go live</button>
        <button class="btn btn-danger btn-sm" data-reject="${esc(a.id)}">Reject</button>
      </div>
    </article>`).join('')
    : `<div class="empty"><div class="empty-ico">✓</div><h3>All caught up</h3><p>No pending studio applications right now.</p></div>`;

  $('pendingList').querySelectorAll('[data-approve]').forEach(btn =>
    btn.addEventListener('click', () => {
      const app = getApplications().find(a => a.id === btn.dataset.approve);
      if (!app) return;
      saveApplications(getApplications().map(a => a.id === app.id ? { ...a, status: 'approved' } : a));
      const approved = getApprovedStudios();
      if (!approved.some(s => s.id === 'studio-' + app.id)) {
        approved.unshift(applicationToStudio(app));
        saveApprovedStudios(approved);   /* customer site reads this key */
      }
      renderAdmin();          /* updates in place — scroll untouched */
      refreshChrome();
      toast(`"${app.studio}" is now live on the customer site 🎉`);
    }));
  $('pendingList').querySelectorAll('[data-reject]').forEach(btn =>
    btn.addEventListener('click', () => {
      saveApplications(getApplications().map(a => a.id === btn.dataset.reject ? { ...a, status: 'rejected' } : a));
      renderAdmin();
      refreshChrome();
      toast('Application rejected');
    }));

  $('allStudios').innerHTML = studios.map(s => `
    <article class="booking-card">
      <div class="booking-head"><strong>${esc(s.name)} · ${esc(s.area)}</strong>
      <span class="status ${s.closedManually ? 'cancelled' : 'live'}">${s.closedManually ? 'Closed by partner' : 'Live'}</span></div>
      <p class="booking-meta">${s.rating.toFixed(1)} ★ · ${s.reviews.toLocaleString('en-IN')} reviews · From ${inr(startPrice(s))} · ${esc(s.hoursLabel)}</p>
    </article>`).join('');

  $('adminBookings').innerHTML = bookings.length ? bookings.slice(0, 8).map(b => `
    <article class="booking-card ${b.status}">
      <div class="booking-head"><strong>${esc(b.studioName)}</strong><span class="status ${b.status}">${esc(b.status)}</span></div>
      <p class="booking-meta">${esc(b.customerName)} (${esc(b.customerPhone)}) · ${esc(b.serviceName)} · ${fmtDate(b.date)} ${fmtTime(b.time)} · ${inr(b.price)} · ${esc(b.id)}</p>
    </article>`).join('')
    : `<p style="color:var(--muted)">No bookings yet. Book a slot on the customer site to see it here.</p>`;
}

/* ---------- Wiring ---------- */
function bindNav(root = document) {
  root.querySelectorAll('[data-nav]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', (ev) => {
      ev.preventDefault();
      showView(el.dataset.nav);
    });
  });
}

function init() {
  seedIfNeeded();
  seedPartnerBookings();
  $('year').textContent = new Date().getFullYear();
  bindNav();
  refreshChrome();

  $('hamburger').addEventListener('click', () => {
    const nav = $('mobileNav');
    nav.hidden = !nav.hidden;
    $('hamburger').setAttribute('aria-expanded', String(!nav.hidden));
  });
  $('tabLogin').addEventListener('click', () => showAuth('login'));
  $('tabRegister').addEventListener('click', () => showAuth('register'));
  $('loginForm').addEventListener('submit', submitLogin);
  $('partnerForm').addEventListener('submit', submitPartnerForm);
  $('successLogin').addEventListener('click', () => showAuth('login'));
  $('successRegisterAnother').addEventListener('click', () => showAuth('register'));
  $('logoutBtn').addEventListener('click', logout);
  $('logoutBtnMobile').addEventListener('click', logout);

  /* Returning partner goes straight to the dashboard. */
  if (getSession()) showView('dashboard');
}

document.addEventListener('DOMContentLoaded', init);
