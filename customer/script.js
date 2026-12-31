'use strict';
/* =========================================================
   HARI GROOMING STUDIO — CUSTOMER site (live Supabase backend)
   Customers only: discover studios + book slots (guest, name+mobile).
   Studios/services/barbers/reviews load from Supabase; booking uses
   the create_booking RPC so double-booking is impossible. If the
   backend cannot be reached, embedded demo data is shown instead
   (with a small demo-mode note) so the page never breaks.
========================================================= */


/* ---------- Splash intro (once per session, skippable) ----------
   JS-injected overlay only: no-JS = no splash, and page init below
   proceeds underneath it. Reduced-motion users never see it.
   Tap / click / any key skips instantly. CSS also auto-hides it
   (splashFailsafe) if anything here ever fails mid-flight. */
(function splashIntro() {
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    try {
      if (sessionStorage.getItem('hgp_splash_seen') === '1') return;
      sessionStorage.setItem('hgp_splash_seen', '1');
    } catch (e) { /* privacy mode: splash still shows, just not remembered */ }
    if (!document.body) return;
    const el = document.createElement('div');
    el.className = 'splash';
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('role', 'presentation');
    el.innerHTML = `
      <div class="splash-inner">
        <div class="splash-mark">
          <div class="splash-pole"><div class="splash-pole-stripes"></div></div>
          <svg class="splash-scissors" viewBox="0 0 100 100" focusable="false">
            <g class="snip snip-a"><path d="M38 72 L72 24"/><circle cx="32" cy="80" r="10"/></g>
            <g class="snip snip-b"><path d="M62 72 L28 24"/><circle cx="68" cy="80" r="10"/></g>
            <circle class="snip-pivot" cx="50" cy="55" r="4"/>
          </svg>
        </div>
        <img class="splash-logo" src="logo.svg" alt="" width="54" height="54">
        <p class="splash-name">HARI <span>GROOMING STUDIO</span></p>
        <div class="splash-rule"></div>
        <p class="splash-tag">Find a studio. Book your chair.</p>
      </div>
      <p class="splash-skip">Tap anywhere to skip</p>`;
    document.body.appendChild(el);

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
      el.classList.add('is-leaving');   /* pointer-events:none via CSS */
      removeTimer = setTimeout(remove, 380);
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
    /* ~1.15s show + .35s fade = ~1.5s total, then gone from the DOM. */
    leaveTimer = setTimeout(() => dismiss(false), 1150);
  } catch (e) { /* splash is decoration — never break the page for it */ }
})();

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
    gallery: [IMG('1503951914875-452162b0f3f1', 700), IMG('1599351431202-1e0f0137899a', 700), IMG('1605497788044-5a32c7078486', 700)],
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
    offer: 'Free head massage on Royal', openHour: 10, closeHour: 20, hoursLabel: '10 AM – 8 PM · Tue closed', weeklyOff: 'tuesday',
    tags: ['Premium', 'Hot towel shave', 'Quiet & calm'],
    photo: IMG('1605497788044-5a32c7078486'),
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
    gallery: [IMG('1605497788044-5a32c7078486', 700), IMG('1599351431202-1e0f0137899a', 700), IMG('1622286342621-4bd786c2447c', 700)],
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
    gallery: [IMG('1585747860715-2ba37e788b70', 700), IMG('1503951914875-452162b0f3f1', 700), IMG('1605497788044-5a32c7078486', 700)],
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


const SLOT_TIMES = ['09:00','09:30','10:00','10:30','11:00','11:30','12:00','12:30','13:00','14:00','14:30','15:00','15:30','16:00','16:30','17:00','17:30','18:00','18:30','19:00','19:30','20:00','20:30','21:00','21:30'];
/* A studio only offers slots inside its own opening hours —
   no 8 PM booking at a studio that closes at 8 PM. */
const studioSlotTimes = (studio) => SLOT_TIMES.filter(t => {
  const h = Number(t.split(':')[0]) + Number(t.split(':')[1]) / 60;
  return h >= studio.openHour && h < studio.closeHour;
});

/* ---------- Store ----------
   Live data comes from Supabase (../shared/config.js). Only two
   things stay on this device: the customer's name+mobile (prefill)
   and their booking codes (to show My Bookings). */
const LS = { customer: 'hgp_customer', myBookings: 'hgp_my_bookings' };
const readLS = (k, fb) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } };
const writeLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } };

const sb = (window.HGP_SUPABASE && window.supabase)
  ? window.supabase.createClient(window.HGP_SUPABASE.url, window.HGP_SUPABASE.publishableKey)
  : null;
let STUDIOS = DEMO_STUDIOS;   // replaced by DB rows on load
let demoMode = true;          // until Supabase data arrives
const getAllStudios = () => STUDIOS;
const findStudio = (id) => STUDIOS.find(s => s.id === id);
/* Only name + mobile are ever asked from a customer — and remembered,
   so the next booking is a single tap. */
const getCustomer = () => { const c = readLS(LS.customer, null); return (c && c.name && c.phone) ? c : null; };
const saveCustomer = (c) => writeLS(LS.customer, c);
/* My booking codes on this device: [{code, mobile, snapshot}] */
const getMyBookings = () => { const l = readLS(LS.myBookings, []); return Array.isArray(l) ? l.filter(e => e && e.code) : []; };
const saveMyBookings = (list) => writeLS(LS.myBookings, list);

const hourOf = (t, fb) => { const h = parseInt(String(t || '').split(':')[0], 10); return Number.isFinite(h) ? h : fb; };
function mapStudio(row, services, barbers, reviews) {
  return {
    id: row.slug || row.id, dbId: row.id,
    name: row.name, area: row.area, city: row.city || 'Coimbatore',
    address: row.address, phone: row.phone || '+91 98765 43210',
    rating: Number(row.rating) || 0, reviews: row.review_count || 0,
    distanceKm: Number(row.distance_km) || 99,
    offer: row.offer_text || '', openHour: hourOf(row.open_time, 10),
    closeHour: hourOf(row.close_time, 21),
    hoursLabel: row.hours_label || `${fmtTime((row.open_time || '10:00').slice(0, 5))} – ${fmtTime((row.close_time || '21:00').slice(0, 5))}`,
    closedManually: row.is_open === false,
    startingPrice: row.starting_price != null ? Number(row.starting_price) : null,
    tags: Array.isArray(row.tags) ? row.tags : [],
    photo: safeImg(row.image_url, IMG('1585747860715-2ba37e788b70')),
    /* Optional newer columns — may be absent until the migration runs. */
    pincode: row.pincode ? String(row.pincode).slice(0, 10) : '',
    mapsUrl: validMapsUrl(row.maps_url),
    latitude: validCoord(row.latitude, 90), longitude: validCoord(row.longitude, 180),
    weeklyOff: validWeeklyOff(row.weekly_off),
    gallery: (Array.isArray(row.gallery_urls) ? row.gallery_urls : [])
      .map(u => safeImg(u, null)).filter(Boolean).slice(0, 8),
    about: row.about || '',
    services: services.map(x => ({
      id: x.slug || x.id, dbId: x.id, name: x.name, desc: x.description || '',
      price: x.price, duration: x.duration_min
    })),
    barbers: barbers.map(b => ({
      id: b.slug || b.id, dbId: b.id, name: b.name, role: b.role || 'Barber',
      exp: b.experience_label || '', rating: Number(b.rating) || 0,
      img: safeImg(b.image_url, FACE(11))
    })),
    reviewsList: reviews.map(r => ({ name: r.customer_name, rating: r.rating, text: r.review_text || '' }))
  };
}

async function loadStudios() {
  const note = $('dataNote');
  if (!sb) { showDemoNote(); return; }
  note.hidden = false;
  note.textContent = 'Loading live studios…';
  try {
    const [studios, services, barbers, reviews] = await Promise.all([
      sb.from('studios').select('*').eq('status', 'approved'),
      sb.from('services').select('*').eq('is_active', true),
      sb.from('barbers').select('*').eq('is_active', true),
      sb.from('reviews').select('*')
    ]);
    const err = studios.error || services.error || barbers.error || reviews.error;
    if (err) throw err;
    if (!studios.data.length) throw new Error('no studios');
    const byStudio = (rows) => rows.reduce((m, r) => {
      (m[r.studio_id] = m[r.studio_id] || []).push(r); return m;
    }, {});
    const svcBy = byStudio(services.data), barBy = byStudio(barbers.data), revBy = byStudio(reviews.data);
    /* Approved = live on the customer site, even before the owner
       adds services — never hide an approved studio. */
    STUDIOS = studios.data
      .map(row => mapStudio(row, svcBy[row.id] || [], barBy[row.id] || [], revBy[row.id] || []));
    demoMode = false;
    note.hidden = true;
  } catch (e) {
    STUDIOS = DEMO_STUDIOS;
    demoMode = true;
    showDemoNote();
  }
  renderAreaChips();
  renderStudios(true);
}
function showDemoNote() {
  const note = $('dataNote');
  note.hidden = false;
  note.textContent = 'Demo mode — live studios could not be loaded, showing sample studios.';
}

/* ---------- Utils ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* Only https images from the database may render — blocks
   javascript:/data: URLs a malicious partner could store. */
const safeImg = (u, fb) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:' ? x.href : fb; } catch (e) { return fb; } };
const safePhone = (p) => { const d = String(p || '').replace(/\D/g, '').slice(-10); return /^[6-9]\d{9}$/.test(d) ? d : '9876543210'; };

/* Directions links from the DB are only trusted when they are https
   Google Maps links — anything else falls back to a search link. */
function validMapsUrl(u) {
  try {
    const x = new URL(String(u || ''));
    if (x.protocol !== 'https:') return null;
    const h = x.hostname.toLowerCase();
    return (h === 'goo.gl' || h.endsWith('.goo.gl') || /(^|\.)google\.[a-z.]+$/.test(h)) ? x.href : null;
  } catch (e) { return null; }
}
function validCoord(v, max) {
  const n = Number(v);
  return (v != null && v !== '' && Number.isFinite(n) && Math.abs(n) <= max) ? n : null;
}
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
function validWeeklyOff(v) {
  const d = String(v || '').trim().toLowerCase();
  return WEEKDAYS.includes(d) ? d : null;
}
const weeklyOffOf = (s) => validWeeklyOff(s && s.weeklyOff);
const dayName = (d) => d.charAt(0).toUpperCase() + d.slice(1);
const isClosedDay = (s, ds) => {
  const off = weeklyOffOf(s);
  return !!off && WEEKDAYS[new Date(ds + 'T00:00:00').getDay()] === off;
};
const closedDayMessage = (s) => `Studio closed on ${dayName(weeklyOffOf(s))}s — pick another day.`;
function directionsUrl(s) {
  if (s.mapsUrl) return s.mapsUrl;
  if (s.latitude != null && s.longitude != null)
    return `https://www.google.com/maps/search/?api=1&query=${s.latitude},${s.longitude}`;
  const q = [s.name, s.area, s.city, s.pincode].filter(Boolean).join(' ');
  return `https://maps.google.com/?q=${encodeURIComponent(q)}`;
}
function hoursLine(s) {
  const off = weeklyOffOf(s);
  const label = s.hoursLabel || '';
  if (!off || /closed/i.test(label)) return label;   /* don't say it twice */
  return `${label} · ${dayName(off).slice(0, 3)} closed`;
}
function addressLine(s) {
  const addr = s.address || '';
  return (s.pincode && !addr.includes(s.pincode)) ? `${addr} – ${s.pincode}` : addr;
}
const galleryOf = (s) => (Array.isArray(s.gallery) ? s.gallery : [])
  .map(u => safeImg(u, null)).filter(Boolean).slice(0, 8);
const safeStatus = (st) => ['confirmed', 'cancelled', 'pending', 'completed'].includes(st) ? st : 'confirmed';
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
  : (studio.startingPrice != null ? studio.startingPrice : null);
const priceLabel = (studio) => { const p = startPrice(studio); return p == null ? '—' : inr(p); };
const bookable = (studio) => studio.services.length > 0;
const isOpenNow = (studio) => { if (studio.closedManually) return false; if (weeklyOffOf(studio) === WEEKDAYS[new Date().getDay()]) return false; const h = new Date().getHours(); return h >= studio.openHour && h < studio.closeHour; };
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

/* ---------- Smoothness helpers (round 2) ----------
   Scroll reveal: panels/cards fade up gently as they enter the
   viewport. Only added by JS when IntersectionObserver exists and
   motion is allowed, so content is never hidden without JS. */
let revealObserver = null;
function watchReveal(root = document) {
  if (reducedMotion() || !('IntersectionObserver' in window)) return;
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
  const onScroll = () => h.classList.toggle('is-scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}


/* ---------- View switching ----------
   Genuine page change: fade in + one smooth scroll to top.
   Small interactions (filter, select, approve) never touch scroll. */
const VIEWS = ['home', 'studio', 'bookings'];
function showView(name) {
  VIEWS.forEach(v => $('view-' + v).classList.toggle('is-active', v === name));
  document.querySelectorAll('.nav-link').forEach(b => b.classList.toggle('is-active', b.dataset.nav === name));
  $('mobileNav').hidden = true;
  $('hamburger').setAttribute('aria-expanded', 'false');
  if (window.scrollY > 10) window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
  if (name === 'bookings') renderMyBookings();
  refreshBadges();
}
function refreshBadges() {
  const active = getMyBookings().filter(b => (b.snapshot || {}).status === 'confirmed').length;
  $('bookingCount').hidden = active === 0;
  $('bookingCount').textContent = active;
}

/* ---------- Listing: search / filter / sort (updates in place) ---------- */
const filters = { query: '', area: 'All', rating: 0, price: 9999, openNow: false, sort: 'rating' };

function renderAreaChips() {
  const areas = ['All', ...new Set(getAllStudios().map(s => s.area))];
  $('areaChips').innerHTML = areas.map(a =>
    `<button class="chip ${filters.area === a ? 'is-active' : ''}" data-area="${esc(a)}">${a === 'All' ? 'All areas' : esc(a)}</button>`
  ).join('');
  $('areaChips').querySelectorAll('[data-area]').forEach(btn => {
    btn.addEventListener('click', () => { filters.area = btn.dataset.area; renderAreaChips(); renderStudios(); });
  });
}

function studioMatches(s) {
  const q = filters.query.trim().toLowerCase();
  const hay = [s.name, s.area, s.city, s.pincode || '', ...s.tags, ...s.services.map(x => x.name)].join(' ').toLowerCase();
  if (q && !hay.includes(q)) return false;
  if (filters.area !== 'All' && s.area !== filters.area) return false;
  if (s.rating < filters.rating) return false;
  const sp = startPrice(s);
  if (sp != null && sp > filters.price) return false;
  if (filters.openNow && !isOpenNow(s)) return false;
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
  grid.innerHTML = Array.from({ length: 6 }, () => `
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
      'price-low': (a, b) => (startPrice(a) ?? Infinity) - (startPrice(b) ?? Infinity),
      'price-high': (a, b) => (startPrice(b) ?? -1) - (startPrice(a) ?? -1),
      'distance': (a, b) => a.distanceKm - b.distanceKm
    };
    list.sort(sorters[filters.sort] || sorters.rating);
    $('resultCount').textContent = `· ${list.length} studio${list.length === 1 ? '' : 's'}`;
    grid.removeAttribute('aria-busy');
    /* Only the first real draw animates cards in. Search/filter/sort
       re-renders just cross-fade the grid — no flicker, no re-stagger. */
    if (gridDrawnOnce) grid.classList.add('is-settled');
    gridDrawnOnce = true;
    $('filtersToggle').classList.toggle('has-active-filters',
      filters.rating > 0 || filters.price < 9999 || filters.openNow);
    $('emptyState').hidden = list.length > 0;
    grid.innerHTML = list.map(s => {
      const open = isOpenNow(s);
      return `
      <article class="studio-card">
        <button class="studio-photo" data-open="${esc(s.id)}" aria-label="Open ${esc(s.name)}">
          <img src="${esc(s.photo)}" alt="${esc(s.name)} interior" loading="lazy">
          ${s.offer ? `<span class="offer-badge">${esc(s.offer)}</span>` : ''}
        </button>
        <div class="studio-body">
          <div class="studio-top">
            <button class="studio-name" data-open="${esc(s.id)}">${esc(s.name)}</button>
            <span class="rating">${s.rating.toFixed(1)} ★</span>
          </div>
          <p class="studio-meta">${esc(s.area)} · <span class="${open ? 'open-now' : 'closed-now'}">${open ? 'Open now' : 'Closed'}</span></p>
          <div class="studio-foot">
            <span class="price-from">From<strong>${priceLabel(s)}</strong></span>
            ${bookable(s)
              ? `<button class="btn btn-gold btn-sm" data-book="${esc(s.id)}">Book</button>`
              : `<a class="btn btn-ghost btn-sm" href="tel:+91${safePhone(s.phone)}">Call to book</a>`}
          </div>
        </div>
      </article>`;
    }).join('');
    grid.querySelectorAll('[data-open]').forEach(el =>
      el.addEventListener('click', () => openStudio(el.dataset.open)));
    grid.querySelectorAll('[data-book]').forEach(el =>
      el.addEventListener('click', () => startBooking(el.dataset.book)));
    grid.classList.remove('is-updating');
  };
  if (immediate || reducedMotion()) { clearTimeout(gridTimer); draw(); return; }
  /* Subtle fade in place — scroll position is never touched. */
  grid.classList.add('is-updating');
  clearTimeout(gridTimer);
  gridTimer = setTimeout(draw, 130);
}

function syncSearchClear() {
  $('searchClear').hidden = !$('searchInput').value;
}
function clearAllFilters() {
  filters.query = ''; filters.area = 'All'; filters.rating = 0; filters.price = 9999; filters.openNow = false; filters.sort = 'rating';
  $('searchInput').value = '';
  $('ratingFilter').value = '0';
  $('priceFilter').value = '9999';
  $('openFilter').checked = false;
  $('sortSelect').value = 'rating';
  syncSearchClear();
  renderAreaChips();
  renderStudios();
  toast('Filters cleared');
}

/* ---------- Studio detail (essentials only) ---------- */
let currentStudioId = null;

function openStudio(id) {
  const s = findStudio(id);
  if (!s) { toast('Studio not found'); return; }
  currentStudioId = id;
  const open = isOpenNow(s);
  const gallery = galleryOf(s);
  $('studioDetail').innerHTML = `
    <div class="detail-hero">
      <img src="${esc(s.photo)}" alt="${esc(s.name)}">
      <div class="shade"></div>
      <div class="detail-hero-text">
        <h2>${esc(s.name)}</h2>
        <p><span class="rating">${s.rating.toFixed(1)} ★</span> ${s.reviews.toLocaleString('en-IN')} reviews · ${esc(s.area)} · ${open ? 'Open now' : 'Closed now'}</p>
      </div>
    </div>
    <div class="detail-grid">
      <div>
        <div class="panel">
          <h3>Services</h3>
          ${s.services.length ? s.services.map(x => `
            <div class="service-row">
              <div><strong>${esc(x.name)}</strong><p>${x.duration} mins</p></div>
              <div class="service-side">
                <div class="service-price"><strong>${inr(x.price)}</strong></div>
                <button class="btn btn-ghost btn-sm" data-book-service="${esc(x.id)}">Book</button>
              </div>
            </div>`).join('')
            : '<p class="about">Services being added — call or WhatsApp the studio to book.</p>'}
        </div>
        ${gallery.length ? `<div class="panel">
          <h3>Gallery</h3>
          <div class="gallery-strip">${gallery.map((u, i) =>
            `<img src="${esc(u)}" alt="${esc(s.name)} photo ${i + 1}" loading="lazy">`).join('')}</div>
        </div>` : ''}
        <div class="panel">
          <h3>Barbers</h3>
          ${s.barbers.length ? s.barbers.map(b => `
            <div class="barber-row">
              <div class="barber-main"><img src="${esc(b.img)}" alt="${esc(b.name)}"><div><strong>${esc(b.name)}</strong><p>${esc(b.role)}${b.exp ? ' · ' + esc(b.exp) : ''}</p></div></div>
              <span class="stars" aria-label="Rated ${b.rating}">${stars(b.rating)}</span>
            </div>`).join('')
            : '<p class="about">Barber details coming soon.</p>'}
          <h3>Reviews</h3>
          ${s.reviewsList.length ? s.reviewsList.map(r => `
            <div class="review"><strong>${esc(r.name)}</strong> <span class="stars">${stars(r.rating)}</span><p>${esc(r.text)}</p></div>`).join('')
            : '<p class="about">No reviews yet — be the first to visit.</p>'}
        </div>
      </div>
      <aside class="panel sticky-book">
        <p class="from">Services from <strong>${priceLabel(s)}</strong></p>
        ${s.offer ? `<p class="offer-line">🎁 ${esc(s.offer)}</p>` : ''}
        ${bookable(s)
          ? '<button class="btn btn-gold btn-block btn-lg" id="detailBookBtn" style="margin:14px 0">Book a slot</button>'
          : `<button class="btn btn-gold btn-block btn-lg" id="detailBookBtn" style="margin:14px 0" disabled>Services being added</button>
             <p class="about" style="margin-bottom:12px">Online booking opens soon — call or WhatsApp to book now.</p>`}
        <div class="info-row">📍<span>${esc(addressLine(s))}</span></div>
        <div class="info-row">🕐<span>${esc(hoursLine(s))}</span></div>
        <div class="info-row">📞<span><a href="tel:+91${safePhone(s.phone)}">${esc(s.phone)}</a></span></div>
        <div class="btn-row" style="justify-content:stretch">
          <a class="btn btn-ghost" style="flex:1" href="https://wa.me/91${safePhone(s.phone)}" target="_blank" rel="noopener">WhatsApp</a>
          <a class="btn btn-ghost" style="flex:1" href="${esc(directionsUrl(s))}" target="_blank" rel="noopener">Directions</a>
        </div>
      </aside>
    </div>
    <div class="mobile-book-bar">
      <span class="price-from">From<strong>${priceLabel(s)}</strong></span>
      ${bookable(s)
        ? '<button class="btn btn-gold js-detail-book">Book a slot</button>'
        : `<a class="btn btn-gold" href="tel:+91${safePhone(s.phone)}">Call to book</a>`}
    </div>`;
  if (bookable(s)) $('detailBookBtn').addEventListener('click', () => startBooking(s.id));
  $('studioDetail').querySelectorAll('[data-book-service]').forEach(btn =>
    btn.addEventListener('click', () => startBooking(s.id, btn.dataset.bookService)));
  $('studioDetail').querySelectorAll('.js-detail-book').forEach(btn =>
    btn.addEventListener('click', () => startBooking(s.id)));
  watchReveal($('studioDetail'));
  showView('studio');
}

/* ---------- Booking sheet ----------
   Fixed overlay: the page behind never scrolls or jumps. Each step
   slides in within the same sheet. Selecting auto-advances. */
const booking = { studioId: null, serviceId: null, barberId: 'any', date: null, time: null };
let sheetStep = 1;               // 1 Service · 2 Barber · 3 Date & time · 4 Details · 5 Done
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
const STEP_LABELS = { 1: 'Choose a service', 2: 'Choose your barber', 3: 'Pick date & time', 4: 'Your details', 5: 'Done' };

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
async function fetchBookedSlots(studio, date) {
  if (demoMode || !sb || !studio.dbId) return;
  const key = bookedKey(studio, date);
  if (Array.isArray(bookedCache[key])) return;
  bookedCache[key] = 'loading';
  const { data, error } = await sb.rpc('booked_slots', { p_studio_id: studio.dbId, p_date: date });
  bookedCache[key] = error ? [] : (data || []).map(r => ({
    time: String(r.slot_time).slice(0, 5), barberDbId: r.barber_id
  }));
}
function slotTaken(studioId, date, time, barberId) {
  const studio = findStudio(studioId);
  if (!studio) return true;
  if (demoMode || !studio.dbId) {
    const mine = getMyBookings().some(b => {
      const x = b.snapshot || {};
      return x.status === 'confirmed' && x.studioId === studioId && x.date === date && x.time === time;
    });
    if (mine) return true;
    if (barberId !== 'any') return demoBooked(studioId, date, time, barberId);
    return studio.barbers.length > 0 &&
      studio.barbers.every(b => demoBooked(studioId, date, time, b.id));
  }
  const booked = bookedCache[bookedKey(studio, date)];
  if (!Array.isArray(booked)) return false;  // still loading; grid shows loading state
  const atTime = booked.filter(b => b.time === time);
  if (barberId !== 'any') {
    const barber = studio.barbers.find(b => b.id === barberId);
    return !!barber && atTime.some(b => b.barberDbId === barber.dbId);
  }
  /* Any barber: full only when every barber is booked at that time. */
  return studio.barbers.length > 0 && atTime.length >= studio.barbers.length;
}
function isPastSlot(date, time) {
  return new Date(`${date}T${time}:00`) <= new Date();
}
function selectedService() {
  const s = findStudio(booking.studioId);
  return s ? s.services.find(x => x.id === booking.serviceId) : null;
}
function selectedBarberName() {
  if (booking.barberId === 'any') return 'Any barber';
  const s = findStudio(booking.studioId);
  const b = s && s.barbers.find(x => x.id === booking.barberId);
  return b ? b.name : 'Any barber';
}

function startBooking(studioId, serviceId = null) {
  const s = findStudio(studioId);
  if (!s) return;
  if (!s.services.length) { toast('Services being added — please call the studio to book'); return; }
  booking.studioId = studioId;
  booking.serviceId = (serviceId && s.services.some(x => x.id === serviceId))
    ? serviceId : s.services[0].id;
  booking.barberId = 'any';
  /* Start on the first day that actually has a free slot, so opening
     the sheet late at night doesn't land on a dead "no slots" day. */
  booking.date = nextDays(7).find(ds => !isClosedDay(s, ds) &&
    studioSlotTimes(s).some(t => !slotTaken(s.id, ds, t, 'any') && !isPastSlot(ds, t))) || nextDays(7)[0];
  booking.time = null;
  editingCustomer = false;
  lastBooking = null;
  /* Service already chosen from the detail page → start at Barber. */
  sheetStep = serviceId ? 2 : 1;
  openSheet();
}

let sheetCloseTimer = null;
function openSheet() {
  cancelAdvance();
  clearTimeout(slotTimer);
  clearTimeout(sheetCloseTimer);
  $('sheetBackdrop').classList.remove('is-closing');
  const s = findStudio(booking.studioId);
  $('sheetStudio').textContent = `${s.name} · ${s.area}`;
  returnFocus = document.activeElement;
  $('sheetBackdrop').hidden = false;
  document.body.classList.add('modal-open');   /* page behind cannot scroll */
  sheetOpen = true;
  renderSheet('next');
  $('sheetClose').focus();
}
function closeSheet() {
  if (!sheetOpen) return;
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
    if (step === 4 && !booking.time) return;
    goStep(step, 'next');
  }, reducedMotion() ? 0 : 220);
}

function renderSheet(direction = 'next') {
  const s = findStudio(booking.studioId);
  if (!s) return;
  const svcSel = selectedService();

  document.querySelectorAll('#sheetProgress span').forEach((seg, i) =>
    seg.classList.toggle('is-done', i < Math.min(sheetStep, 4)));
  $('sheetStepLabel').textContent = sheetStep <= 4
    ? `Step ${sheetStep} of 4 · ${STEP_LABELS[sheetStep]}`
    : STEP_LABELS[5];
  $('sheetTitle').textContent = sheetStep === 5 ? 'Booking confirmed' : 'Book a slot';

  const body = $('sheetBody');
  body.innerHTML = `<div class="sheet-step ${direction === 'prev' ? 'enter-prev' : 'enter-next'}">${stepHtml(s)}</div>`;
  body.scrollTop = 0;   /* inside the sheet only — page never moves */
  wireStep(s);

  /* Footer stays fixed in the same place for every step. */
  const foot = $('sheetFoot');
  foot.style.display = sheetStep === 5 ? 'none' : 'flex';
  $('sheetBack').style.visibility = sheetStep === 1 ? 'hidden' : 'visible';
  $('sheetTotal').innerHTML = svcSel
    ? `${esc(svcSel.name)}<strong>${inr(svcSel.price)}</strong>` : '';
  const next = $('sheetNext');
  next.textContent = sheetStep === 4 ? 'Confirm booking ✓' : 'Next →';
  next.disabled = sheetStep === 3 && (!booking.time || isClosedDay(s, booking.date));
}

function stepHtml(s) {
  if (sheetStep === 1) {
    return `<div class="option-list">${s.services.map(x => `
      <button class="option ${booking.serviceId === x.id ? 'is-selected' : ''}" data-service="${esc(x.id)}">
        <span><strong>${esc(x.name)}</strong><p>${x.duration} mins</p></span>
        <span class="opt-price">${inr(x.price)}</span>
        <span class="check-mark">✓</span>
      </button>`).join('')}</div>`;
  }
  if (sheetStep === 2) {
    const options = [{ id: 'any', name: 'Any barber', role: 'First available — fastest', rating: null }, ...s.barbers];
    return `<div class="option-list">${options.map(b => `
      <button class="option ${booking.barberId === b.id ? 'is-selected' : ''}" data-barber="${esc(b.id)}">
        <span><strong>${esc(b.name)}</strong><p>${esc(b.role)}${b.exp ? ' · ' + esc(b.exp) : ''}</p></span>
        ${b.rating ? `<span class="stars">${stars(b.rating)}</span>` : ''}
        <span class="check-mark">✓</span>
      </button>`).join('')}</div>`;
  }
  if (sheetStep === 3) {
    return `
      <div class="date-strip" id="bookingDates">${nextDays(7).map((ds, i) => {
        const d = new Date(ds + 'T00:00:00');
        const closed = isClosedDay(s, ds);
        return `<button class="date-btn ${booking.date === ds ? 'is-selected' : ''} ${closed ? 'is-closed' : ''}" data-date="${ds}"${closed ? ` aria-label="${fmtDate(ds)} — studio closed"` : ''}>
          <small>${i === 0 ? 'Today' : d.toLocaleDateString('en-IN', { weekday: 'short' })}</small>
          <strong>${d.getDate()}</strong><span>${d.toLocaleDateString('en-IN', { month: 'short' })}</span>
        </button>`;
      }).join('')}</div>
      <p class="sheet-subhead">Available slots</p>
      <div class="slot-legend"><span><i class="dot free"></i>Available</span><span><i class="dot sel"></i>Selected</span><span><i class="dot taken"></i>Booked</span></div>
      <div class="slot-grid" id="bookingSlots">${slotsHtml(s)}</div>`;
  }
  if (sheetStep === 4) {
    const svcSel = selectedService();
    const customer = getCustomer();
    const details = (customer && !editingCustomer) ? `
      <div class="saved-customer">
        <div><strong>${esc(customer.name)}</strong><p>+91 ${esc(customer.phone)}</p></div>
        <button class="btn btn-ghost btn-sm" id="editCustomer" type="button">Change</button>
      </div>` : `
      <div class="sheet-form">
        <label>Your name *<input id="custName" type="text" maxlength="60" placeholder="e.g. Arjun Kumar" autocomplete="name" value="${esc(customer ? customer.name : '')}"><small class="err" id="errName"></small></label>
        <label>Mobile number *<input id="custPhone" type="tel" inputmode="numeric" maxlength="10" placeholder="10-digit mobile" autocomplete="tel" value="${esc(customer ? customer.phone : '')}"><small class="err" id="errPhone"></small></label>
      </div>`;
    return `
      ${details}
      <div class="summary">
        <div><span>Studio</span><strong>${esc(s.name)}, ${esc(s.area)}</strong></div>
        <div><span>Service</span><strong>${esc(svcSel.name)} (${svcSel.duration} mins)</strong></div>
        <div><span>Barber</span><strong>${esc(selectedBarberName())}</strong></div>
        <div><span>When</span><strong>${fmtDate(booking.date)} · ${fmtTime(booking.time)}</strong></div>
        <div class="total"><span>Pay at studio</span><strong>${inr(svcSel.price)}</strong></div>
      </div>
      <p class="fine" style="text-align:center">No advance payment — pay at the studio.</p>`;
  }
  /* Step 5 — Done, still inside the same sheet */
  const b = lastBooking;
  return `
    <div class="success-ico">✓</div>
    <h3 class="done-title">You're booked!</h3>
    <p class="done-sub">Show this booking ID at the studio.</p>
    <div class="summary">
      <div><span>Booking ID</span><strong>${esc(b.id)}</strong></div>
      <div><span>Studio</span><strong>${esc(b.studioName)}, ${esc(b.area)}</strong></div>
      <div><span>Service</span><strong>${esc(b.serviceName)} with ${esc(b.barberName)}</strong></div>
      <div><span>When</span><strong>${fmtDate(b.date)} · ${fmtTime(b.time)}</strong></div>
      <div class="total"><span>Pay at studio</span><strong>${inr(b.price)}</strong></div>
    </div>
    <div class="btn-row">
      <button class="btn btn-gold" id="doneBookings">View my bookings</button>
      <button class="btn btn-ghost" id="doneClose">Done</button>
    </div>`;
}

function slotsHtml(s) {
  if (isClosedDay(s, booking.date))
    return `<p class="no-slots closed-day-msg">${esc(closedDayMessage(s))}</p>`;
  if (!demoMode && s.dbId && bookedCache[bookedKey(s, booking.date)] === 'loading') {
    return `<p class="no-slots">Loading available slots…</p>`;
  }
  const times = studioSlotTimes(s);
  const available = times.filter(t => !slotTaken(s.id, booking.date, t, booking.barberId) && !isPastSlot(booking.date, t));
  if (!available.length) return `<p class="no-slots">No slots left on this date — please pick another day.</p>`;
  return times.map(t => {
    const taken = slotTaken(s.id, booking.date, t, booking.barberId) || isPastSlot(booking.date, t);
    return `<button class="slot ${booking.time === t ? 'is-selected' : ''} ${taken ? 'is-taken' : ''}" data-time="${t}" ${taken ? 'disabled' : ''}>${fmtTime(t)}</button>`;
  }).join('');
}

function wireStep(s) {
  const body = $('sheetBody');
  if (sheetStep === 1) {
    body.querySelectorAll('[data-service]').forEach(btn =>
      btn.addEventListener('click', () => {
        booking.serviceId = btn.dataset.service;
        body.querySelectorAll('[data-service]').forEach(b => b.classList.toggle('is-selected', b === btn));
        autoAdvance(2);
      }));
  }
  if (sheetStep === 2) {
    body.querySelectorAll('[data-barber]').forEach(btn =>
      btn.addEventListener('click', () => {
        booking.barberId = btn.dataset.barber;
        booking.time = null;
        body.querySelectorAll('[data-barber]').forEach(b => b.classList.toggle('is-selected', b === btn));
        autoAdvance(3);
      }));
  }
  if (sheetStep === 3) {
    /* Load live booked slots for this date, then refresh grid in place. */
    if (!demoMode && s.dbId && !isClosedDay(s, booking.date) && !Array.isArray(bookedCache[bookedKey(s, booking.date)])) {
      fetchBookedSlots(s, booking.date).then(() => {
        if (!sheetOpen || sheetStep !== 3) return;
        const grid = $('bookingSlots');
        if (grid) {
          grid.innerHTML = slotsHtml(s);
          grid.querySelectorAll('[data-time]:not(:disabled)').forEach(btn =>
            btn.addEventListener('click', () => {
              booking.time = btn.dataset.time;
              grid.querySelectorAll('[data-time]').forEach(b => b.classList.toggle('is-selected', b === btn));
              $('sheetNext').disabled = false;
              autoAdvance(4);
            }));
        }
      });
    }
    const wireSlots = () => {
      body.querySelectorAll('[data-time]:not(:disabled)').forEach(btn =>
        btn.addEventListener('click', () => {
          booking.time = btn.dataset.time;
          body.querySelectorAll('[data-time]').forEach(b => b.classList.toggle('is-selected', b === btn));
          $('sheetNext').disabled = false;
          autoAdvance(4);
        }));
    };
    wireSlots();
    body.querySelectorAll('[data-date]').forEach(btn =>
      btn.addEventListener('click', () => {
        if (booking.date === btn.dataset.date) return;
        cancelAdvance();   /* a slot picked just before must not auto-advance now */
        booking.date = btn.dataset.date;
        booking.time = null;
        $('sheetNext').disabled = true;
        body.querySelectorAll('[data-date]').forEach(b => b.classList.toggle('is-selected', b === btn));
        /* Slots refresh in place with a fade — nothing else moves. */
        const grid = $('bookingSlots');
        grid.classList.add('is-updating');
        clearTimeout(slotTimer);
        slotTimer = setTimeout(async () => {
          if (!sheetOpen || sheetStep !== 3) return;
          if (!isClosedDay(s, booking.date)) await fetchBookedSlots(s, booking.date);
          if (!sheetOpen || sheetStep !== 3) return;
          grid.innerHTML = slotsHtml(s);
          grid.classList.remove('is-updating');
          wireSlots();
        }, reducedMotion() ? 0 : 140);
      }));
  }
  if (sheetStep === 4) {
    const edit = $('editCustomer');
    if (edit) edit.addEventListener('click', () => { editingCustomer = true; renderSheet('next'); });
  }
  if (sheetStep === 5) {
    $('doneClose').addEventListener('click', closeSheet);
    $('doneBookings').addEventListener('click', () => { closeSheet(); showView('bookings'); });
  }
}

function sheetNextAction() {
  cancelAdvance();
  if (sheetStep < 4) {
    if (sheetStep === 3 && isClosedDay(findStudio(booking.studioId), booking.date)) { toast(closedDayMessage(findStudio(booking.studioId))); return; }
    if (sheetStep === 3 && !booking.time) { toast('Please pick a time slot'); return; }
    goStep(sheetStep + 1, 'next');
    return;
  }
  if (sheetStep === 4) confirmBooking();
}

async function confirmBooking() {
  const customer = getCustomer();
  let name, phone;
  if (customer && !editingCustomer) {
    name = customer.name;
    phone = customer.phone;
  } else {
    name = $('custName').value.trim();
    phone = $('custPhone').value.trim();
    let ok = true;
    $('errName').textContent = name.length >= 2 ? '' : 'Please enter your name';
    if (name.length < 2) ok = false;
    $('errPhone').textContent = /^[6-9]\d{9}$/.test(phone) ? '' : 'Enter a valid 10-digit mobile number';
    if (!/^[6-9]\d{9}$/.test(phone)) ok = false;
    if (!ok) return;
  }

  const s = findStudio(booking.studioId);
  if (isClosedDay(s, booking.date)) { toast(closedDayMessage(s)); booking.time = null; goStep(3, 'prev'); return; }
  const svcSel = selectedService();
  const barber = booking.barberId === 'any' ? null
    : s.barbers.find(b => b.id === booking.barberId);

  if (!demoMode && sb && s.dbId && svcSel.dbId) {
    const next = $('sheetNext');
    next.disabled = true;
    next.textContent = 'Booking…';
    const { data, error } = await sb.rpc('create_booking', {
      p_studio_id: s.dbId,
      p_service_id: svcSel.dbId,
      p_barber_id: barber ? barber.dbId : null,
      p_date: booking.date,
      p_slot: booking.time,
      p_name: name,
      p_mobile: phone
    });
    next.disabled = false;
    next.textContent = 'Confirm booking ✓';
    if (error) {
      const msg = String(error.message || '');
      if (msg.includes('slot_full')) {
        toast('Sorry, that slot was just taken. Pick another time.');
        delete bookedCache[bookedKey(s, booking.date)];
        booking.time = null;
        goStep(3, 'prev');
      } else if (msg.includes('slot_in_past')) {
        toast('That time has passed. Pick another slot.');
        booking.time = null;
        goStep(3, 'prev');
      } else if (msg.includes('studio_closed_day')) {
        toast(closedDayMessage(s));
        booking.time = null;
        goStep(3, 'prev');
      } else if (msg.includes('studio_not_bookable')) {
        toast('This studio is not taking bookings right now.');
        closeSheet();
      } else {
        toast('Booking failed — please try again.');
      }
      return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.booking_code) { toast('Booking failed — please try again.'); return; }
    const assigned = s.barbers.find(b => b.dbId === row.barber_id);
    const record = {
      id: row.booking_code, studioId: s.id, studioName: s.name, area: s.area,
      serviceId: svcSel.id, serviceName: svcSel.name, price: row.price,
      barberId: assigned ? assigned.id : booking.barberId,
      barberName: assigned ? assigned.name : selectedBarberName(),
      date: row.booking_date, time: String(row.slot_time).slice(0, 5),
      customerName: name, customerPhone: phone, status: row.status
    };
    const mine = getMyBookings().filter(b => b.code !== record.id);
    mine.unshift({ code: record.id, mobile: phone, snapshot: record });
    saveMyBookings(mine);
    saveCustomer({ name, phone });
    /* The slot is now taken for everyone — refresh the cache. */
    delete bookedCache[bookedKey(s, booking.date)];
    lastBooking = record;
    refreshBadges();
    goStep(5, 'next');
    return;
  }

  /* Demo mode fallback (backend unreachable): local booking only. */
  if (slotTaken(s.id, booking.date, booking.time, booking.barberId)) {
    toast('Sorry, that slot was just taken. Pick another time.');
    booking.time = null;
    goStep(3, 'prev');
    return;
  }
  const record = {
    id: 'HGS-' + Date.now().toString(36).toUpperCase().slice(-5) + Math.random().toString(36).slice(2, 5).toUpperCase(),
    studioId: s.id, studioName: s.name, area: s.area,
    serviceId: svcSel.id, serviceName: svcSel.name, price: svcSel.price,
    barberId: booking.barberId, barberName: selectedBarberName(),
    date: booking.date, time: booking.time,
    customerName: name, customerPhone: phone, status: 'confirmed'
  };
  const mine = getMyBookings();
  mine.unshift({ code: record.id, mobile: phone, snapshot: record, demo: true });
  saveMyBookings(mine);
  saveCustomer({ name, phone });
  lastBooking = record;
  refreshBadges();
  goStep(5, 'next');
}

/* ---------- My bookings ---------- */
function renderMyBookings() {
  const entries = getMyBookings();
  if (!entries.length) {
    $('myBookings').innerHTML = `
      <div class="empty"><div class="empty-ico">✂</div>
      <h3>No bookings yet</h3><p>Find a studio near you and book your first slot.</p>
      <button class="btn btn-gold" data-nav="home">Browse studios</button></div>`;
    bindNav($('myBookings'));
    watchReveal($('myBookings'));
    return;
  }
  $('myBookings').innerHTML = entries.map(e => {
    const b = e.snapshot || {};
    const status = safeStatus(b.status);
    const byStudio = status === 'cancelled' && b.cancelledBy === 'partner';
    const reason = status === 'cancelled' ? cancelReasonLabel(b.cancelReason) : '';
    return `
    <article class="booking-card ${status}">
      <div class="booking-head">
        <strong>${esc(b.studioName || 'Studio')} · ${esc(b.area || '')}</strong>
        <span class="status ${status}">${byStudio ? 'Cancelled by studio' : status}</span>
      </div>
      <p class="booking-meta">${esc(b.serviceName || '')} with ${esc(b.barberName || 'Any barber')}<br>
      ${b.date ? fmtDate(b.date) : ''} · ${fmtTime(b.time)} · ${inr(b.price || 0)} · Booking ID ${esc(e.code)}</p>
      ${reason ? `<p class="cancel-reason">${byStudio ? 'Studio said: ' : 'Reason: '}${esc(reason)}</p>` : ''}
      ${status === 'confirmed' ? `<div class="booking-actions">
        <button class="btn btn-danger btn-sm" data-cancel="${esc(e.code)}">Cancel booking</button>
        ${b.studioId ? `<button class="btn btn-ghost btn-sm" data-rebook="${esc(b.studioId)}">Book again</button>` : ''}
      </div>` : (status === 'cancelled' && b.studioId ? `<div class="booking-actions">
        <button class="btn btn-ghost btn-sm" data-rebook="${esc(b.studioId)}">Book again</button>
      </div>` : '')}
    </article>`;
  }).join('');
  $('myBookings').querySelectorAll('[data-cancel]').forEach(btn =>
    btn.addEventListener('click', () => cancelBooking(btn.dataset.cancel, btn)));
  $('myBookings').querySelectorAll('[data-rebook]').forEach(btn =>
    btn.addEventListener('click', () => startBooking(btn.dataset.rebook)));
  watchReveal($('myBookings'));
  refreshMyBookings(entries);
}

/* Refresh each booking's real status from the backend (code+mobile). */
async function refreshMyBookings(entries) {
  if (!sb || demoMode) return;
  let changed = false;
  for (const e of entries) {
    if (e.demo) continue;
    const { data, error } = await sb.rpc('get_my_booking', { p_code: e.code, p_mobile: e.mobile });
    const row = Array.isArray(data) ? data[0] : data;
    if (!error && row && e.snapshot) {
      /* cancel_reason / cancelled_by may not exist yet — guard both. */
      const next = {
        status: row.status,
        cancelReason: row.cancel_reason || null,
        cancelledBy: row.cancelled_by || null
      };
      if (next.status !== e.snapshot.status ||
          next.cancelReason !== (e.snapshot.cancelReason || null) ||
          next.cancelledBy !== (e.snapshot.cancelledBy || null)) {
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
  const entries = getMyBookings();
  const entry = entries.find(e => e.code === code);
  if (!entry) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Cancelling…'; }
  if (!entry.demo && sb && !demoMode) {
    const { error } = await sb.rpc('cancel_my_booking', { p_code: code, p_mobile: entry.mobile });
    if (error) {
      toast('Could not cancel — the slot may have already started.');
      if (btn) { btn.disabled = false; btn.textContent = 'Cancel booking'; }
      return;
    }
    const studio = entry.snapshot && findStudio(entry.snapshot.studioId);
    if (studio) delete bookedCache[bookedKey(studio, entry.snapshot.date)];
  }
  entry.snapshot = { ...(entry.snapshot || {}), status: 'cancelled' };
  saveMyBookings(entries);
  toast('Booking cancelled. The slot is free again.');
  renderMyBookings();      /* in place — no scroll change */
  refreshBadges();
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

let inited = false;
function init() {
  if (inited) return;
  inited = true;
  $('year').textContent = new Date().getFullYear();
  bindNav();
  watchHeaderShadow();
  if (sb) {
    showStudioSkeletons();   /* shimmer placeholders, replaced by live studios */
  } else {
    renderAreaChips();
    renderStudios(true);     /* demo data first paint */
  }
  watchReveal(document);
  refreshBadges();
  loadStudios();

  $('hamburger').addEventListener('click', () => {
    const nav = $('mobileNav');
    nav.hidden = !nav.hidden;
    $('hamburger').setAttribute('aria-expanded', String(!nav.hidden));
  });

  /* Filtering updates the grid in place — the page never moves. */
  $('searchInput').addEventListener('input', (e) => { filters.query = e.target.value; syncSearchClear(); renderStudios(); });
  $('searchClear').addEventListener('click', () => {
    filters.query = '';
    $('searchInput').value = '';
    syncSearchClear();
    renderStudios();
    $('searchInput').focus();
  });
  $('ratingFilter').addEventListener('change', (e) => { filters.rating = Number(e.target.value); renderStudios(); });
  $('priceFilter').addEventListener('change', (e) => { filters.price = Number(e.target.value); renderStudios(); });
  $('openFilter').addEventListener('change', (e) => { filters.openNow = e.target.checked; renderStudios(); });
  $('sortSelect').addEventListener('change', (e) => { filters.sort = e.target.value; renderStudios(); });
  $('clearFilters').addEventListener('click', clearAllFilters);
  $('emptyClear').addEventListener('click', clearAllFilters);
  $('filtersToggle').addEventListener('click', () => {
    const panel = $('filtersPanel');
    panel.hidden = !panel.hidden;
    $('filtersToggle').setAttribute('aria-expanded', String(!panel.hidden));
  });

  /* Booking sheet controls */
  $('sheetClose').addEventListener('click', closeSheet);
  $('sheetBack').addEventListener('click', () => { cancelAdvance(); if (sheetStep > 1) goStep(sheetStep - 1, 'prev'); });
  $('sheetNext').addEventListener('click', sheetNextAction);
  $('sheetBackdrop').addEventListener('click', (e) => { if (e.target === $('sheetBackdrop')) closeSheet(); });
  document.addEventListener('keydown', (e) => {
    if (!sheetOpen) return;
    if (e.key === 'Escape') closeSheet();
    if (e.key === 'Tab') {
      /* Keep keyboard focus inside the open sheet. */
      const focusable = [...$('sheetBackdrop').querySelectorAll('button:not(:disabled), input, select, a[href]')]
        .filter(el => el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

}

document.addEventListener('DOMContentLoaded', init);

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
      && !/crios|fxios/i.test(navigator.userAgent);
    if (isIos && iosHint) iosHint.hidden = false;
    if (!banner) return;
    let dismissed = false;
    try { dismissed = localStorage.getItem('hg-install-dismissed') === '1'; } catch (e) { /* private mode */ }
    let deferredPrompt = null;
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredPrompt = event;
      if (!dismissed) banner.hidden = false;
    });
    window.addEventListener('appinstalled', () => { banner.hidden = true; deferredPrompt = null; });
    const installBtn = document.getElementById('installBtn');
    if (installBtn) installBtn.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      try { await deferredPrompt.userChoice; } catch (e) { /* ignore */ }
      deferredPrompt = null;
      banner.hidden = true;
    });
    const dismissBtn = document.getElementById('installDismiss');
    if (dismissBtn) dismissBtn.addEventListener('click', () => {
      banner.hidden = true;
      try { localStorage.setItem('hg-install-dismissed', '1'); } catch (e) { /* ignore */ }
    });
  } catch (e) { /* PWA is progressive enhancement only */ }
})();
