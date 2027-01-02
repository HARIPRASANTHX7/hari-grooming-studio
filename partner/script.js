'use strict';
/* Partner app-open splash: markup inline in index.html (first paint,
   pure black like the native launch screen), 1024px master logo,
   once per session, tap to skip. splash-boot.js hides it before
   paint when already seen / reduced motion. */
(function partnerSplash() {
  try {
    const el = document.getElementById('appSplash');
    if (!el) return;
    if (document.documentElement.classList.contains('splash-off') ||
        (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
        sessionStorage.getItem('hgp_partner_splash') === '1') { el.remove(); return; }
    sessionStorage.setItem('hgp_partner_splash', '1');
    let done = false;
    const leave = (instant) => {
      if (done) return; done = true;
      window.removeEventListener('keydown', onKey, true);
      if (instant) { el.remove(); return; }
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 480);
    };
    const onKey = () => leave(true);
    el.addEventListener('pointerdown', () => leave(true));
    window.addEventListener('keydown', onKey, true);
    setTimeout(() => leave(false), 1800);
  } catch (e) { /* splash is decoration */ }
})();
/* =========================================================
  MUDIZO PARTNER — PARTNER site (live Supabase backend)
  Studio owners + Mudizo admin only. Login = Google (primary) or email magic link via
  Supabase Auth (free plan sends a link, not a code; mobile OTP
  later — SMS costs money).
  Dashboard/admin read & write the real database; RLS in
  supabase/schema.sql decides who can see/change what.
  Admin tab appears only when profiles.role = 'admin'.

  Upgrade round: full registration (photos, services, barbers,
  timings, location), dashboard edit + photo manager, partner
  booking cancel (max 3/day), account delete, Marketplace-style admin.
  New backend pieces (pincode/maps_url/lat/lng/weekly_off columns,
  cancel/delete/admin RPCs, studio-photos bucket) come from a
  migration that may not be run yet — every new feature degrades
  with a friendly message instead of crashing, and registration /
  dashboard save retry without the new columns so nothing breaks.
========================================================= */

const IMG = (id, w = 1200) => `https://images.unsplash.com/photo-${id}?q=85&w=${w}&auto=format&fit=crop`;
const DEFAULT_PHOTO = IMG('1585747860715-2ba37e788b70');
const imgAt = (url, w) => { try { const u = new URL(url); if (u.hostname !== 'images.unsplash.com') return url; u.searchParams.set('w', w); u.searchParams.set('q', '88'); u.searchParams.set('auto', 'format'); u.searchParams.set('fit', 'crop'); return u.href; } catch (e) { return url; } };
const imgSrcset = (url, widths) => widths.map(w => `${imgAt(url, w)} ${w}w`).join(', ');
const MIGRATION_MSG = 'This feature needs the latest update — please ask the Mudizo team to run the upgrade, then try again.';
const NEW_STUDIO_COLS = ['pincode', 'maps_url', 'latitude', 'longitude', 'weekly_off', 'break_start', 'break_end'];
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const CANCEL_REASONS = {
  shop_closed: 'Shop closed',
  barber_unavailable: 'Barber unavailable',
  customer_request: 'Customer requested',
  other: 'Other'
};

const sb = (window.HGP_SUPABASE && window.supabase)
 ? window.supabase.createClient(window.HGP_SUPABASE.url, window.HGP_SUPABASE.publishableKey, {
  auth: { detectSessionInUrl: true } /* pick up the auth session from the redirect URL */
  })
  : null;

let currentUser = null; // Supabase auth user
let currentProfile = null; // profiles row (role: customer|partner|admin)
let loginEmailAddress = '';
let myStudios = []; // studios owned by currentUser
let myServices = {}; // studio_id -> services[]
let myBarbers = {}; // studio_id -> barbers[]
let myBookings = []; // bookings for own studios
let adminData = null; // {studios, pending, bookings, services, barbers} when admin
let adminFilter = 'pending'; // default: pending first (falls back to All when none)
let adminFilterChosen = false; // true once admin taps a chip / stat card
let adminSearch = ''; // admin shop search text (kept across re-renders)
let adminTab = 'shops'; // shops | bookings | feedback | blocked
/* Admin workspaces group the existing tabs (no tab is duplicated):
   Overview = bookings + feedback, Shops = shops,
   People = customers + blocked + reviews + admins (super only),
   Reports = report + audit. Stats above stay the overview summary. */
const ADMIN_WORKSPACES = {
  overview: ['bookings', 'feedback'],
  shops: ['shops'],
  people: ['customers', 'blocked', 'reviews', 'admins'],
  reports: ['report', 'audit']
};
const adminWorkspaceOf = (tab) =>
  Object.keys(ADMIN_WORKSPACES).find(w => ADMIN_WORKSPACES[w].includes(tab)) || 'shops';
/* Show only the current workspace's tabs; Admins stays super-only. */
function syncAdminWorkspaceTabs() {
  const ws = adminWorkspaceOf(adminTab);
  document.querySelectorAll('[data-admin-workspace-btn]').forEach(btn => {
    const active = btn.dataset.adminWorkspaceBtn === ws;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  let visibleTabs = 0;
  document.querySelectorAll('[data-admin-tab]').forEach(btn => {
    btn.hidden = btn.dataset.adminWorkspace !== ws
      || (btn.dataset.adminTab === 'admins' && !isSuperAdmin());
    if (!btn.hidden) visibleTabs++;
  });
  const tabsBar = document.querySelector('.admin-tabs');
  if (tabsBar) tabsBar.hidden = visibleTabs < 2;
}
let adminFeedbackFilter = 'all'; // all | new | seen | resolved
let adminBookingFilter = 'today'; // today|upcoming|completed|cancelled|no_show|all
let adminBookingSearch = ''; // admin booking search text
let adminRefreshing = false; // auto-refresh guard
let adminCustomerSearch = '';
const calendarWeekOffset = {}; // studioId -> weeks from current week
let dataLoaded = false; // true once loadMyData finished (skeleton until then)
let regPhotos = []; // [{file, url}] picked at registration, uploaded on submit
let regLatLng = null; // {lat, lng} from "use my current location"
let partnerDayFilter = {}; // studio_id -> today|tomorrow|upcoming|past
let myHolidays = []; // studio_holidays rows for own studios
let myReviews = []; // reviews for own studios (reply)
let partnerBarberFilter = {}; // studio_id -> barber name|'all'
let partnerGroup = 'today'; // today|schedule|studio|insights|settings
let studioPanel = null; // services|barbers|details|hours|poster|null
let myCustomers = {}; // studio_id -> partner_customer_list rows
let customerSearch = {}; // studio_id -> search text
let knownBookingIds = null; // for new-booking alert (null = first load)
let newBookingBadge = 0;
let bookingStatusFeed = []; // booking_status_feed rows (customer + partner updates)
let bookingStatusFeedMissing = false; // RPC not live yet — cards still work
let lastDelayResult = {}; // studio_id -> {text} last "delay next slot" result
let pushAlertsEnabled = false;
let waitlistAlerts = []; // slot-opened prompts, no customer identity // push subscription saved on this device
let adminReportDate = null; // IST date string
let adminReport = null; // admin_daily_report jsonb
let adminTopStudios = null; // admin_top_studios rows
let adminReportMissing = false;

/* ---------- Utils ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeImg = (u, fb) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:'? x.href : fb; } catch (e) { return fb; } };
const safeHttps = (u) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:'? x.href : ''; } catch (e) { return ''; } };
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isAdmin = () =>!!(currentProfile && (currentProfile.role === 'admin' || currentProfile.role === 'super_admin'));
const isSuperAdmin = () =>!!(currentProfile && currentProfile.role === 'super_admin');
const digits10 = (s) => String(s || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').slice(-10);
const cap = (s) => s? s.charAt(0).toUpperCase() + s.slice(1) : '';
/* In-app only contact: free text must not carry a phone number,
  WhatsApp/social link or email (server blocks it too). */
const hasContactInfo = (t) =>!!t && (
  /(wa\.me|whatsapp\.com|api\.whatsapp|tel:|t\.me\/|instagram\.com|facebook\.com)/i.test(t)
  || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(t)
  || /(^|[^0-9])(\+?91[\s.\-]?)?[6-9]([\s.\-]?[0-9]){9}([^0-9]|$)/.test(t));
const CONTACT_MSG = 'Please do not add phone numbers or contact links — all communication stays inside the app.';
/* RPC booking rows are flat; map to the nested shape the cards
  already use. Partner rows never contain a mobile number. */
function mapBookingRow(r) {
  return {
 ...r,
  services: r.service_name? { name: r.service_name } : (r.services || null),
  barbers: r.barber_name? { name: r.barber_name } : (r.barbers || null),
  studios: r.studio_name? { name: r.studio_name, area: r.studio_area || '' } : (r.studios || null)
  };
}
function fmtTime(t) {
  if (!t) return '';
  const [h, m] = String(t).split(':').map(Number);
  const d = new Date(); d.setHours(h, m || 0);
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
}
function fmtDate(ds) {
  if (!ds) return '';
  return new Date(ds + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
/* Multi-service booking display: names snapshot + total duration
  + end time. Falls back to the primary service for bookings
  made before the multi-service migration. */
function bookingServiceNames(b) {
  if (b._services && b._services.length)
  return b._services.map(x => x.service_name).join(' + ');
  return b.service_names || (b.services? b.services.name : 'Service');
}
function bookingDuration(b) {
  if (b.total_duration_min) return Number(b.total_duration_min);
  if (b._services && b._services.length)
  return b._services.reduce((sum, x) => sum + (Number(x.duration_min) || 0), 0);
  const pools = [
 ...Object.values(myServices || {}).flat(),
 ...Object.values((adminData && adminData.services) || {}).flat()
  ];
  const svc = pools.find(x => x.id === b.service_id);
  return svc? Number(svc.duration_min) || 30 : 30;
}
function bookingTimeRange(b) {
  if (!b.slot_time) return '';
  const [h, m] = String(b.slot_time).split(':').map(Number);
  const end = h * 60 + (m || 0) + bookingDuration(b);
  const endStr = `${String(Math.floor(end / 60) % 24).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
  return `${fmtTime(b.slot_time)} – ${fmtTime(endStr)} (${bookingDuration(b)} mins)`;
}
function bookingServicesDetailHtml(b) {
  if (!b._services || b._services.length < 2) return '';
  return `<p class="booking-services-detail">${b._services.map(x =>
  `• ${esc(x.service_name)} — ${Number(x.duration_min) || 0} mins · ${inr(x.price)}`
  ).join('<br>')}</p>`;
}
/* Attach booking_services snapshots to booking rows. Missing
  table (migration not run) is fine — display falls back. */
async function attachBookingServices(rows) {
  if (!sb ||!rows ||!rows.length) return rows;
  try {
  const { data, error } = await sb.from('booking_services')
 .select('booking_id, service_name, price, duration_min, sort_order')
 .in('booking_id', rows.map(r => r.id))
 .order('sort_order');
  if (error ||!data) return rows;
  const byBooking = {};
  data.forEach(x => { (byBooking[x.booking_id] = byBooking[x.booking_id] || []).push(x); });
  rows.forEach(r => { r._services = byBooking[r.id] || null; });
  } catch (e) { /* pre-migration: names snapshot still shows */ }
  return rows;
}
function localToday() {
  const d = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/* IST calendar date (YYYY-MM-DD) for a timestamp — cancel limit is per IST day. */
function istDateStr(when) {
  try {
  return new Date(when).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  } catch (e) { return localToday(); }
}
/* Earnings/counts: a quick walk-in BLOCK is a zero-price slot
   holder, not a customer or income — never count it. Dedupe by
   booking id so a row can never be counted twice. */
function isWalkInBlock(b) {
  return !!b && b.is_walk_in && !(Number(b.price) > 0) &&
    (b.customer_name === 'Walk-in block' || b.service_names === 'Walk-in block');
}
function countableBookings(rows) {
  const seen = new Set();
  return (rows || []).filter(b => {
    if (!b || isWalkInBlock(b)) return false;
    if (b.id) { if (seen.has(b.id)) return false; seen.add(b.id); }
    return true;
  });
}
/* Value from the booking_services price snapshot when present,
   so a later service-price edit never changes past earnings.
   Falls back to the booking total snapshot (walk-ins / legacy). */
const bookingValue = (rows) =>
  countableBookings(rows).reduce((sum, b) => {
    const snap = (b._services && b._services.length)
      ? b._services.reduce((s, x) => s + (Number(x.price) || 0), 0) : null;
    return sum + (snap !== null ? snap : (Number(b.price) || 0));
  }, 0);
function hoursLabel(open, close, weeklyOff) {
  const base = `${fmtTime(open)} – ${fmtTime(close)}`;
  return (weeklyOff? `${base} · ${cap(weeklyOff)} off` : `${base} · All days`).slice(0, 60);
}
function studioStatus(s) {
  if (s.status === 'approved') return { label: s.is_open? 'Live' : 'Closed by you', cls: s.is_open? 'live' : 'cancelled' };
  if (s.status === 'pending') return { label: 'Pending approval', cls: 'pending' };
  if (s.status === 'suspended') return { label: 'Suspended', cls: 'suspended' };
  return { label: 'Rejected', cls: 'cancelled' };
}
let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
}
/* Toast with a 5-second Undo action (delay / quick block). */
function toastUndo(msg, onUndo) {
  const el = $('toast');
  el.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = msg + ' ';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-undo';
  btn.textContent = 'Undo';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    clearTimeout(toastTimer);
    el.hidden = true;
    try { await onUndo(); } catch (e) { toast('Undo failed — please check the booking.'); }
  });
  el.appendChild(span); el.appendChild(btn);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

const demoBadge = (s) => s && s.is_demo === true
  ? '<span class="demo-badge" title="Demo studio — for testing">DEMO</span>' : '';

/* ---------- Migration-missing friendly handling ---------- */
function isMissingBackend(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '');
  return ['PGRST202', 'PGRST204', '42883', '42703'].includes(code)
  || /does not exist|schema cache|could not find.*(function|column)|function.* not found/i.test(msg);
}
function stripNewCols(obj) {
  const out = {...obj };
  NEW_STUDIO_COLS.forEach(k => { delete out[k]; });
  return out;
}
/* Insert a studio; pre-migration the new columns do not exist yet,
  so retry once with only the old columns — registration never breaks. */
async function insertStudio(payload) {
  let res = await sb.from('studios').insert(payload).select('id, name, area, status').single();
  if (res.error && isMissingBackend(res.error)) {
  res = await sb.from('studios').insert(stripNewCols(payload)).select('id, name, area, status').single();
  if (!res.error) return { studio: res.data, degraded: true };
  }
  if (res.error) throw res.error;
  return { studio: res.data, degraded: false };
}
/* Same idea for dashboard edit save. Also: owner_name may not be in
  the column-level UPDATE grant yet — retry without it and say so. */
async function updateStudio(studioId, patch) {
  let current = {...patch };
  let degraded = false;
  let ownerSkipped = false;
  for (let attempt = 0; attempt < 3; attempt++) {
  const { error } = await sb.from('studios').update(current).eq('id', studioId);
  if (!error) return { degraded, ownerSkipped };
  if (isMissingBackend(error) && NEW_STUDIO_COLS.some(k => k in current)) {
  current = stripNewCols(current); degraded = true; continue;
  }
  if (/permission|denied|42501/i.test(String(error.message || '') + (error.code || ''))
  && 'owner_name' in current) {
  delete current.owner_name; ownerSkipped = true; continue;
  }
  throw error;
  }
  throw new Error('update_failed');
}

/* ---------- Mobile back-button / history layers ----------
  Every open layer (view, studio, booking step, assistant,
  feedback, menu) pushes one history entry, so Android/PWA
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
  if (count <= 0) { if (after) after(); return; }
  navPendingAfter = after || null;
  navUnwindTarget = navStack.length - count;
  history.go(-count);
}
function navCloseType(type, after) {
  for (let i = navStack.length - 1; i >= 0; i--) {
    if (navStack[i].type === type) { navUnwind(navStack.length - i, after); return true; }
  }
  if (after) after();
  return false;
}
function navReplaceUrl(url) {
  try {
    history.replaceState({ mudizoDepth: navStack.length }, '', url);
  } catch (e) { /* ignore */ }
}

/* ---------- Modal (cancel booking / admin detail / admin edit) ---------- */
function modalIsOpen() { return !!$('modalRoot').innerHTML; }
function openModal(html, wide) {
  const wasOpen = modalIsOpen();
  if (wasOpen) closeModalInternal(); /* replace content, keep one layer */
  const root = $('modalRoot');
  root.innerHTML = `<div class="modal-backdrop" id="modalBackdrop">
  <div class="modal-card${wide? ' wide' : ''}" role="dialog" aria-modal="true">${html}</div></div>`;
  document.body.classList.add('modal-open');
  $('modalBackdrop').addEventListener('click', (ev) => {
  if (ev.target.id === 'modalBackdrop') closeModal();
  });
  root.querySelectorAll('[data-close-modal]').forEach(b =>
  b.addEventListener('click', closeModal));
  if (!wasOpen && !navRestoring && !navHas('modal')) {
    navPush('modal', () => closeModalInternal());
  }
  const first = root.querySelector('input,select,textarea,button:not([data-close-modal])');
  if (first) first.focus();
}
function closeModal(after) {
  if (!navRestoring && navHas('modal')) { navCloseType('modal', after); return; }
  closeModalInternal();
  if (after) after();
}
function closeModalInternal() {
  $('modalRoot').innerHTML = '';
  document.body.classList.remove('modal-open');
}
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeModal(); });

/* ---------- Photos: compress in browser, upload to studio-photos ---------- */
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
function validPhotoFile(f) {
  return f && ['image/jpeg', 'image/png', 'image/webp'].includes(f.type) &&
    f.size > 0 && f.size <= MAX_PHOTO_BYTES;
}
async function compressImage(file) {
  try {
  let bitmap;
  if (window.createImageBitmap) {
  bitmap = await createImageBitmap(file);
  } else {
  bitmap = await new Promise((resolve, reject) => {
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
  img.onerror = reject;
  img.src = url;
  });
  }
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  if (bitmap.close) bitmap.close();
  const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.85));
  return blob; /* null = reject; never upload an unvalidated original */
  } catch (e) {
  return null;
  }
}
/* Upload path MUST be <auth.uid()>/<filename> (storage policy). */
async function uploadPhotos(files) {
  const urls = [];
  let failed = 0;
  for (const file of files) {
  try {
  if (!validPhotoFile(file)) { failed++; continue; }
  const blob = await compressImage(file);
  if (!blob) { failed++; continue; }
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}.jpg`;
  const path = `${currentUser.id}/${name}`;
  const { error } = await sb.storage.from('studio-photos')
 .upload(path, blob, { contentType: 'image/jpeg' });
  if (error) throw error;
  const { data } = sb.storage.from('studio-photos').getPublicUrl(path);
  if (data && data.publicUrl) urls.push(data.publicUrl); else failed++;
  } catch (e) { failed++; }
  }
  return { urls, failed };
}

/* ---------- "Use my current location" ---------- */
function useMyLocation(btn, statusEl, onDone) {
  if (!navigator.geolocation) {
  statusEl.textContent = 'Location is not available on this device — you can skip it.';
  return;
  }
  const done = busy(btn, 'Finding location…');
  navigator.geolocation.getCurrentPosition(
  (pos) => {
  done();
  const lat = Number(pos.coords.latitude.toFixed(6));
  const lng = Number(pos.coords.longitude.toFixed(6));
  statusEl.textContent = `✓ Location saved (${lat}, ${lng})`;
  onDone(lat, lng);
  },
  () => {
  done();
  statusEl.textContent = 'Location permission denied — no problem, you can skip it or allow location and try again.';
  },
  { timeout: 12000, maximumAge: 60000 }
  );
}

/* ---------- Shared studio field validation ----------
  values keys: name, owner_name, area, city, address, pincode,
  phone (10 digits), whatsapp (10 digits), about, maps_url,
  open_time, close_time, weekly_off, latitude, longitude (strings).
  Returns {field: message} — empty object means valid. */
function validateStudio(v, opts = {}) {
  const e = {};
  if (!(v.name.length >= 3 && v.name.length <= 80)) e.name = 'Enter studio name (max 80 letters)';
  if (!(v.owner_name.length >= 2 && v.owner_name.length <= 60)) e.owner_name = 'Enter owner name (max 60 letters)';
  if (!(v.area.length >= 3 && v.area.length <= 60)) e.area = 'Enter area (max 60 letters)';
  if (!(v.city.length >= 2 && v.city.length <= 60)) e.city = 'Enter city';
  if (!(v.address.length >= 10 && v.address.length <= 200)) e.address = 'Enter the address (max 200 letters)';
  if (opts.requirePincode || v.pincode) {
  if (!/^[1-9]\d{5}$/.test(v.pincode)) e.pincode = 'Enter a valid 6-digit pincode';
  }
  if (!/^[6-9]\d{9}$/.test(v.phone)) e.phone = 'Enter a valid 10-digit mobile';
  if (!/^[6-9]\d{9}$/.test(v.whatsapp)) e.whatsapp = 'Enter a valid 10-digit WhatsApp number';
  if (v.about.length > 500) e.about = 'About must be within 500 letters';
  if (hasContactInfo([v.name, v.about, v.address, v.offer_text || ''].join(' ')))
  e.about = 'Do not add phone numbers or contact links — customers contact you only through the app.';
  if (v.maps_url &&!safeHttps(v.maps_url)) e.maps_url = 'Paste a valid https:// Google Maps link';
  if (!v.open_time) e.open_time = 'Pick opening time';
  if (!v.close_time) e.close_time = 'Pick closing time';
  if (v.open_time && v.close_time && v.close_time <= v.open_time) {
  e.close_time = 'Closing time must be after opening time';
  }
  if (v.weekly_off &&!WEEKDAYS.includes(v.weekly_off)) e.weekly_off = 'Pick a valid day';
  if ('break_start' in v || 'break_end' in v) {
  const bs = v.break_start || '', be = v.break_end || '';
  if ((bs && !be) || (!bs && be)) e.break_start = 'Set both break start and end, or leave both empty';
  else if (bs && be) {
  if (be <= bs) e.break_end = 'Break must end after it starts';
  else if (v.open_time && bs < v.open_time) e.break_start = 'Break cannot start before opening time';
  else if (v.close_time && be > v.close_time) e.break_end = 'Break cannot end after closing time';
  }
  }
  if (v.latitude!== '' && v.latitude!= null) {
  const lat = Number(v.latitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) e.latitude = 'Latitude looks wrong';
  }
  if (v.longitude!== '' && v.longitude!= null) {
  const lng = Number(v.longitude);
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) e.longitude = 'Longitude looks wrong';
  }
  return e;
}
/* Turn validated values into a studios row/patch. */
function studioPatch(v) {
  return {
  name: v.name,
  owner_name: v.owner_name,
  area: v.area.split(',')[0].trim(),
  city: v.city,
  address: v.address,
  pincode: v.pincode || null,
  phone: '+91 ' + v.phone,
  whatsapp: '+91 ' + v.whatsapp,
  about: v.about || null,
  maps_url: v.maps_url || null,
  latitude: v.latitude === '' || v.latitude == null? null : Number(v.latitude),
  longitude: v.longitude === '' || v.longitude == null? null : Number(v.longitude),
  open_time: v.open_time,
  close_time: v.close_time,
  weekly_off: v.weekly_off || null,
  hours_label: hoursLabel(v.open_time, v.close_time, v.weekly_off),
  ...(('break_start' in v || 'break_end' in v)
    ? { break_start: v.break_start || null, break_end: v.break_end || null } : {})
  };
}
function weeklyOffOptions(selected) {
  return `<option value="">No weekly off (open all days)</option>` +
  WEEKDAYS.map(d => `<option value="${d}"${d === selected? ' selected' : ''}>${cap(d)}</option>`).join('');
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
  const onScroll = () => h.classList.toggle('is-scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}

function busy(btn, label) {
  if (!btn) return () => {};
  if (btn.disabled || btn.dataset.busy) return () => {}; /* double-tap guard */
  btn.dataset.busy = '1';
  const old = btn.innerHTML; /* keep icons (e.g. Google "G") intact */
  btn.disabled = true;
  btn.textContent = label;
  return () => { btn.disabled = false; delete btn.dataset.busy; btn.innerHTML = old; };
}

/* ---------- View switching (in place, animated, no scroll jumping) ---------- */
const VIEWS = ['landing', 'dashboard', 'admin', 'about'];
let currentView = 'landing';
function closeMenuInternal() {}
function showViewInternal(name, restoreScroll) {
  currentView = name;
  VIEWS.forEach(v => $('view-' + v).classList.toggle('is-active', v === name));
  document.querySelectorAll('.nav-link[data-nav]').forEach(b =>
  b.classList.toggle('is-active', b.dataset.nav === name));
  closeMenuInternal();
  if (restoreScroll != null) window.scrollTo({ top: restoreScroll, behavior: 'auto' });
  else if (window.scrollY > 10) window.scrollTo({ top: 0, behavior: reducedMotion()? 'auto' : 'smooth' });
  if (name === 'dashboard') renderDashboard();
  if (name === 'admin') renderAdmin();
  refreshChrome();
}
function showView(name, opts = {}) {
  if ((name === 'dashboard' || name === 'admin') &&!currentUser) {
  toast('Please login first');
  name = 'landing';
  }
  if (name === 'admin' && currentUser &&!isAdmin()) {
  toast('Admin access only');
  name = 'dashboard';
  }
  /* Admin accounts have no studio: no partner dashboard. */
  if (name === 'dashboard' && currentUser && isAdmin()) name = 'admin';
  if (navRestoring || opts.noPush || opts.root) {
    if (opts.root) {
      /* Login/logout landing view is the new root: Back exits. */
      navStack.length = 0;
      try { history.replaceState({ mudizoDepth: 0 }, '', window.location.href); } catch (e) { /* ignore */ }
    }
    showViewInternal(name, opts.restoreScroll);
    return;
  }
  if (navHas('menu')) { navCloseType('menu', () => showView(name, opts)); return; }
  if (name === currentView) { closeMenuInternal(); return; }
  const prev = currentView;
  const prevScroll = window.scrollY;
  navPush('view', () => showViewInternal(prev, prevScroll));
  showViewInternal(name);
}
function refreshChrome() {
  const loggedIn =!!currentUser;
  $('partnerNav').hidden =!loggedIn;
  document.querySelectorAll('.admin-only').forEach(el => { el.hidden =!isAdmin(); });
  document.querySelectorAll('.super-only').forEach(el => { el.hidden =!isSuperAdmin(); });
  syncAdminWorkspaceTabs();
  document.querySelectorAll('.partner-only').forEach(el => { el.hidden = isAdmin(); });
  const regTab = $('tabRegister');
  if (regTab) regTab.hidden = isAdmin();
  const pending = (adminData? adminData.pending.length : 0)
    + (isSuperAdmin() && adminData
      ? (adminData.deleteRequests || []).filter(r => r.status === 'pending').length : 0);
  $('pendingCount').hidden = pending === 0;
  $('pendingCount').textContent = pending;
  syncPartnerChrome();
}

/* ---------- Auth: Google first, email magic link as fallback ----------
  Google = one tap, no email rate limit. Email fallback: Supabase
  Free plan cannot edit email templates and the default email
  contains only a sign-in LINK (no 6-digit code), so that login
  is: enter email -> click the link in the email -> back here.
  Both return to this page; supabase-js reads the session from
  the redirect URL (detectSessionInUrl). */
let currentAuthTab = 'login';

/* Header chrome: accepting toggle (online chairs), bell, help,
   profile. One entry point each — settings stay in Settings tab. */
function allMyBarbers() {
  return myStudios.flatMap(st => (myBarbers[st.id] || []).map(b => ({ ...b, studioId: st.id })));
}
function syncPartnerChrome() {
  const wrap = $('partnerChrome'); if (!wrap) return;
  const show = !!currentUser && !isAdmin();
  wrap.hidden = !show;
  document.body.classList.toggle('has-chrome', show);
  if (!show) return;
  const barbers = allMyBarbers();
  const accepting = barbers.some(b => b.online_enabled !== false);
  const tgl = $('acceptToggle');
  tgl.setAttribute('aria-checked', String(accepting));
  tgl.classList.toggle('is-on', accepting);
  tgl.disabled = !barbers.length;
  $('acceptLabel').textContent = !barbers.length ? 'No barber' : accepting ? 'Online' : 'Offline';
  tgl.title = accepting ? 'Accepting online bookings — tap to go offline'
    : 'Not accepting online bookings — tap to go online';
  const badge = $('chromeBellBadge');
  badge.hidden = !newBookingBadge;
  badge.textContent = newBookingBadge > 9 ? '9+' : newBookingBadge;
  const name = (currentProfile && currentProfile.name) || (currentUser && currentUser.email) || 'M';
  $('chromeInitial').textContent = String(name).trim().charAt(0).toUpperCase() || 'M';
}
function goPartnerGroup(group) {
  partnerGroup = group; studioPanel = null;
  if (currentView !== 'dashboard') showView('dashboard');
  else { renderDashboard(); window.scrollTo({ top: 0, behavior: 'auto' }); }
}
async function toggleAccepting(btn) {
  const barbers = allMyBarbers();
  if (!barbers.length) { toast('Add a barber first — Studio → Barbers.'); return; }
  const accepting = barbers.some(b => b.online_enabled !== false);
  const next = !accepting;
  if (!window.confirm(next
    ? 'Go online?\n\nAll chairs will accept online bookings again.'
    : 'Go offline?\n\nCustomers cannot book online until you go online again. Walk-ins still work, and existing bookings stay.')) return;
  btn.disabled = true;
  const prevStates = barbers.map(b => ({ id: b.id, studioId: b.studioId, on: b.online_enabled !== false }));
  try {
    for (const b of barbers) {
      if ((b.online_enabled !== false) === next) continue;
      const { error } = await sb.rpc('partner_set_barber_online',
        { p_barber_id: b.id, p_enabled: next });
      if (error) throw error;
      const local = (myBarbers[b.studioId] || []).find(x => x.id === b.id);
      if (local) local.online_enabled = next;
    }
    renderDashboard(); refreshChrome();
    toastUndo(next ? 'Online — customers can book your chairs.'
      : 'Offline — online booking paused. Walk-ins still work.', async () => {
      for (const prev of prevStates) {
        const { error } = await sb.rpc('partner_set_barber_online',
          { p_barber_id: prev.id, p_enabled: prev.on });
        if (error) throw error;
        const local = (myBarbers[prev.studioId] || []).find(x => x.id === prev.id);
        if (local) local.online_enabled = prev.on;
      }
      renderDashboard(); refreshChrome();
      toast('Undone — back to how it was.');
    });
  } catch (e) {
    toast(isMissingBackend(e) ? MIGRATION_MSG : 'Could not update — please try again.');
    refreshChrome();
  } finally { btn.disabled = false; }
}
function bindPartnerChrome() {
  const tgl = $('acceptToggle'); if (!tgl || tgl.dataset.bound) return;
  tgl.dataset.bound = '1';
  tgl.addEventListener('click', () => toggleAccepting(tgl));
  $('chromeBell').addEventListener('click', () => {
    newBookingBadge = 0; refreshChrome();
    const bookingAlerts = myBookings
      .filter(b => b.status === 'confirmed' && !b.is_walk_in)
      .slice().sort((a, b) => String(b.created_at || b.booking_date).localeCompare(String(a.created_at || a.booking_date)))
      .slice(0, 5).map(b => ({ at: b.created_at || '', title: 'Booking · ' + b.customer_name,
        sub: fmtDate(b.booking_date) + ' · ' + fmtTime(b.slot_time) + ' · ' + bookingServiceNames(b) }));
    const updateAlerts = bookingStatusFeed
      .filter(r => bookingStatusSender(r) === 'customer')
      .slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, 5).map(r => { const b = myBookings.find(x => x.id === r.booking_id);
        return { at: r.created_at || '', title: (b ? b.customer_name + ' · ' : '') + customerStatusLabel(r),
          sub: b ? fmtDate(b.booking_date) + ' · ' + fmtTime(b.slot_time) : '' }; });
    const alerts = [...bookingAlerts, ...updateAlerts]
      .sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 8);
    openModal(`<h3>Live alerts</h3>` + (alerts.length
      ? alerts.map(a => `<div class="alert-row"><strong>${esc(a.title)}</strong><small>${esc(a.sub)}${a.at ? ' · ' + esc(fmtStatusTime(a.at)) : ''}</small></div>`).join('')
      : '<p>No new bookings or customer updates yet.</p>') +
      `<div class="modal-actions"><button class="btn btn-gold" id="alertsViewBtn" type="button">View today</button></div>`);
    const vb = $('alertsViewBtn');
    if (vb) vb.addEventListener('click', () => { closeModal(); goPartnerGroup('today'); });
  });
  $('chromeHelp').addEventListener('click', () => showView('about'));
  $('chromeProfile').addEventListener('click', () => goPartnerGroup('settings'));
}
function showAuth(which, opts = {}) {
  if (which === 'register' && isAdmin()) which = 'login';
  if (!navRestoring && !opts.noPush && which !== currentAuthTab) {
    const prev = currentAuthTab;
    navPush('auth-tab', () => showAuth(prev, { noPush: true }));
  }
  currentAuthTab = which;
  $('tabLogin').classList.toggle('is-active', which === 'login');
  $('tabRegister').classList.toggle('is-active', which === 'register');
  $('tabLogin').setAttribute('aria-selected', String(which === 'login'));
  $('tabRegister').setAttribute('aria-selected', String(which === 'register'));
  $('loginForm').hidden = which!== 'login';
  $('partnerForm').hidden = which!== 'register';
  $('partnerSuccess').hidden = true;
}
let currentLoginStep = 'email';
function showLoginStep(step, opts = {}) {
  if (!navRestoring && !opts.noPush && step !== currentLoginStep) {
    const prev = currentLoginStep;
    navPush('login-step', () => showLoginStep(prev, { noPush: true }));
  }
  currentLoginStep = step;
  $('loginStepEmail').hidden = step!== 'email';
  $('loginStepCheck').hidden = step!== 'check';
  const panel = $('loginForm');
  panel.classList.remove('enter-next', 'enter-prev');
  void panel.offsetWidth; /* restart the slide animation in place */
  panel.classList.add(step === 'check'? 'enter-next' : 'enter-prev');
}

async function sendLoginLink(email) {
  /* Never hang silently: if the auth API does not answer in 15s,
  surface a clear error instead of a frozen form. */
  const request = sb.auth.signInWithOtp({
  email,
  options: {
  shouldCreateUser: true,
  emailRedirectTo: window.location.origin + window.location.pathname
  }
  });
  const timeout = new Promise((_, reject) =>
  setTimeout(() => reject(new Error('login_timeout')), 15000));
  const { error } = await Promise.race([request, timeout]);
  if (error) throw error;
}

function friendlyAuthError(e, action) {
  const msg = (e && e.message) || '';
  if (/rate|limit|too many/i.test(msg)) {
  return 'Email limit reached for now — an earlier login link in your inbox (check spam) may still work. Please wait a while before requesting another.';
  }
  if (/invalid.*email|email.*invalid/i.test(msg)) {
  return 'That email address does not look valid — please check it.';
  }
  return `Could not ${action} the login link. Please try again.`;
}

const WEBVIEW_MOUNT = '#loginStepEmail';
const WEBVIEW_BEFORE = false;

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
  if (inAppBrowserName()) { showWebviewBanner(true); const m = 'Open Mudizo in ' + (/iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'Safari' : 'Chrome') + ' to login with Google — or use the email login link below.'; $('loginErr').textContent = m; toast(m); return; }
  const btn = $('googleLoginBtn');
  if (!sb) {
  const message = 'Login service could not load — please refresh the page.';
  $('loginErr').textContent = message;
  toast(message);
  return;
  }
  if (btn.disabled) return;
  $('loginErr').textContent = '';
  const status = $('loginStatus');
  if (status) status.hidden = false;
  if (status) status.textContent = 'Opening Google sign-in…';
  const done = busy(btn, 'Opening Google…');
  let leaving = false;
  try {
  /* On success the browser leaves for Google, so this promise
  may never settle here — the timeout only guards against a
  silent hang, it must not re-enable a redirect in progress
  for a few seconds. */
  const request = sb.auth.signInWithOAuth({
  provider: 'google',
  options: { redirectTo: window.location.origin + window.location.pathname }
  });
  const timeout = new Promise((_, reject) =>
  setTimeout(() => reject(new Error('login_timeout')), 15000));
  const { error } = await Promise.race([request, timeout]);
  if (error) throw error;
  leaving = true; /* redirecting to Google — stay disabled */
  } catch (e) {
  if (status) status.hidden = true;
  const msg = (e && e.message) || '';
  const message = /login_timeout/.test(msg)
 ? 'No response from the login service — check your internet and try again.'
  : /provider|not enabled|unsupported|disabled/i.test(msg)
 ? 'Google login is not available yet — please use the email login link below.'
  : 'Could not open Google login. Please try again, or use the email login link below.';
  $('loginErr').textContent = message;
  toast(message);
  } finally {
  if (!leaving) done();
  }
}

async function submitLogin(ev) {
  ev.preventDefault();
  if (!sb) { toast('Backend not connected — check config'); return; }
  if (!$('loginStepCheck').hidden) return; /* step 2 has nothing to submit */
  const email = $('loginEmail').value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  $('loginErr').textContent = 'Enter a valid email address';
  $('loginEmail').setAttribute('aria-invalid', 'true');
  $('loginEmail').focus();
  return;
  }
  $('loginEmail').removeAttribute('aria-invalid');
  $('loginErr').textContent = '';
  const status = $('loginStatus');
  if (status) status.hidden = false;
  if (status) status.textContent = 'Sending login link to ' + email + '…';
  const done = busy($('sendLinkBtn'), 'Sending link…');
  try {
  await sendLoginLink(email);
  if (status) status.hidden = true;
  loginEmailAddress = email;
  $('loginSentTo').textContent =
  `We sent a login link to ${email}. Click it to sign in.`;
  $('checkErr').textContent = '';
  showLoginStep('check');
  } catch (e) {
  if (status) status.hidden = true;
  const message = /login_timeout/.test((e && e.message) || '')
 ? 'No response from the login service — check your internet and try again.'
  : friendlyAuthError(e, 'send');
  $('loginErr').textContent = message;
  toast(message);
  } finally { done(); }
}

async function afterLogin() {
  if (!currentUser) { currentProfile = null; return; }
  /* Role decides partner vs admin routing: a transient profile
     fetch error must not silently demote an admin to customer.
     Retry once before falling back. */
  let profile = null;
  for (let attempt = 0; attempt < 2 && !profile; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, 800));
    const { data, error } = await sb.from('profiles').select('id, role, name, mobile, mobile_changed_at, booking_blocked_until, no_show_cleared_at').eq('id', currentUser.id).maybeSingle();
    if (!error && data) profile = data;
    else if (!error && !data) break; /* no profile row yet */
  }
  currentProfile = profile || { id: currentUser.id, role: 'customer' };
  await loadMyData();
  if (isAdmin()) await loadAdminData();
  refreshChrome();
}

function clearSessionState() {
  currentUser = null;
  currentProfile = null;
  myStudios = []; myServices = {}; myBarbers = {}; myBookings = []; adminData = null; dataLoaded = false;
  myHolidays = []; myReviews = []; myCustomers = {}; knownBookingIds = null; newBookingBadge = 0;
  bookingStatusFeed = []; bookingStatusFeedMissing = false; lastDelayResult = {};
  seenCustomerStatusIds = null; seenCustomerStatusFor = null;
  adminReport = null; adminTopStudios = null;
}

async function logout() {
  window.__hgLoggingOut = true;
  /* Even if the sign-out request fails (offline), clear local
     state so the dashboard/admin data never stays on screen. */
  try { if (sb) await sb.auth.signOut(); } catch (e) { /* local clear below still runs */ }
  clearSessionState();
  showLoginStep('email', { noPush: true });
  showAuth('login', { noPush: true });
  toast('Logged out');
  showView('landing', { root: true });
}

/* ---------- Data loading ---------- */
async function loadMyData() {
  myStudios = []; myServices = {}; myBarbers = {}; myBookings = [];
  dataLoaded = false;
  if (!sb ||!currentUser || isAdmin()) { dataLoaded = true; return; }
  /* Own studios + bookings come from privacy RPCs: partner
  booking rows contain the booker's name only, never the
  customer mobile (enforced server-side). Fallback keeps the
  dashboard working before the migration runs — mobile is
  stripped in the browser in that case. */
  let studios = null;
  const rpcStudios = await sb.rpc('partner_my_studios');
  if (!rpcStudios.error && rpcStudios.data) {
  studios = rpcStudios.data;
  } else if (isMissingBackend(rpcStudios.error)) {
  const res = await sb.from('studios')
 .select('*').eq('owner_id', currentUser.id).order('created_at');
  if (!res.error) studios = res.data;
  }
  if (!studios) { dataLoaded = true; return; }
  myStudios = studios;
  if (!studios.length) { dataLoaded = true; return; }
  const ids = studios.map(s => s.id);
  const [services, barbers, bookings] = await Promise.all([
  (async () => {
  const cols = 'id, studio_id, slug, name, description, price, duration_min, is_active';
  let res = await sb.from('services').select(cols + ', is_popular').in('studio_id', ids).eq('is_active', true).order('price');
  if (res.error && isMissingBackend(res.error))
    res = await sb.from('services').select(cols).in('studio_id', ids).eq('is_active', true).order('price');
  return res;
  })(),
  (async () => {
  /* online_enabled may not exist yet — retry without it
     (missing column = every barber is an online chair). */
  const cols = 'id, studio_id, slug, name, role, experience_label, rating, image_url, is_active';
  let res = await sb.from('barbers').select(cols + ', online_enabled')
   .in('studio_id', ids).eq('is_active', true).order('name');
  if (res.error && isMissingBackend(res.error)) {
  res = await sb.from('barbers').select(cols)
   .in('studio_id', ids).eq('is_active', true).order('name');
  }
  return res;
  })(),
  (async () => {
  const rpc = await sb.rpc('partner_my_bookings');
  if (!rpc.error && rpc.data) return { data: rpc.data.map(mapBookingRow) };
  if (!isMissingBackend(rpc.error)) return { data: [] };
  const res = await sb.from('bookings')
 .select('*, services(name), barbers(name), studios(name, area)')
 .in('studio_id', ids).order('booking_date').order('slot_time');
  (res.data || []).forEach(b => { delete b.customer_mobile; delete b.customer_id; });
  return res;
  })()
  ]);
  (services.data || []).forEach(s => {
  (myServices[s.studio_id] = myServices[s.studio_id] || []).push(s);
  });
  (barbers.data || []).forEach(b => {
  (myBarbers[b.studio_id] = myBarbers[b.studio_id] || []).push(b);
  });
  myBookings = await attachBookingServices(bookings.data || []);
  const [hol, rev] = await Promise.all([
  sb.rpc('my_studio_holidays'),
  sb.rpc('partner_my_reviews')
  ]);
  myHolidays = (!hol.error && hol.data)? hol.data : [];
  const wl = await sb.rpc('partner_waitlist_alerts');
  waitlistAlerts = (!wl.error && wl.data) ? wl.data : [];
  myReviews = (!rev.error && rev.data)? rev.data : [];
  myCustomers = {};
  await Promise.all(studios.map(async (st) => {
  const res = await sb.rpc('partner_customer_list',
  { p_studio_id: st.id });
  myCustomers[st.id] = (!res.error && res.data)? res.data : null;
  }));
  await loadBookingStatusFeed();
  detectNewBookings();
  detectNewCustomerStatuses();
  dataLoaded = true;
}

async function loadAdminData() {
  /* Keep previous data visible while reloading — counts never flicker to 0. */
  if (!sb ||!isAdmin()) return;
  /* Admin RPCs return full details (incl. numbers) to the admin
  only; direct table reads of phone/mobile are revoked.
  Fallback for pre-migration only. */
  const [studios, bookings] = await Promise.all([
  (async () => {
  const rpc = await sb.rpc('admin_all_studios');
  if (!rpc.error && rpc.data) return rpc;
  if (!isMissingBackend(rpc.error)) return { data: [] };
  return sb.from('studios').select('*').order('created_at', { ascending: false });
  })(),
  (async () => {
  const rpc = await sb.rpc('admin_all_bookings');
  if (!rpc.error && rpc.data) return { data: rpc.data.map(mapBookingRow) };
  if (!isMissingBackend(rpc.error)) return { data: [] };
  /* Latest 500 bookings: enough for counts + recent lists. */
  return sb.from('bookings').select('*, services(name), barbers(name), studios(name, area)')
 .order('created_at', { ascending: false }).limit(500);
  })()
  ]);
  const all = studios.data || [];
  const services = {};
  const barbers = {};
  if (all.length) {
  const ids = all.map(s => s.id);
  const [svc, bar] = await Promise.all([
  sb.from('services').select('id, studio_id, name, price, duration_min, is_active').in('studio_id', ids).order('price'),
  sb.from('barbers').select('id, studio_id, name, role, is_active').in('studio_id', ids).order('name')
  ]);
  (svc.data || []).forEach(s => { (services[s.studio_id] = services[s.studio_id] || []).push(s); });
  (bar.data || []).forEach(b => { (barbers[b.studio_id] = barbers[b.studio_id] || []).push(b); });
  }
  let blockedCustomers = [];
  try {
  const blocked = await sb.rpc('admin_list_blocked_customers');
  if (!blocked.error) blockedCustomers = blocked.data || [];
  } catch (e) { /* migration not run yet — section stays empty */ }
  let feedback = [];
  let feedbackMissing = false;
  try {
  const fb = await sb.rpc('admin_feedback');
  if (!fb.error) feedback = fb.data || [];
  else if (isMissingBackend(fb.error)) feedbackMissing = true;
  } catch (e) { feedbackMissing = true; }
  let customers = [], customersMissing = false;
  let reviews = [], reviewsMissing = false;
  let audit = [], auditMissing = false;
  try {
    const r = await sb.rpc('admin_customers', { p_search: adminCustomerSearch || null });
    if (!r.error) customers = r.data || [];
    else if (isMissingBackend(r.error)) customersMissing = true;
  } catch (e) { customersMissing = true; }
  try {
    const r = await sb.rpc('admin_reviews');
    if (!r.error) reviews = r.data || [];
    else if (isMissingBackend(r.error)) reviewsMissing = true;
  } catch (e) { reviewsMissing = true; }
  try {
    const r = await sb.rpc('admin_audit_entries', { p_limit: 100 });
    if (!r.error) audit = r.data || [];
    else if (isMissingBackend(r.error)) auditMissing = true;
  } catch (e) { auditMissing = true; }
  let admins = [], adminsMissing = false;
  let deleteRequests = [], deleteRequestsMissing = false;
  try {
    const r = await sb.rpc('admin_list_admins');
    if (!r.error) admins = r.data || [];
    else if (isMissingBackend(r.error)) adminsMissing = true;
  } catch (e) { adminsMissing = true; }
  try {
    const r = await sb.rpc('admin_delete_requests');
    if (!r.error) deleteRequests = r.data || [];
    else if (isMissingBackend(r.error)) deleteRequestsMissing = true;
  } catch (e) { deleteRequestsMissing = true; }
  adminData = {
  admins, adminsMissing, deleteRequests, deleteRequestsMissing,
  customers, customersMissing, reviews, reviewsMissing, audit, auditMissing,
  studios: all,
  pending: all.filter(s => s.status === 'pending'),
  bookings: await attachBookingServices(bookings.data || []),
  services,
  barbers,
  blockedCustomers,
  feedback,
  feedbackMissing
  };
  /* Pending is the default view; with none pending, show All instead of an empty list. */
  if (!adminFilterChosen) adminFilter = adminData.pending.length ? 'pending' : 'all';
}

/* ---------- Registration: dynamic service/barber rows + photos ---------- */
function regServiceRow(name = '', price = '', duration = 30) {
  const row = document.createElement('div');
  row.className = 'dyn-row service-dyn';
  row.innerHTML = `
  <label>Service name<input type="text" maxlength="60" placeholder="e.g. Classic Haircut" data-svc-name value="${esc(name)}"></label>
  <label>Price (₹)<input type="number" min="50" max="10000" placeholder="200" data-svc-price value="${esc(price)}"></label>
  <label>Minutes<input type="number" min="10" max="240" step="5" data-svc-duration value="${esc(duration)}"></label>
  <button class="btn btn-ghost btn-sm dyn-remove" type="button" data-dyn-remove aria-label="Remove this service">Remove</button>`;
  row.querySelector('[data-dyn-remove]').addEventListener('click', () => {
  if ($('regServices').children.length <= 1) { toast('Keep at least one service'); return; }
  row.remove();
  });
  return row;
}
function regBarberRow(name = '', role = '') {
  const row = document.createElement('div');
  row.className = 'dyn-row barber-dyn';
  row.innerHTML = `
  <label>Barber name<input type="text" maxlength="60" placeholder="Barber name" data-bar-name value="${esc(name)}"></label>
  <label>Role<input type="text" maxlength="40" placeholder="e.g. Senior Barber" data-bar-role value="${esc(role)}"></label>
  <button class="btn btn-ghost btn-sm dyn-remove" type="button" data-dyn-remove aria-label="Remove this barber">Remove</button>`;
  row.querySelector('[data-dyn-remove]').addEventListener('click', () => {
  if ($('regBarbers').children.length <= 1) { toast('Keep at least one barber'); return; }
  row.remove();
  });
  return row;
}
function resetRegRows() {
  $('regServices').innerHTML = '';
  $('regServices').appendChild(regServiceRow('Classic Haircut', '', 30));
  $('regBarbers').innerHTML = '';
  $('regBarbers').appendChild(regBarberRow('', 'Owner & Barber'));
}
function renderRegPhotoPreview() {
  $('pPhotoPreview').innerHTML = regPhotos.map((p, i) => `
  <div class="photo-thumb">
  <img src="${esc(imgAt(p.url, 700))}" srcset="${esc(imgSrcset(p.url, [400, 700, 1000]))}" sizes="220px" alt="Shop photo ${i + 1}" loading="lazy" decoding="async">
  ${i === 0? '<span class="cover-badge">Cover</span>' : ''}
  <button class="photo-remove" type="button" data-reg-photo-remove="${i}" aria-label="Remove photo ${i + 1}">✕</button>
  </div>`).join('');
  $('pPhotoPreview').querySelectorAll('[data-reg-photo-remove]').forEach(btn =>
  btn.addEventListener('click', () => {
  const [gone] = regPhotos.splice(Number(btn.dataset.regPhotoRemove), 1);
  if (gone) URL.revokeObjectURL(gone.url);
  renderRegPhotoPreview();
  }));
}
function onRegPhotosPicked(ev) {
  const picked = [...(ev.target.files || [])];
  const files = picked.filter(validPhotoFile);
  ev.target.value = '';
  if (picked.length && !files.length) {
    toast('Use JPG, PNG or WebP photos up to 10 MB each'); return;
  }
  if (files.length < picked.length) toast('Some photos were skipped (JPG/PNG/WebP, max 10 MB)');
  if (!files.length) return;
  const room = 6 - regPhotos.length;
  if (room <= 0) { toast('Maximum 6 photos — remove one to add another'); return; }
  files.slice(0, room).forEach(f => regPhotos.push({ file: f, url: URL.createObjectURL(f) }));
  if (files.length > room) toast(`Only first ${room} photo(s) added — maximum 6`);
  renderRegPhotoPreview();
}
function collectRegServices() {
  const rows = [...$('regServices').querySelectorAll('.dyn-row')].map(row => ({
  name: row.querySelector('[data-svc-name]').value.trim(),
  price: Number(row.querySelector('[data-svc-price]').value),
  duration: Number(row.querySelector('[data-svc-duration]').value)
  })).filter(r => r.name || r.price);
  if (!rows.length) return { error: 'Add at least one service with price' };
  for (const r of rows) {
  if (r.name.length < 3 || r.name.length > 60) return { error: 'Each service needs a name (3–60 letters)' };
  if (!r.price || r.price < 50 || r.price > 10000) return { error: `Price for "${r.name}" must be ₹50–₹10,000` };
  if (!r.duration || r.duration < 10 || r.duration > 240) return { error: `Minutes for "${r.name}" must be 10–240` };
  }
  return { services: rows };
}
function collectRegBarbers() {
  const rows = [...$('regBarbers').querySelectorAll('.dyn-row')].map(row => ({
  name: row.querySelector('[data-bar-name]').value.trim(),
  role: row.querySelector('[data-bar-role]').value.trim()
  })).filter(r => r.name || r.role);
  if (!rows.length) return { error: 'Add at least one barber (yourself is fine)' };
  for (const r of rows) {
  if (r.name.length < 2 || r.name.length > 60) return { error: 'Each barber needs a name' };
  if (r.role.length > 40) return { error: 'Barber role must be within 40 letters' };
  }
  return { barbers: rows };
}

async function submitPartnerForm(ev) {
  ev.preventDefault();
  if (isAdmin()) {
  toast('Admin accounts cannot own a studio.');
  showView('admin');
  return;
  }
  if (!currentUser) {
  toast('Please login first, then register your studio — your filled details stay here');
  showAuth('login');
  return;
  }
  const sameWhatsapp = $('pWhatsappSame').checked;
  const values = {
  name: $('pStudio').value.trim(),
  owner_name: $('pOwner').value.trim(),
  area: $('pArea').value.trim(),
  city: $('pCity').value.trim() || 'Coimbatore',
  address: $('pAddress').value.trim(),
  pincode: $('pPincode').value.trim(),
  phone: digits10($('pPhone').value),
  whatsapp: digits10(sameWhatsapp? $('pPhone').value : $('pWhatsapp').value),
  about: $('pAbout').value.trim(),
  maps_url: $('pMaps').value.trim(),
  open_time: $('pOpen').value,
  close_time: $('pClose').value,
  weekly_off: $('pWeeklyOff').value,
  latitude: regLatLng? String(regLatLng.lat) : '',
  longitude: regLatLng? String(regLatLng.lng) : ''
  };
  const errors = validateStudio(values, { requirePincode: true });
  const errId = {
  name: 'pStudio', owner_name: 'pOwner', area: 'pArea', city: 'pCity',
  address: 'pAddress', pincode: 'pPincode', phone: 'pPhone', whatsapp: 'pWhatsapp',
  about: 'pAbout', maps_url: 'pMaps', open_time: 'pOpen', close_time: 'pClose',
  weekly_off: 'pWeeklyOff'
  };
  document.querySelectorAll('#partnerForm .err').forEach(e => { e.textContent = ''; });
  document.querySelectorAll('#partnerForm [aria-invalid="true"]')
  .forEach(e => e.removeAttribute('aria-invalid'));
  let firstInvalid = null;
  Object.entries(errors).forEach(([field, msg]) => {
  const id = errId[field] || field;
  const el = document.querySelector(`[data-err="${id}"]`);
  if (el) el.textContent = msg;
  const input = document.getElementById(id);
  if (input) { input.setAttribute('aria-invalid', 'true'); if (!firstInvalid) firstInvalid = input; }
  });
  const svc = collectRegServices();
  if (svc.error) {
  document.querySelector('[data-err="regServices"]').textContent = svc.error;
  const inp = $('regServices').querySelector('input');
  if (inp) { inp.setAttribute('aria-invalid', 'true'); inp.setAttribute('aria-describedby', 'err-regServices'); if (!firstInvalid) firstInvalid = inp; }
  }
  const bar = collectRegBarbers();
  if (bar.error) {
  document.querySelector('[data-err="regBarbers"]').textContent = bar.error;
  const inp = $('regBarbers').querySelector('input');
  if (inp) { inp.setAttribute('aria-invalid', 'true'); inp.setAttribute('aria-describedby', 'err-regBarbers'); if (!firstInvalid) firstInvalid = inp; }
  }
  if (Object.keys(errors).length || svc.error || bar.error) {
  toast('Please fix the highlighted fields');
  if (firstInvalid) firstInvalid.focus();
  return;
  }

  const btn = ev.target.querySelector('button[type="submit"]');
  const done = busy(btn, 'Submitting…');
  try {
  /* Photos first (needs login — checked above). Upload failure is
  non-fatal: studio still submits, photos can be added later. */
  let photoUrls = [];
  let photoNote = '';
  if (regPhotos.length) {
  btn.textContent = 'Uploading photos…';
  const up = await uploadPhotos(regPhotos.map(p => p.file));
  photoUrls = up.urls;
  if (up.failed) {
  photoNote = photoUrls.length
 ? ` ${up.failed} photo(s) could not upload — add them later from your dashboard.`
  : ' Photos could not upload — add them later from your dashboard.';
  }
  btn.textContent = 'Submitting…';
  }
  const payload = {
  owner_id: currentUser.id,
 ...studioPatch(values),
  image_url: photoUrls[0] || DEFAULT_PHOTO,
  gallery_urls: photoUrls,
  status: 'pending',
  rating: 0,
  review_count: 0,
  starting_price: Math.min(...svc.services.map(s => s.price))
  };
  const { studio, degraded } = await insertStudio(payload);
  /* Services/barbers: RLS lets the owner insert these. Non-fatal —
  the studio row exists, a failure here must not look like a
  failed application (retry would duplicate it). */
  const { error: svcError } = await sb.from('services').insert(
  svc.services.map(s => ({
  studio_id: studio.id, name: s.name, price: s.price,
  duration_min: s.duration, is_active: true
  })));
  const { error: barberError } = await sb.from('barbers').insert(
  bar.barbers.map((b, i) => ({
  studio_id: studio.id, slug: i === 0? 'owner' : null, name: b.name,
  role: b.role || 'Barber', rating: 0, is_active: true
  })));
  $('partnerForm').reset();
  $('pCity').value = 'Coimbatore';
  $('pOpen').value = '10:00';
  $('pClose').value = '21:00';
  $('pWhatsappSame').checked = true;
  $('pWhatsappWrap').hidden = true;
  regPhotos.forEach(p => URL.revokeObjectURL(p.url));
  regPhotos = [];
  regLatLng = null;
  $('pLocationStatus').textContent = 'Stand inside your shop and tap this — customers can find you easily.';
  renderRegPhotoPreview();
  resetRegRows();
  document.querySelectorAll('#partnerForm.err').forEach(e => { e.textContent = ''; });
  $('partnerForm').hidden = true;
  $('partnerSuccess').hidden = false;
  $('partnerSuccessText').textContent =
  `Thanks ${values.owner_name}! "${values.name}" (${values.area}) has been submitted. The Mudizo team will review and approve it — then customers can book your studio.` +
  photoNote +
  (degraded? ' Note: pincode / maps / location / weekly-off will save after the Mudizo team runs the latest update — you can re-add them in your dashboard then.' : '') +
  ((svcError || barberError)
 ? ' Please add your services/barbers from the dashboard so online booking can open.'
  : '');
  toast('Studio application submitted');
  await loadMyData();
  } catch (e) {
  if (/studio_limit_reached/.test(String(e && e.message || ''))) {
  toast('Maximum 3 studios per account. Contact the Mudizo team if you run more shops.');
  } else {
  toast('Could not submit — please try again.');
  }
  } finally { done(); }
}

/* ---------- Partner dashboard ---------- */
function cancelReasonLabel(b) {
  if (!b.cancel_reason) return '';
  const who = b.cancelled_by? ` by ${b.cancelled_by}` : '';
  return `Cancelled${who}: ${CANCEL_REASONS[b.cancel_reason] || b.cancel_reason}` +
  (b.cancel_note? ` — ${b.cancel_note}` : '');
}
/* ----- Booking status updates (in-app only, no mobile shown) -----
  Partner sends chair_ready / delay_15; customer sends on-the-way
  style updates. Feed rows: booking_id, kind, sender_role,
  created_at, delay_minutes. Missing RPC = friendly toast, the
  rest of the dashboard keeps working. */
const SEEN_STATUS_KEY_PREFIX = 'hgp_seen_customer_status_';
let seenCustomerStatusIds = null; // Set, or null = not baselined on this device
let seenCustomerStatusFor = null; // user id the seen set belongs to
function bookingStatusKey(row) {
  return row.id ? String(row.id)
    : [row.booking_id, row.kind, row.sender_role, row.created_at].join('|');
}
function bookingStatusSender(row) {
  const role = String(row.sender_role || '').toLowerCase();
  if (/partner|studio|owner/.test(role)) return 'partner';
  if (role.includes('customer')) return 'customer';
  return ['chair_ready', 'delay_15'].includes(row.kind) ? 'partner' : 'customer';
}
function customerStatusLabel(row) {
  const kind = String(row.kind || '').toLowerCase();
  if (kind.includes('way')) return 'On the way';
  if (/help|finding|lost/.test(kind)) return 'Need help finding studio';
  if (/late|delay/.test(kind)) return `${Number(row.delay_minutes) || 10} mins late`;
  return cap(kind.replace(/_/g, ' ')) || 'Customer update';
}
function partnerStatusLabel(row) {
  const kind = String(row.kind || '').toLowerCase();
  if (kind === 'chair_ready') return 'Chair ready';
  if (kind.includes('delay')) return `Running about ${Number(row.delay_minutes) || 15} mins late`;
  return cap(kind.replace(/_/g, ' ')) || 'Update sent';
}
function fmtStatusTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d)) return '';
  const time = d.toLocaleTimeString('en-IN',
    { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
  return istDateStr(d) === istDateStr(new Date())
    ? time : `${fmtDate(istDateStr(d))}, ${time}`;
}
function latestBookingStatus(bookingId, sender) {
  let best = null;
  bookingStatusFeed.forEach(row => {
    if (row.booking_id !== bookingId || bookingStatusSender(row) !== sender) return;
    if (!best || String(row.created_at || '') > String(best.created_at || '')) best = row;
  });
  return best;
}
async function loadBookingStatusFeed() {
  if (!sb || !currentUser) { bookingStatusFeed = []; return; }
  try {
    const { data, error } = await sb.rpc('booking_status_feed');
    if (error) {
      if (isMissingBackend(error)) { bookingStatusFeedMissing = true; bookingStatusFeed = []; }
      return; /* other errors: keep last known feed */
    }
    bookingStatusFeedMissing = false;
    bookingStatusFeed = Array.isArray(data) ? data : (data ? [data] : []);
  } catch (e) { /* keep last known feed — next poll retries */ }
}
function loadSeenCustomerStatuses() {
  if (seenCustomerStatusFor === currentUser.id && seenCustomerStatusIds)
    return seenCustomerStatusIds;
  seenCustomerStatusFor = currentUser.id;
  try {
    const raw = localStorage.getItem(SEEN_STATUS_KEY_PREFIX + currentUser.id);
    seenCustomerStatusIds = raw ? new Set(JSON.parse(raw)) : null;
  } catch (e) { seenCustomerStatusIds = null; }
  return seenCustomerStatusIds;
}
function saveSeenCustomerStatuses() {
  try {
    localStorage.setItem(SEEN_STATUS_KEY_PREFIX + currentUser.id,
      JSON.stringify([...seenCustomerStatusIds].slice(-200)));
  } catch (e) { /* in-memory set still prevents repeats this session */ }
}
/* New customer update = existing alert sound + vibration + toast
  + popup, once per update (seen keys kept in localStorage). */
function detectNewCustomerStatuses() {
  if (!currentUser || bookingStatusFeedMissing) return;
  const customerRows = bookingStatusFeed
    .filter(r => bookingStatusSender(r) === 'customer');
  const seen = loadSeenCustomerStatuses();
  if (seen === null) {
    /* First load on this device: baseline only — old updates
       still show on their booking card, without an alert storm. */
    seenCustomerStatusIds = new Set(customerRows.map(bookingStatusKey));
    saveSeenCustomerStatuses();
    return;
  }
  const fresh = customerRows.filter(r => !seen.has(bookingStatusKey(r)));
  if (!fresh.length) return;
  fresh.forEach(r => seen.add(bookingStatusKey(r)));
  saveSeenCustomerStatuses();
  playAlertSound();
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  const first = fresh[0];
  const booking = myBookings.find(b => b.id === first.booking_id);
  toast(`Customer update: ${booking ? booking.customer_name + ' — ' : ''}` +
    `${customerStatusLabel(first)}${fresh.length > 1 ? ` (+${fresh.length - 1} more)` : ''}`);
  showCustomerStatusPopup(fresh);
}
function showCustomerStatusPopup(fresh) {
  /* Never replace a modal the partner is already using. */
  if (modalIsOpen()) return;
  const rows = fresh.slice(0, 3).map(r => {
    const b = myBookings.find(x => x.id === r.booking_id);
    return `<p><strong>${esc(b ? b.customer_name : 'Customer')}</strong> — ${esc(customerStatusLabel(r))}` +
      `${r.created_at ? `<br><small>${esc(fmtStatusTime(r.created_at))}</small>` : ''}` +
      `${b ? `<br>${esc(fmtDate(b.booking_date))} · ${esc(fmtTime(b.slot_time))} · ${esc(bookingServiceNames(b))}` : ''}</p>`;
  }).join('');
  openModal(`
  <div role="alertdialog" aria-label="Customer update">
  <h3>Customer update${fresh.length > 1 ? 's (' + fresh.length + ')' : ''}</h3>
  ${rows}
  ${fresh.length > 3 ? `<p>+ ${fresh.length - 3} more in your bookings list.</p>` : ''}
  <div class="modal-actions">
  <button class="btn btn-gold" id="customerStatusOk" type="button">View bookings</button>
  </div></div>`);
  const ok = $('customerStatusOk');
  if (ok) ok.addEventListener('click', () => {
    closeModal(() => {
      renderDashboard();
      const target = document.querySelector('.partner-day-tabs');
      if (target && target.scrollIntoView) target.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    });
  });
}
async function sendBookingStatus(bookingId, kind, btn) {
  const __k = 'status:' + bookingId + ':' + kind;
  if (__inFlight.has(__k)) return;
  if (!navigator.onLine) { toast('You are offline — reconnect to update this booking.'); return; }
  __inFlight.add(__k);
  try { return await sendBookingStatusInner(bookingId, kind, btn); }
  finally { __inFlight.delete(__k); }
}
async function sendBookingStatusInner(bookingId, kind, btn) {
  const done = busy(btn, 'Sending…');
  try {
    const { error } = await sb.rpc('send_booking_status',
      { p_booking_id: bookingId, p_kind: kind });
    if (error) throw error;
    toast(kind === 'chair_ready'
      ? 'Customer informed — chair is ready.'
      : 'Customer informed — running about 15 mins late. Confirmed time stays the same.');
    await loadBookingStatusFeed();
    renderDashboard();
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (isMissingBackend(e)) toast(MIGRATION_MSG);
    else if (/too_many|rate|wait/.test(msg)) toast('Please wait a little before sending another update.');
    else if (/not_your|not_found|invalid/.test(msg)) toast('This booking could not be updated — please refresh and try again.');
    else toast('Could not send update — please try again.');
  } finally { done(); }
}
function bookingStatusHtml(b) {
  const customer = latestBookingStatus(b.id, 'customer');
  const partner = latestBookingStatus(b.id, 'partner');
  const chairReadySent = bookingStatusFeed.some(r =>
    r.booking_id === b.id && r.kind === 'chair_ready' &&
    bookingStatusSender(r) === 'partner');
  return `
  ${customer ? `<p class="customer-status"><span class="customer-status-label">Customer update</span> <strong>${esc(customerStatusLabel(customer))}</strong>${customer.created_at ? ` <span>· ${esc(fmtStatusTime(customer.created_at))}</span>` : ''}</p>` : ''}
  ${partner ? `<p class="partner-status-line">You told the customer: ${esc(partnerStatusLabel(partner))}${partner.created_at ? ` · ${esc(fmtStatusTime(partner.created_at))}` : ''}</p>` : ''}
  <div class="booking-status-actions">
  <button class="btn btn-gold btn-sm" data-booking-status="chair_ready" data-booking="${b.id}" type="button"${chairReadySent ? ' disabled' : ''}>${chairReadySent ? 'Chair ready sent ✓' : 'Chair ready'}</button>
  <button class="btn btn-ghost btn-sm" data-booking-status="delay_15" data-booking="${b.id}" type="button">15 mins delay</button>
  </div>
  <p class="booking-status-hint">Sent to the customer in the app.</p>`;
}
function bookingCard(b, opts = {}) {
  const service = bookingServiceNames(b);
  const barber = b.barbers? b.barbers.name : 'Any barber';
  const reason = b.status === 'cancelled'? cancelReasonLabel(b) : '';
  const statusLabel = b.status === 'no_show'? 'No-show' : b.status;
  return `
  <article class="booking-card ${esc(b.status)}">
  <div class="booking-head">
  <strong>${esc(service)} · ${esc(bookingTimeRange(b))}</strong>
  <span class="status ${esc(b.status)}">${esc(statusLabel)}</span>
  </div>
  ${bookingServicesDetailHtml(b)}
  <p class="booking-meta">${fmtDate(b.booking_date)} · with ${esc(barber)} · Total ${inr(b.price)} · ${esc(b.booking_code)}
  <br>${b.is_walk_in? 'Walk-in' : 'Booked by'} ${esc(b.customer_name)}${b.is_walk_in? ' <span class="walkin-badge">Walk-in</span>' : ''}${b.booked_for_name? ` · For <strong>${esc(b.booked_for_name)}</strong>` : ''}${b.customer_is_new && !b.is_walk_in? ' <span class="new-customer-badge">New customer</span>' : ''}</p>
  ${b.customer_note? `<p class="booking-note">Customer note: ${esc(b.customer_note)}</p>` : ''}
  ${b.partner_message? `<p class="booking-note">Your message: ${esc(b.partner_message)}</p>` : ''}
  ${reason? `<p class="booking-meta cancel-reason">${esc(reason)}</p>` : ''}
  ${opts.statusActions && b.status === 'confirmed' && !b.is_walk_in ? bookingStatusHtml(b) : ''}
  ${opts.cancellable? `<div class="booking-actions">
  <button class="btn btn-danger btn-sm" data-cancel-booking="${b.id}">Cancel booking</button>
  </div>` : ''}
  ${opts.outcome? `<div class="outcome-box">
  <span class="outcome-q">Is the service done?</span>
  ${b.is_walk_in? '' : `<label class="outcome-msg-label">Message to customer (optional, shown in the app)
  <input type="text" maxlength="200" data-outcome-message="${b.id}" placeholder="e.g. Thanks for visiting!"></label>`}
  <div class="outcome-btns">
  <button class="btn btn-gold outcome-complete" data-outcome="completed" data-booking="${b.id}">✓ Complete</button>
  ${b.is_walk_in? '' : `<button class="btn btn-danger" data-outcome="no_show" data-booking="${b.id}">No-show / fake</button>`}
  </div>
  </div>` : ''}
  </article>`;
}

const __inFlight = new Set();
async function markOutcome(bookingId, outcome, btn) {
  const __k = 'outcome:' + bookingId;
  if (__inFlight.has(__k)) return;
  __inFlight.add(__k);
  try { return await markOutcomeInner(bookingId, outcome, btn); }
  finally { __inFlight.delete(__k); }
}
async function markOutcomeInner(bookingId, outcome, btn) {
  if (outcome === 'completed' &&
 !window.confirm('Mark this booking as completed? The customer will see it as "Completed".')) return;
  if (outcome === 'no_show' &&
 !window.confirm('Mark this customer as no-show? 2 no-shows will block their account + mobile for 30 days.')) return;
  const done = busy(btn, 'Saving…');
  try {
  const msgEl = document.querySelector(`[data-outcome-message="${bookingId}"]`);
  const message = msgEl? msgEl.value.trim().slice(0, 200) : '';
  if (message && hasContactInfo(message)) { toast(CONTACT_MSG); return; }
  let { data, error } = await sb.rpc('mark_booking_outcome', {
  p_booking_id: bookingId, p_outcome: outcome,
  p_message: message || null
  });
  if (error && isMissingBackend(error)) {
  ({ data, error } = await sb.rpc('mark_booking_outcome', {
  p_booking_id: bookingId, p_outcome: outcome
  }));
  }
  if (error) throw error;
  const result = Array.isArray(data)? data[0] : data;
  if (outcome === 'no_show' && result && result.blocked_until) {
  toast('No-show recorded — customer blocked for 30 days ');
  } else if (outcome === 'no_show') {
  toast('No-show recorded (' + ((result && result.no_show_count) || 1) + ' of 2 before block)');
  } else {
  toast(result && result.already ? 'Already completed ✓' : 'Marked completed ✓');
  }
  await loadMyData();
  if (isAdmin()) await loadAdminData();
  renderDashboard();
  } catch (e) {
  if (/contact_info_not_allowed/.test(String((e && e.message) || ''))) toast(CONTACT_MSG);
  else if (isMissingBackend(e)) toast(MIGRATION_MSG);
  else toast('Could not save — please try again.');
  } finally { done(); }
}

const skeletonPanels = (n = 3, label = '') => (label? `<p class="sr-only" role="status">${esc(label)}</p>` : '') + Array.from({ length: n }, () => `
  <div class="skeleton-panel" aria-hidden="true">
  <div class="skel skel-line w45"></div>
  <div class="skel skel-line w70"></div>
  <div class="skel skel-line w30"></div>
  </div>`).join('');

function dangerZoneHtml() {
  if (isAdmin()) {
  return `<div class="panel danger-zone">
  <h3>Delete my account</h3>
  <p>Admin account cannot be deleted here. Contact platform support if needed.</p>
  </div>`;
  }
  return `<div class="panel danger-zone">
  <h3>Delete my account</h3>
  <p>This permanently deletes your login, your studio(s), services, barbers and photos. This cannot be undone. Past bookings stay with the platform for records.</p>
  <label>Type DELETE to confirm<input type="text" id="deleteConfirmInput" placeholder="DELETE" autocomplete="off"></label>
  <button class="btn btn-danger-solid" id="deleteAccountBtn" disabled>Delete my account permanently</button>
  </div>`;
}
function bindDangerZone(body) {
  const input = body.querySelector('#deleteConfirmInput');
  const btn = body.querySelector('#deleteAccountBtn');
  if (!input ||!btn) return;
  input.addEventListener('input', () => { btn.disabled = input.value.trim()!== 'DELETE'; });
  btn.addEventListener('click', () => deleteMyAccount(btn));
}
async function deleteMyAccount(btn) {
  if (!window.confirm('Really delete your account and studio permanently? This cannot be undone.')) return;
  const done = busy(btn, 'Deleting…');
  try {
  /* Best-effort: remove own uploaded photos first. */
  try {
  const { data: files } = await sb.storage.from('studio-photos').list(currentUser.id);
  if (files && files.length) {
  await sb.storage.from('studio-photos')
 .remove(files.map(f => `${currentUser.id}/${f.name}`));
  }
  } catch (e) { /* photos cleanup must not block account delete */ }
  const { error } = await sb.rpc('delete_my_account');
  if (error) throw error;
  window.__hgLoggingOut = true;
  try { await sb.auth.signOut(); } catch (e) { /* user already gone */ }
  clearSessionState();
  closeModalInternal();
  showLoginStep('email', { noPush: true });
  showAuth('login', { noPush: true });
  showView('landing', { root: true });
  toast('Your account has been deleted. Take care!');
  } catch (e) {
  const msg = String((e && e.message) || '');
  if (isMissingBackend(e)) toast(MIGRATION_MSG);
  else if (/admin_cannot_delete/.test(msg)) toast('Admin account cannot be deleted here.');
  else toast('Could not delete account — please try again.');
  } finally { done(); }
}

/* Edit-details form (dashboard). Field names match validateStudio. */
function editFormHtml(studio) {
  const f = (field) => `data-edit-field="${field}" data-studio="${studio.id}"`;
  const timeVal = (t) => String(t || '').slice(0, 5);
  return `<div class="edit-panel-body">
  <div class="form-grid">
  <label>Studio name *<input type="text" maxlength="80" ${f('name')} value="${esc(studio.name)}"></label>
  <label>Owner name *<input type="text" maxlength="60" ${f('owner_name')} value="${esc(studio.owner_name || '')}"></label>
  <label>Area *<input type="text" maxlength="60" ${f('area')} value="${esc(studio.area)}"></label>
  <label>City *<input type="text" maxlength="60" ${f('city')} value="${esc(studio.city || 'Coimbatore')}"></label>
  <label>Pincode<input type="tel" inputmode="numeric" maxlength="6" placeholder="e.g. 641002" ${f('pincode')} value="${esc(studio.pincode || '')}"></label>
  <label>Offer (optional)<input type="text" maxlength="80" placeholder="e.g. Hair + Beard ₹299" ${f('offer_text')} value="${esc(studio.offer_text || '')}"></label>
  <label>Mobile number * (admin contact only — not shown to customers)<input type="tel" inputmode="numeric" maxlength="10" ${f('phone')} value="${esc(digits10(studio.phone))}"></label>
  <label>WhatsApp number * (admin contact only — not shown to customers)<input type="tel" inputmode="numeric" maxlength="10" ${f('whatsapp')} value="${esc(digits10(studio.whatsapp || studio.phone))}"></label>
  <label>Opening time *<input type="time" ${f('open_time')} value="${esc(timeVal(studio.open_time))}"></label>
  <label>Closing time *<input type="time" ${f('close_time')} value="${esc(timeVal(studio.close_time))}"></label>
  <label>Weekly off day<select ${f('weekly_off')}>${weeklyOffOptions(studio.weekly_off || '')}</select></label>
  <label>Daily break start (optional)<input type="time" ${f('break_start')} value="${esc(timeVal(studio.break_start))}"></label>
  <label>Daily break end (optional)<input type="time" ${f('break_end')} value="${esc(timeVal(studio.break_end))}"></label>
  </div>
  <p class="fine">Break time is hidden from customers — no online booking then. Leave both empty for no break.</p>
  <label>Address *<input type="text" maxlength="200" ${f('address')} value="${esc(studio.address)}"></label>
  <label>About your shop (max 500 letters)<textarea maxlength="500" rows="3" ${f('about')}>${esc(studio.about || '')}</textarea></label>
  <label>Google Maps link (optional)<input type="url" maxlength="500" placeholder="https://maps.app.goo.gl/…" ${f('maps_url')} value="${esc(studio.maps_url || '')}"></label>
  <div class="form-grid">
  <label>Latitude<input type="text" inputmode="decimal" placeholder="e.g. 11.016800" ${f('latitude')} value="${esc(studio.latitude?? '')}"></label>
  <label>Longitude<input type="text" inputmode="decimal" placeholder="e.g. 76.955800" ${f('longitude')} value="${esc(studio.longitude?? '')}"></label>
  </div>
  <div class="btn-row" style="justify-content:flex-start;margin-top:0;margin-bottom:16px">
  <button class="btn btn-ghost btn-sm" type="button" data-use-location="${studio.id}">Use my current location</button>
  <span class="fine" style="margin-top:0" data-location-status="${studio.id}" role="status" aria-live="polite"></span>
  </div>
  <small class="err" data-edit-err="${studio.id}" role="alert"></small>
  <button class="btn btn-gold btn-block" data-save-studio="${studio.id}">Save details</button>

  <h4 class="form-section">Shop photos</h4>
  <p class="fine" style="margin-top:0">First photo is your cover photo. Maximum 10 photos.</p>
  <div class="photo-preview" data-photo-manager="${studio.id}"></div>
  <label style="margin-top:14px">Add more photos<input type="file" accept="image/jpeg,image/png,image/webp" multiple data-photo-add="${studio.id}"></label>
  </div>`;
}
function studioGallery(studio) {
  const gallery = Array.isArray(studio.gallery_urls)? studio.gallery_urls.filter(Boolean) : [];
  if (gallery.length) return gallery;
  return studio.image_url && studio.image_url!== DEFAULT_PHOTO? [studio.image_url] : [];
}
function renderPhotoManager(studio) {
  const wrap = document.querySelector(`[data-photo-manager="${studio.id}"]`);
  if (!wrap) return;
  const gallery = studioGallery(studio);
  wrap.innerHTML = gallery.length? gallery.map((url, i) => `
  <div class="photo-thumb">
  <img src="${esc(imgAt(safeImg(url, DEFAULT_PHOTO), 700))}" srcset="${esc(imgSrcset(safeImg(url, DEFAULT_PHOTO), [400, 700, 1000]))}" sizes="220px" alt="Shop photo ${i + 1}" loading="lazy" decoding="async">
  ${i === 0? '<span class="cover-badge">Cover</span>'
  : `<button class="photo-cover-btn" type="button" data-photo-cover="${i}" data-studio="${studio.id}">Make cover</button>`}
  <button class="photo-remove" type="button" data-photo-remove="${i}" data-studio="${studio.id}" aria-label="Remove photo ${i + 1}">✕</button>
  </div>`).join('')
  : '<p class="empty-note">No photos yet — add your shop photos below.</p>';
  wrap.querySelectorAll('[data-photo-remove]').forEach(btn =>
  btn.addEventListener('click', () => changeGallery(studio.id, (g) => g.filter((_, i) => i!== Number(btn.dataset.photoRemove)), btn)));
  wrap.querySelectorAll('[data-photo-cover]').forEach(btn =>
  btn.addEventListener('click', () => changeGallery(studio.id, (g) => {
  const idx = Number(btn.dataset.photoCover);
  return [g[idx],...g.filter((_, i) => i!== idx)];
  }, btn)));
}
async function saveGallery(studio, gallery) {
  const { error } = await sb.from('studios').update({
  gallery_urls: gallery,
  image_url: gallery[0] || DEFAULT_PHOTO
  }).eq('id', studio.id);
  if (error) throw error;
  studio.gallery_urls = gallery;
  studio.image_url = gallery[0] || DEFAULT_PHOTO;
}
async function changeGallery(studioId, transform, btn) {
  const studio = myStudios.find(s => s.id === studioId);
  if (!studio) return;
  const done = busy(btn, '…');
  try {
  await saveGallery(studio, transform(studioGallery(studio)));
  toast('Photos updated');
  renderDashboard();
  } catch (e) {
  toast('Could not update photos — please try again.');
  } finally { done(); }
}
async function addDashboardPhotos(studioId, input) {
  const studio = myStudios.find(s => s.id === studioId);
  const picked = [...(input.files || [])];
  const files = picked.filter(validPhotoFile);
  input.value = '';
  if (picked.length && !files.length) {
    toast('Use JPG, PNG or WebP photos up to 10 MB each'); return;
  }
  if (!studio ||!files.length) return;
  const gallery = studioGallery(studio);
  const room = 10 - gallery.length;
  if (room <= 0) { toast('Maximum 10 photos — remove one to add another'); return; }
  toast('Uploading photos…');
  const up = await uploadPhotos(files.slice(0, room));
  if (!up.urls.length) {
  toast('Photos could not upload — please try again. (If this keeps happening, ask the Mudizo team to run the latest update.)');
  return;
  }
  try {
  await saveGallery(studio, [...gallery,...up.urls]);
  toast(up.failed? `Photos added, ${up.failed} could not upload` : 'Photos added');
  renderDashboard();
  } catch (e) {
  toast('Photos uploaded but could not save — please try again.');
  }
}
async function saveStudioDetails(studioId, btn) {
  const values = {};
  document.querySelectorAll(`[data-edit-field][data-studio="${studioId}"]`).forEach(el => {
  values[el.dataset.editField] = el.value.trim();
  });
  values.phone = digits10(values.phone);
  values.whatsapp = digits10(values.whatsapp);
  const errors = validateStudio(values);
  if (values.offer_text && values.offer_text.length > 80) errors.offer_text = 'Offer must be within 80 letters';
  const errEl = document.querySelector(`[data-edit-err="${studioId}"]`);
  document.querySelectorAll(`[data-edit-field][data-studio="${studioId}"]`)
  .forEach(el => el.removeAttribute('aria-invalid'));
  if (Object.keys(errors).length) {
  errEl.textContent = Object.values(errors)[0];
  let firstInvalid = null;
  Object.keys(errors).forEach(field => {
  const inp = document.querySelector(
  `[data-edit-field="${field}"][data-studio="${studioId}"]`);
  if (inp) { inp.setAttribute('aria-invalid', 'true'); if (!firstInvalid) firstInvalid = inp; }
  });
  toast('Please fix: ' + Object.values(errors)[0]);
  if (firstInvalid) firstInvalid.focus();
  return;
  }
  errEl.textContent = '';
  const done = busy(btn, 'Saving…');
  try {
  const patch = {...studioPatch(values), offer_text: values.offer_text || null };
  const { degraded, ownerSkipped } = await updateStudio(studioId, patch);
  await loadMyData();
  renderDashboard();
  toast(degraded
 ? 'Saved. Note: pincode / maps / location / weekly-off will save after the Mudizo team runs the latest update.'
  : ownerSkipped
 ? 'Saved (owner name could not be changed here — ask the Mudizo team if it needs fixing).'
  : 'Studio details saved');
  } catch (e) {
  toast('Could not save details — please try again.');
  } finally { done(); }
}

/* Partner cancel: max 3 per studio per IST day (enforced by RPC). */
function partnerCancelsToday(studioId) {
  const todayIst = istDateStr(new Date());
  return myBookings.filter(b =>
  b.studio_id === studioId && b.cancelled_by === 'partner' && !b.is_walk_in
  && b.cancelled_at && istDateStr(b.cancelled_at) === todayIst).length;
}
function openCancelModal(bookingId) {
  const b = myBookings.find(x => x.id === bookingId);
  if (!b) return;
  const used = partnerCancelsToday(b.studio_id);
  openModal(`
  <div class="modal-head">
  <div><h3>Cancel this booking?</h3>
  <p>${esc(bookingServiceNames(b))} · ${fmtDate(b.booking_date)} ${esc(bookingTimeRange(b))} · ${esc(b.customer_name)}</p></div>
  <button class="sheet-close" data-close-modal aria-label="Close">✕</button>
  </div>
  ${b.is_walk_in
  ? '<div class="warn-box">This is a walk-in entry. Cancelling frees the slot for online booking. It does not count towards your daily cancel limit.</div>'
  : `<div class="warn-box">You can cancel <strong>max 3 bookings per day</strong> per studio.
  Today you have used <strong>${used} of 3</strong> (approx., based on bookings loaded here).
  Customer will see this booking as cancelled.</div>`}
  <label>Reason *
  <select id="cancelReason">
  <option value="shop_closed">Shop closed</option>
  <option value="barber_unavailable">Barber unavailable</option>
  <option value="customer_request">Customer requested</option>
  <option value="other">Other</option>
  </select></label>
  <label>Note (optional)<textarea id="cancelNote" maxlength="200" rows="2" placeholder="Anything the customer should know?"></textarea></label>
  <div class="modal-actions">
  <button class="btn btn-ghost" data-close-modal>Keep booking</button>
  <button class="btn btn-danger-solid" id="confirmCancelBtn">Yes, cancel booking</button>
  </div>`);
  $('confirmCancelBtn').addEventListener('click', async (ev) => {
  const reason = $('cancelReason').value;
  const note = $('cancelNote').value.trim();
  if (note && hasContactInfo(note)) { toast(CONTACT_MSG); return; }
  const done = busy(ev.target, 'Cancelling…');
  try {
  const { error } = await sb.rpc('partner_cancel_booking', {
  p_booking_id: b.id, p_reason: reason, p_note: note || null
  });
  if (error) throw error;
  closeModal();
  await loadMyData();
  renderDashboard();
  toast('Booking cancelled');
  } catch (e) {
  const msg = String((e && e.message) || '');
  if (isMissingBackend(e)) toast(MIGRATION_MSG);
  else if (/cancel_limit_reached/.test(msg)) toast('Daily cancel limit reached — max 3 cancellations per day. Please contact the Mudizo team if urgent.');
  else if (/booking_not_cancellable/.test(msg)) toast('This booking cannot be cancelled now (maybe already cancelled or past).');
  else if (/not_your_booking/.test(msg)) toast('This booking does not belong to your studio.');
  else if (/invalid_reason/.test(msg)) toast('Please pick a valid reason.');
  else if (/contact_info_not_allowed/.test(msg)) toast(CONTACT_MSG);
  else if (/login_required/.test(msg)) toast('Please login again and try.');
  else toast('Could not cancel — please try again.');
  } finally { done(); }
  });
}

/* Partner day tabs: Today | Tomorrow | Upcoming | Past.
  IST dates (istDateStr) so "tomorrow" matches the server and
  the customer slot picker even on a phone in another timezone. */
function istDatePlus(days) {
  const d = new Date(istDateStr(new Date()) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function partnerDayLists(studioId) {
  const today = istDateStr(new Date());
  const tomorrow = istDatePlus(1);
  const nowTime = new Date().toLocaleTimeString('en-GB',
  { timeZone: 'Asia/Kolkata', hour12: false }).slice(0, 5);
  const mine = myBookings.filter(b => b.studio_id === studioId);
  const byTime = (a, b) =>
  `${a.booking_date} ${a.slot_time}`.localeCompare(`${b.booking_date} ${b.slot_time}`);
  const awaiting = mine
 .filter(b => b.status === 'confirmed' &&
  (b.booking_date < today ||
  (b.booking_date === today && String(b.slot_time).slice(0, 5) <= nowTime)))
 .sort((a, b) => byTime(b, a)).slice(0, 10);
  return {
  today, tomorrow, awaiting,
  lists: {
  today: mine.filter(b => b.status === 'confirmed' &&
  b.booking_date === today &&
  String(b.slot_time).slice(0, 5) > nowTime).sort(byTime),
  tomorrow: mine.filter(b => b.status === 'confirmed' &&
  b.booking_date === tomorrow).sort(byTime),
  upcoming: mine.filter(b => b.status === 'confirmed' &&
  b.booking_date > tomorrow).sort(byTime),
  past: mine.filter(b =>
  ['completed', 'no_show', 'cancelled'].includes(b.status))
 .sort((a, b) => byTime(b, a)).slice(0, 20)
  }
  };
}
function partnerBookingsHtml(studio, mode = 'today') {
  const { today, tomorrow, awaiting, lists } = partnerDayLists(studio.id);
  const allowed = mode === 'today' ? ['today'] : ['tomorrow', 'upcoming', 'past'];
  const active = allowed.includes(partnerDayFilter[studio.id])
 ? partnerDayFilter[studio.id] : allowed[0];
  const tabs = mode === 'today' ? [] : [
  ['tomorrow', 'Tomorrow'], ['upcoming', 'Upcoming'], ['past', 'Past']
  ];
  const heads = {
  today: `Today's bookings · ${fmtDate(today)}`,
  tomorrow: `Tomorrow's bookings · ${fmtDate(tomorrow)}`,
  upcoming: 'Upcoming bookings (after tomorrow)',
  past: 'Past / completed bookings'
  };
  const empty = {
  today: ['No more bookings today', 'New customer bookings for today will appear here. Tomorrow tab shows what is coming next.'],
  tomorrow: ['No bookings tomorrow yet', 'Customers booking for tomorrow will appear here.'],
  upcoming: ['No upcoming bookings', 'Bookings after tomorrow will appear here.'],
  past: ['Nothing here yet', 'Completed, no-show and cancelled bookings will appear here.']
  }[active];
  const barberNames = [...new Set((myBarbers[studio.id] || []).map(b => b.name)
 .concat(lists.today.map(b => b.barbers? b.barbers.name : 'Any barber')))];
  const barberFilter = partnerBarberFilter[studio.id] || 'all';
  let list = lists[active];
  if (mode === 'today' && list.length) list = list.slice(1); // Next Up already shows first
  if (active === 'today' && barberFilter!== 'all') {
  list = list.filter(b =>
  (b.barbers? b.barbers.name : 'Any barber') === barberFilter);
  }
  const barberCounts = {};
  lists.today.forEach(b => {
  const n = b.barbers? b.barbers.name : 'Any barber';
  barberCounts[n] = (barberCounts[n] || 0) + 1;
  });
  return `
  ${mode === 'today' && awaiting.length? `<h3 class="admin-head">To be completed (${awaiting.length})</h3>
  ${awaiting.map(b => bookingCard(b, { outcome: true, cancellable: !!b.is_walk_in })).join('')}` : ''}
  ${mode === 'today' ? '<h3 class="admin-head">Later today</h3>' : '<h3 class="admin-head">Bookings</h3>'}
  ${tabs.length ? `<div class="filter-chips partner-day-tabs" role="tablist" aria-label="Bookings by day">
  ${tabs.map(([key, label]) => `<button type="button" role="tab"
  aria-selected="${String(active === key)}"
  class="filter-chip${active === key? ' is-active' : ''}"
  data-day-filter="${key}" data-studio="${studio.id}">${label}<span class="chip-count">${lists[key].length}</span></button>`).join('')}
  </div>` : ''}
  ${active === 'today' && barberNames.length? `<div class="filter-chips barber-chips" role="group" aria-label="Filter today's bookings by barber">
  <button type="button" class="filter-chip${barberFilter === 'all'? ' is-active' : ''}" data-barber-filter="all" data-studio="${studio.id}">All barbers<span class="chip-count">${lists.today.length}</span></button>
  ${barberNames.map(n => `<button type="button" class="filter-chip${barberFilter === n? ' is-active' : ''}" data-barber-filter="${esc(n)}" data-studio="${studio.id}">${esc(n)}<span class="chip-count">${barberCounts[n] || 0}</span></button>`).join('')}
  </div>` : ''}
  <h4 class="partner-day-head">${esc(heads[active])} <span>· ${list.length} booking${list.length === 1? '' : 's'}${active === 'today' && barberFilter!== 'all'? ' for ' + esc(barberFilter) : ''}</span></h4>
  ${list.length
 ? list.map(b => bookingCard(b, {
  cancellable: b.status === 'confirmed' && b.booking_date >= today,
  statusActions: active !== 'past'
  })).join('')
  : `<div class="empty"><div class="empty-ico">M</div><h3>${empty[0]}</h3><p>${empty[1]}</p></div>`}`;
}

async function togglePopularService(studioId, serviceId, btn) {
  const list = myServices[studioId] || [];
  const svc = list.find(x => String(x.id) === String(serviceId));
  if (!svc) return;
  const turningOn = !svc.is_popular;
  if (turningOn && list.filter(x => x.is_popular).length >= 3) {
    toast('Maximum 3 Popular services — remove one first.'); return;
  }
  const done = busy(btn, 'Saving…');
  try {
    const { error } = await sb.from('services').update({ is_popular: turningOn }).eq('id', serviceId);
    if (error) throw error;
    svc.is_popular = turningOn;
    toast(turningOn ? svc.name + ' marked Popular — shows first for customers.' : svc.name + ' removed from Popular.');
    renderDashboard();
  } catch (e) {
    toast(isMissingBackend(e) ? MIGRATION_MSG : 'Could not save — please try again.');
  } finally { done(); }
}
function todayQuickHtml(studio){
 const barbers=myBarbers[studio.id]||[]; const result=lastDelayResult[studio.id];
 return `<div class="panel today-quick"><h3>Quick actions</h3>
 <div class="quick-grid">
 <button class="btn btn-gold" data-quick-block="30" data-studio="${studio.id}" type="button">Walk-in · 30 min</button>
 <button class="btn btn-ghost" data-quick-block="60" data-studio="${studio.id}" type="button">Walk-in · 60 min</button>
 <button class="btn btn-ghost" data-delay-next="${studio.id}" type="button">Delay next · 15 min</button>
 <button class="btn btn-ghost" data-poster="${studio.id}" type="button">Show walk-in QR</button>
 <button class="btn btn-ghost" data-share-shop="${studio.id}" data-share-name="${esc(studio.name)}" data-share-slug="${esc(studio.slug || studio.id)}" type="button">Share QR link</button>
 </div>
 <p class="quick-qr-note">Walk-in customer? Ask them to scan the QR and book the next available chair.</p>${result?`<p class="delay-result" role="status">${esc(result.text)}</p>`:''}
 ${barbers.length?`<div class="quick-chairs"><strong>Online chair</strong>${barbers.map(b=>{const on=b.online_enabled!==false;return `<div class="quick-chair"><span>${esc(b.name)} · ${on?'On':'Off'}</span><button class="switch" data-barber-online="${b.id}" data-studio="${studio.id}" role="switch" aria-checked="${String(on)}" aria-label="Online chair for ${esc(b.name)}" type="button"></button></div>`}).join('')}</div>`:''}
 </div>`;
}
function waitlistAlertHtml(studio) {
  const rows = waitlistAlerts.filter(a => a.studio_id === studio.id);
  if (!rows.length) return '';
  return rows.map(a => {
    const mins = Math.max(0, Math.round((new Date(a.claim_deadline) - Date.now()) / 60000));
    return `<div class="panel waitlist-alert" role="status"><strong>Slot opened — ${esc(fmtTime(String(a.slot_time).slice(0,5)))}</strong><p>A waiting customer has been notified in the app${a.service_names ? ' for ' + esc(a.service_names) : ''}. They have ${mins} min to claim it — no action needed from you.</p></div>`;
  }).join('');
}
function nextUpHtml(studio, dayLists) {
  const next = [...dayLists.today, ...dayLists.tomorrow][0] || null;
  const todayAll = countableBookings(myBookings.filter(b => b.studio_id === studio.id && b.booking_date === istDateStr(new Date())));
  const completed = todayAll.filter(b => b.status === 'completed');
  const earned = bookingValue(completed);
  if (!next) return `<div class="panel next-up"><p class="next-up-label">Next up</p><p class="empty-note" style="margin:8px 0 12px">No upcoming booking right now. Walk-in customer? Show the QR — they book the next available chair.</p><button class="btn btn-gold" data-poster="${studio.id}" type="button">Show walk-in QR</button></div>`;
  const chairReadySent = bookingStatusFeed.some(r => r.booking_id === next.id && r.kind === 'chair_ready' && bookingStatusSender(r) === 'partner');
  const when = next.booking_date === istDateStr(new Date()) ? 'Today' : 'Tomorrow';
  return `<div class="panel next-up">
  <p class="next-up-label">Next up</p>
  <h3 class="next-up-name">${esc(next.customer_name)} · ${esc(bookingServiceNames(next))}${(() => { const done = myBookings.filter(b => b.studio_id === studio.id && b.status === 'completed' && !b.is_walk_in && String(b.customer_name||'').toLowerCase() === String(next.customer_name||'').toLowerCase()).length; return done >= 1 ? ' <span class="regular-badge">Regular · Visit #' + (done + 1) + '</span>' : ''; })()}</h3>
  <p class="next-up-time">${when} · ${esc(fmtTime(next.slot_time))} · with ${esc(next.barbers ? next.barbers.name : 'Any barber')} · ${inr(next.price)}</p>
  ${next.is_walk_in ? '' : `<div class="next-up-actions">
  <button class="btn btn-gold btn-lg" data-booking-status="chair_ready" data-booking="${next.id}" type="button"${chairReadySent ? ' disabled' : ''}>${chairReadySent ? 'Chair ready sent ✓' : 'Chair ready'}</button>
  <button class="btn btn-ghost btn-lg" data-booking-status="delay_15" data-booking="${next.id}" type="button">15 mins delay</button>
  </div>`}
  </div>`;
}
/* Partner dashboard groups: one anchor bar, existing panels only —
   Today / Schedule / Studio / Insights. No panel is duplicated. */
function partnerGroupNavHtml(studioId) {
  const ic = {
    today: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
    schedule: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    studio: '<path d="M4 20V9l8-5 8 5v11"/><path d="M9 20v-6h6v6"/>',
    insights: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/>'
  };
  const groups = [['today', 'Today'], ['schedule', 'Schedule'],
    ['studio', 'Studio'], ['insights', 'Insights'], ['settings', 'Settings']];
  return `<nav class="dash-groups" aria-label="Studio dashboard sections">${groups.map(([key, label]) =>
    `<button type="button" class="${partnerGroup === key ? 'is-active' : ''}" aria-pressed="${partnerGroup === key}" data-dash-jump="${key}" data-studio="${studioId}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ic[key]}</svg><span>${label}</span></button>`).join('')}</nav>`;
}
const dashGroupHead = (key, studioId, label) =>
  `<h3 class="dash-group-head" id="dash-${key}-${studioId}" tabindex="-1">${label}</h3>`;
function renderDashboard() {
  const body = $('dashboardBody');
  if (currentUser &&!dataLoaded) { body.setAttribute('aria-busy', 'true'); body.innerHTML = skeletonPanels(3, 'Loading your studio…'); return; }
  body.removeAttribute('aria-busy');

  if (!myStudios.length) {
  body.innerHTML = `
  <div class="empty"><div class="empty-ico">M</div>
  <h3>No studio yet</h3>
  <p>Register your studio and the Mudizo team will approve it before customers can book.</p>
  <button class="btn btn-gold" id="dashRegister">Register your studio</button></div>`
  + dangerZoneHtml();
  $('dashRegister').addEventListener('click', () => { showView('landing'); showAuth('register'); });
  bindDangerZone(body);
  watchReveal(body);
  return;
  }

  const today = istDateStr(new Date());
  body.innerHTML = partnerGroupNavHtml(myStudios[0].id) + myStudios.map(studio => {
  const services = myServices[studio.id] || [];
  const dayLists = partnerDayLists(studio.id).lists;
  /* Upcoming = still in the future (today later + tomorrow +
     after). Past confirmed bookings awaiting Complete/No-show
     are shown separately and must not inflate these stats. */
  const live = studio.status === 'approved';
  const st = studioStatus(studio);
  const todayAll = countableBookings(myBookings.filter(b => b.studio_id === studio.id && b.booking_date === today));
  const completedToday = todayAll.filter(b => b.status === 'completed');
  const earnedToday = bookingValue(completedToday);
  const upcomingCount = countableBookings([...dayLists.today, ...dayLists.tomorrow, ...dayLists.upcoming]).length;
  const progressHtml = `<div class="panel today-progress" aria-label="Today's progress"><div class="progress-grid">
  <button type="button" data-progress-jump="insights" data-studio="${studio.id}"><strong>${inr(earnedToday)}</strong><span>Earned</span></button>
  <button type="button" data-progress-jump="today" data-studio="${studio.id}"><strong>${todayAll.filter(b => b.status === 'confirmed' || b.status === 'completed').length}</strong><span>Bookings</span></button>
  <button type="button" data-progress-jump="past" data-studio="${studio.id}"><strong>${completedToday.length}</strong><span>Done</span></button>
  <button type="button" data-progress-jump="upcoming" data-studio="${studio.id}"><strong>${upcomingCount}</strong><span>Upcoming</span></button>
  </div></div>`;
  const walkinBannerHtml = `<button type="button" class="walkin-banner" data-poster="${studio.id}"><span class="walkin-banner-qr" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h3v3h-3zM20 14v.01M14 20v.01M20 20v.01"/></svg></span><span><strong>Walk-in? Scan &amp; join the queue</strong><small>Show the QR — customer books the next available chair</small></span><span class="walkin-banner-arrow" aria-hidden="true">›</span></button>`;
  const settingsRows = [['services','Services & prices','Edit price, Popular, add/remove'],['barbers','Barbers','Online chair, add/remove'],['details','Studio details & photos','Name, address, photos'],['hours','Hours & holidays','Break, weekly off, holidays'],['poster','Walk-in QR poster','Print or share queue link']];
  const studioSettingsHtml = studioPanel ? `<button class="btn btn-ghost btn-sm" data-studio-back type="button">← Studio settings</button>` : `<div class="panel settings-list">${settingsRows.map(([k,t,d])=>`<button type="button" class="settings-row" data-studio-panel="${k}"><span><strong>${t}</strong><small>${d}</small></span><span aria-hidden="true">›</span></button>`).join('')}</div>`;
  return `
  ${partnerGroup === 'today' ? `<section class="dash-group" aria-label="Today">
  ${dashGroupHead('today', studio.id, 'Today')}
  ${waitlistAlertHtml(studio)}
  ${nextUpHtml(studio, dayLists)}
  ${progressHtml}
  ${walkinBannerHtml}
  ${todayQuickHtml(studio)}
  <div class="panel studio-status-card">
  <img src="${esc(imgAt(safeImg(studio.image_url, DEFAULT_PHOTO), 1400))}" srcset="${esc(imgSrcset(safeImg(studio.image_url, DEFAULT_PHOTO), [800, 1200, 1600]))}" sizes="(max-width: 900px) 100vw, 900px" alt="${esc(studio.name)}" loading="eager" decoding="async" fetchpriority="high">
  <div>
  <h3>${esc(studio.name)} ${demoBadge(studio)} <span class="status ${st.cls}">${st.label}</span></h3>
  <p>${esc(studio.area)}${studio.city? ', ' + esc(studio.city) : ''}${studio.pincode? ' – ' + esc(studio.pincode) : ''} · ${esc(studio.hours_label || (fmtTime(studio.open_time) + ' – ' + fmtTime(studio.close_time)))}</p>
  <p><span class="rating">${Number(studio.rating || 0).toFixed(1)} ★</span> ${(studio.review_count || 0).toLocaleString('en-IN')} reviews · From ${inr(studio.starting_price)}</p>
  <p class="${live && studio.is_open? 'open-now' : 'closed-now'}">${live
 ? (studio.is_open? 'Open — customers can book' : 'Closed by you — customers see "Closed"')
  : studio.status === 'pending'
 ? 'Waiting for Mudizo approval — not visible to customers yet'
  : studio.status === 'suspended'
 ? 'Suspended by admin — customers cannot book. Contact the Mudizo team for details.'
  : 'Not approved — contact the Mudizo team for details'}</p>
  </div>
  <div class="toggle-row">
  <span class="toggle-label" id="openToggleLabel-${studio.id}">${studio.is_open? 'Studio open' : 'Studio closed'}</span>
  <button class="switch" data-toggle-open="${studio.id}" role="switch" aria-checked="${String(!!studio.is_open)}" aria-labelledby="openToggleLabel-${studio.id}"${studio.status === 'suspended'? ' disabled' : ''}></button>
  </div>
  </div>

  ${walkInPanelHtml(studio)}
  ${partnerBookingsHtml(studio, 'today')}
  </section>` : ''}

  ${partnerGroup === 'schedule' ? `<section class="dash-group" aria-label="Schedule">
  ${dashGroupHead('schedule', studio.id, 'Schedule')}
  ${calendarPanelHtml(studio)}
  ${partnerBookingsHtml(studio, 'schedule')}
  </section>` : ''}

  ${partnerGroup === 'studio' ? `<section class="dash-group" aria-label="Studio">
  ${dashGroupHead('studio', studio.id, 'Studio settings')}
  ${studioSettingsHtml}
  ${studioPanel === 'hours' ? holidayPanelHtml(studio) : ''}
  ${studioPanel === 'poster' ? `<div class="panel poster-panel">
  <h3>Walk-in QR poster</h3>
  <p style="color:var(--muted);font-size:.9rem">Keep it at the counter / mirror. Walk-in customers scan and book the next available chair.</p>
  <button class="btn btn-gold" data-poster="${studio.id}" type="button">Show poster to print / download</button>
  <button class="btn btn-ghost" data-share-shop="${studio.id}" data-share-name="${esc(studio.name)}" data-share-slug="${esc(studio.slug || studio.id)}" type="button">Share QR link on WhatsApp</button>
  </div>` : ''}

  ${studioPanel === 'details' ? `<div class="panel edit-panel"><h3>Studio details &amp; photos</h3>${verificationPanelHtml(studio)}${editFormHtml(studio)}</div>` : ''}

  ${studioPanel === 'services' ? `<div class="panel">
  <h3>Services &amp; prices</h3>
  <p style="color:var(--muted);font-size:.9rem;margin-bottom:8px">${services.length
 ? 'Edit a price and save — customers see the new price. Mark up to 3 services Popular; they show first.'
  : 'Add at least one service so customers can book online.'}</p>
  ${services.map(s => `
  <div class="price-edit-row">
  <div><strong>${esc(s.name)}${s.is_popular ? ' <span class="popular-badge">Popular</span>' : ''}</strong><p>${s.duration_min} mins</p>
  <button class="btn btn-ghost btn-sm" data-popular-service="${s.id}" data-studio="${studio.id}" type="button">${s.is_popular ? 'Remove Popular' : 'Mark Popular'}</button></div>
  <span class="price-input">₹<input type="number" min="50" max="10000" value="${s.price}" data-price-for="${s.id}" aria-label="Price for ${esc(s.name)}"></span>
  <button class="btn btn-ghost btn-sm" data-remove-service="${s.id}" data-studio="${studio.id}" aria-label="Remove ${esc(s.name)}">Remove</button>
  </div>`).join('')}
  ${services.length? `<button class="btn btn-gold btn-block" data-save-prices="${studio.id}" style="margin-top:16px">Save prices</button>` : ''}
  <h3 style="margin-top:22px">Add a service</h3>
  <div class="add-row">
  <input type="text" maxlength="60" placeholder="Service name (e.g. Beard Trim)" data-new-service-name="${studio.id}" aria-label="New service name">
  <input type="number" min="50" max="10000" placeholder="₹ Price" data-new-service-price="${studio.id}" aria-label="New service price">
  <input type="number" min="10" max="240" step="5" value="30" data-new-service-duration="${studio.id}" aria-label="Duration in minutes">
  <button class="btn btn-gold" data-add-service="${studio.id}">Add service</button>
  </div>
  </div>` : ''}
  ${studioPanel === 'barbers' ? `<div class="panel"><h3>Barbers</h3>
  <p style="color:var(--muted);font-size:.9rem;margin-bottom:8px">Keep at least one barber online so customers can book. Turn a barber off to keep that chair for walk-ins only.</p>
  ${(myBarbers[studio.id] || []).length? (myBarbers[studio.id] || []).map(b => {
  const online = b.online_enabled !== false;
  return `
  <div class="price-edit-row barber-row${online ? '' : ' is-offline'}">
  <div class="barber-main"><strong>${esc(b.name)}</strong><p>${esc(b.role || 'Barber')}</p>
  <p class="online-chair-label">Online chair — accepts online bookings</p></div>
  <div class="barber-online"><span class="online-state">${online ? 'On' : 'Off'}</span>
  <button class="switch" data-barber-online="${b.id}" data-studio="${studio.id}" role="switch" aria-checked="${String(online)}" aria-label="Online chair — accepts online bookings for ${esc(b.name)}" type="button"></button></div>
  <button class="btn btn-ghost btn-sm" data-remove-barber="${b.id}" data-studio="${studio.id}" aria-label="Remove ${esc(b.name)}">Remove</button>
  </div>`; }).join('') : '<p class="empty-note">No barbers yet — add yourself so customers can pick a barber.</p>'}
  <div class="add-row" style="margin-top:12px">
  <input type="text" maxlength="60" placeholder="Barber name" data-new-barber-name="${studio.id}" aria-label="New barber name">
  <input type="text" maxlength="40" placeholder="Role (e.g. Senior Barber)" data-new-barber-role="${studio.id}" aria-label="New barber role">
  <button class="btn btn-gold" data-add-barber="${studio.id}">Add barber</button>
  </div>
  </div>` : ''}
  </section>` : ''}

  ${partnerGroup === 'insights' ? `<section class="dash-group" aria-label="Insights">
  ${dashGroupHead('insights', studio.id, 'Insights')}
  ${earningsPanelHtml(studio)}
  ${customerListPanelHtml(studio)}
  ${reviewsPanelHtml(studio)}
  </section>` : ''}
  ${partnerGroup === 'settings' ? `<section class="dash-group" aria-label="Settings">${dashGroupHead('settings', studio.id, 'Settings')}
  <div class="panel settings-list">
  <div class="settings-row"><span><strong>Account</strong><small>${esc(currentUser ? currentUser.email : '')}</small></span></div>
  <button type="button" class="settings-row" id="settingsTheme"><span><strong>Theme</strong><small>${document.documentElement.dataset.theme === 'dark' ? 'Dark' : 'Light'} — tap to change</small></span><span>›</span></button>
  <button type="button" class="settings-row" data-nav="about"><span><strong>About Mudizo</strong><small>Trust, privacy and how Mudizo works</small></span><span>›</span></button>
  <button type="button" class="settings-row" id="settingsLogout"><span><strong>Logout</strong><small>Sign out of partner</small></span><span>›</span></button>
  </div>
  ${alertPanelHtml()}
  </section>` : ''}`;
  }).join('') + (partnerGroup === 'studio' ? `
  <div class="btn-row" style="margin-top:8px;margin-bottom:24px">
  <button class="btn btn-ghost" id="dashRegisterAnother">+ Register another studio</button>
  </div>` : partnerGroup === 'settings' ? dangerZoneHtml() : '');

  body.querySelectorAll('[data-dash-jump]').forEach(btn =>
  btn.addEventListener('click', () => {
    partnerGroup = btn.dataset.dashJump; studioPanel = null;
    renderDashboard(); window.scrollTo({ top: 0, behavior: 'auto' });
  }));
  body.querySelectorAll('[data-progress-jump]').forEach(btn =>
  btn.addEventListener('click', () => {
    const k = btn.dataset.progressJump;
    if (k === 'past' || k === 'upcoming') { partnerDayFilter[btn.dataset.studio] = k; goPartnerGroup('schedule'); }
    else goPartnerGroup(k);
  }));
  body.querySelectorAll('[data-studio-panel]').forEach(btn =>
  btn.addEventListener('click', () => { studioPanel = btn.dataset.studioPanel; renderDashboard(); window.scrollTo({top:0}); }));
  body.querySelectorAll('[data-studio-back]').forEach(btn =>
  btn.addEventListener('click', () => { studioPanel = null; renderDashboard(); window.scrollTo({top:0}); }));
  const stTheme = $('settingsTheme'); if (stTheme) stTheme.addEventListener('click', () => { if (window.__mudizoTogglePartnerTheme) window.__mudizoTogglePartnerTheme(); renderDashboard(); });
  const stLogout = $('settingsLogout'); if (stLogout) stLogout.addEventListener('click', logout); bindNav(body);
  body.querySelectorAll('[data-toggle-open]').forEach(btn =>
  btn.addEventListener('click', () => toggleOpen(btn.dataset.toggleOpen, btn)));
  body.querySelectorAll('[data-save-prices]').forEach(btn =>
  btn.addEventListener('click', () => savePrices(btn.dataset.savePrices, btn)));
  body.querySelectorAll('[data-share-shop]').forEach(btn =>
  btn.addEventListener('click', () => {
    const url = 'https://mudizo.vercel.app/customer/?studio=' + encodeURIComponent(btn.dataset.shareSlug) + '&walkin=1';
    window.open('https://wa.me/?text=' + encodeURIComponent(btn.dataset.shareName + ' — scan & join the queue on Mudizo, book the next available chair: ' + url), '_blank', 'noopener');
  }));
  body.querySelectorAll('[data-popular-service]').forEach(btn =>
  btn.addEventListener('click', () => togglePopularService(btn.dataset.studio, btn.dataset.popularService, btn)));
  body.querySelectorAll('[data-add-service]').forEach(btn =>
  btn.addEventListener('click', () => addService(btn.dataset.addService, btn)));
  body.querySelectorAll('[data-remove-service]').forEach(btn =>
  btn.addEventListener('click', () => removeRow('services', btn.dataset.removeService, btn, 'Service removed')));
  body.querySelectorAll('[data-add-barber]').forEach(btn =>
  btn.addEventListener('click', () => addBarber(btn.dataset.addBarber, btn)));
  body.querySelectorAll('[data-remove-barber]').forEach(btn =>
  btn.addEventListener('click', () => removeRow('barbers', btn.dataset.removeBarber, btn, 'Barber removed')));
  body.querySelectorAll('[data-day-filter]').forEach(btn =>
  btn.addEventListener('click', () => {
  const studioId = btn.dataset.studio;
  const prev = partnerDayFilter[studioId] || 'today';
  const next = btn.dataset.dayFilter;
  if (next !== prev && !navRestoring) {
    navPush('day-tab', () => {
      partnerDayFilter[studioId] = prev;
      renderDashboard();
    });
  }
  partnerDayFilter[studioId] = next;
  renderDashboard();
  }));
  bindFeaturePanels(body);
  body.querySelectorAll('[data-cancel-booking]').forEach(btn =>
  btn.addEventListener('click', () => openCancelModal(btn.dataset.cancelBooking)));
  body.querySelectorAll('[data-outcome]').forEach(btn =>
  btn.addEventListener('click', () => markOutcome(btn.dataset.booking, btn.dataset.outcome, btn)));
  body.querySelectorAll('[data-save-studio]').forEach(btn =>
  btn.addEventListener('click', () => saveStudioDetails(btn.dataset.saveStudio, btn)));
  body.querySelectorAll('[data-photo-add]').forEach(input =>
  input.addEventListener('change', () => addDashboardPhotos(input.dataset.photoAdd, input)));
  body.querySelectorAll('[data-use-location]').forEach(btn =>
  btn.addEventListener('click', () => {
  const studioId = btn.dataset.useLocation;
  const status = body.querySelector(`[data-location-status="${studioId}"]`);
  useMyLocation(btn, status, (lat, lng) => {
  body.querySelector(`[data-edit-field="latitude"][data-studio="${studioId}"]`).value = lat;
  body.querySelector(`[data-edit-field="longitude"][data-studio="${studioId}"]`).value = lng;
  });
  }));
  myStudios.forEach(renderPhotoManager);
  const reg = $('dashRegisterAnother');
  if (reg) reg.addEventListener('click', () => { showView('landing'); showAuth('register'); });
  bindDangerZone(body);
  watchReveal(body);
  refreshChrome();
}

async function toggleOpen(studioId, btn) {
  const studio = myStudios.find(s => s.id === studioId);
  if (!studio) return;
  btn.disabled = true;
  const { error } = await sb.from('studios')
 .update({ is_open:!studio.is_open }).eq('id', studioId);
  btn.disabled = false;
  if (error) { toast('Could not update — please try again.'); return; }
  studio.is_open =!studio.is_open;
  toast(studio.is_open
 ? 'Studio open — customers can book again'
  : 'Studio marked closed — customer site now shows "Closed"');
  renderDashboard(); /* in place — no scroll change */
}

async function savePrices(studioId, btn) {
  const inputs = [...document.querySelectorAll('[data-price-for]')]
 .filter(i => (myServices[studioId] || []).some(s => s.id === i.dataset.priceFor));
  const updates = [];
  for (const input of inputs) {
  const price = Number(input.value);
  if (!price || price < 50 || price > 10000) {
  toast('Prices must be between ₹50 and ₹10,000');
  return;
  }
  updates.push({ id: input.dataset.priceFor, price });
  }
  const done = busy(btn, 'Saving…');
  try {
  for (const u of updates) {
  const { error } = await sb.from('services').update({ price: u.price }).eq('id', u.id);
  if (error) throw error;
  }
  toast('Prices saved — live on the customer site');
  await loadMyData();
  renderDashboard();
  } catch (e) {
  toast('Could not save prices — please try again.');
  } finally { done(); }
}

/* ---------- Services & barbers (own studio, RLS-enforced) ---------- */
async function addService(studioId, btn) {
  const name = document.querySelector(`[data-new-service-name="${studioId}"]`).value.trim();
  const price = Number(document.querySelector(`[data-new-service-price="${studioId}"]`).value);
  const duration = Number(document.querySelector(`[data-new-service-duration="${studioId}"]`).value);
  if (name.length < 3 || name.length > 60) { toast('Enter a service name (3–60 letters)'); return; }
  if (!price || price < 50 || price > 10000) { toast('Price must be between ₹50 and ₹10,000'); return; }
  if (!duration || duration < 10 || duration > 240) { toast('Duration must be 10–240 minutes'); return; }
  const done = busy(btn, 'Adding…');
  const { error } = await sb.from('services').insert({
  studio_id: studioId, name, price, duration_min: duration, is_active: true
  });
  done();
  if (error) { toast('Could not add service — please try again.'); return; }
  toast('Service added — live on the customer site');
  await loadMyData();
  renderDashboard(); /* in place — no scroll change */
}

async function addBarber(studioId, btn) {
  const name = document.querySelector(`[data-new-barber-name="${studioId}"]`).value.trim();
  const role = document.querySelector(`[data-new-barber-role="${studioId}"]`).value.trim();
  if (name.length < 2 || name.length > 60) { toast('Enter the barber name'); return; }
  const done = busy(btn, 'Adding…');
  const { error } = await sb.from('barbers').insert({
  studio_id: studioId, name, role: role || 'Barber', rating: 0, is_active: true
  });
  done();
  if (error) { toast('Could not add barber — please try again.'); return; }
  toast('Barber added');
  await loadMyData();
  renderDashboard();
}

/* Deactivate instead of delete: old bookings keep their reference. */
async function removeRow(table, id, btn, msg) {
  const done = busy(btn, '…');
  const { error } = await sb.from(table).update({ is_active: false }).eq('id', id);
  done();
  if (error) { toast('Could not remove — please try again.'); return; }
  toast(msg);
  await loadMyData();
  renderDashboard();
}

/* Dedicated online chair: off = walk-in-only chair. At least
  one barber should stay online — warn before turning the last
  one off, but allow it. */
async function setBarberOnline(barberId, studioId, btn) {
  const barbers = myBarbers[studioId] || [];
  const barber = barbers.find(b => b.id === barberId);
  if (!barber) return;
  const next = barber.online_enabled === false;
  if (!next) {
    const onlineCount = barbers.filter(b => b.online_enabled !== false).length;
    if (onlineCount <= 1 && !window.confirm(
      `Warning: ${barber.name} is the last online chair.\n\n` +
      'If you turn this off, customers cannot book online at this studio ' +
      '(walk-ins still work). Keep at least one barber online if you want ' +
      'online bookings.\n\nTurn it off anyway?')) return;
  }
  btn.disabled = true;
  try {
    const { error } = await sb.rpc('partner_set_barber_online',
      { p_barber_id: barberId, p_enabled: next });
    if (error) throw error;
    barber.online_enabled = next;
    toast(next
      ? `${barber.name} is online — customers can book this chair.`
      : `${barber.name} is offline for online booking — walk-ins only.`);
    renderDashboard(); /* in place — no scroll change */
  } catch (e) {
    btn.disabled = false;
    toast(isMissingBackend(e) ? MIGRATION_MSG
      : 'Could not update — please try again.');
  }
}

/* ---------- Admin only — app-style overview + tabs ----------
  Reference style: partner (stat cards, status chips,
  prominent pending approvals) + ticket (ticket-style
  booking cards, date grouping). Shops, bookings and blocked
  customers live in separate tabs — never one mixed list. */
const ADMIN_FILTERS = [
  ['all', 'All'], ['pending', 'Pending'], ['live', 'Live'],
  ['demo', 'Demo'], ['suspended', 'Suspended']
];
function adminShopInFilter(s, key) {
  if (key === 'all') return true;
  if (key === 'live') return s.status === 'approved';
  if (key === 'demo') return s.is_demo === true;
  return s.status === key;
}
const ADMIN_BOOKING_FILTERS = [
  ['today', 'Today'], ['upcoming', 'Upcoming'], ['completed', 'Completed'],
  ['cancelled', 'Cancelled'], ['no_show', 'No-show'], ['all', 'All']
];
function adminToday() { return istDateStr(new Date()); }
function adminDatePlus(days) {
  const d = new Date(adminToday() + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function adminStudioBookings(studioId) {
  return adminData.bookings.filter(b => b.studio_id === studioId);
}
function adminShopStatus(s) {
  if (s.status === 'pending') return { label: 'Pending', cls: 'pending' };
  if (s.status === 'approved') return { label: 'Live', cls: 'approved' };
  if (s.status === 'suspended') return { label: 'Suspended', cls: 'suspended' };
  return { label: 'Rejected', cls: 'rejected' };
}
function adminBookingStatus(b) {
  const map = {
  confirmed: ['Confirmed', 'confirmed'],
  completed: ['✓ Completed', 'completed'],
  cancelled: ['Cancelled', 'cancelled'],
  no_show: ['No-show', 'no_show']
  };
  const [label, cls] = map[b.status] || [cap(String(b.status || '')), String(b.status || '')];
  return { label, cls };
}
/* Approve gate: a studio cannot go live missing the basics. */
function studioMissingForApproval(s) {
  const missing = [];
  if (!s.address || String(s.address).trim().length < 10) missing.push('full address');
  if (s.latitude == null || s.longitude == null) missing.push('map location (latitude/longitude)');
  if (!s.open_time || !s.close_time || String(s.close_time) <= String(s.open_time)) missing.push('opening hours');
  if (!(adminData.services[s.id] || []).some(x => x.is_active)) missing.push('at least 1 service');
  if (!(adminData.barbers[s.id] || []).some(x => x.is_active)) missing.push('at least 1 barber');
  return missing;
}
function adminActionButtons(s, small = true) {
  const cls = small? 'btn-sm' : '';
  const btns = [`<button class="btn btn-ghost ${cls}" data-admin-view="${s.id}">View</button>`];
  if (s.status === 'pending') {
  const missing = studioMissingForApproval(s);
  btns.push(missing.length
    ? `<button class="btn btn-gold ${cls}" data-admin-approve-blocked="${s.id}" aria-disabled="true" title="Missing: ${esc(missing.join(', '))}">✓ Approve</button>`
    : `<button class="btn btn-gold ${cls}" data-admin-status="approved" data-studio="${s.id}">✓ Approve</button>`);
  btns.push(`<button class="btn btn-danger ${cls}" data-admin-status="rejected" data-studio="${s.id}">Reject</button>`);
  } else if (s.status === 'approved') {
  btns.push(`<button class="btn btn-danger ${cls}" data-admin-status="suspended" data-studio="${s.id}">Suspend</button>`);
  } else if (s.status === 'suspended') {
  btns.push(`<button class="btn btn-gold ${cls}" data-admin-status="approved" data-studio="${s.id}">Reactivate</button>`);
  } else if (s.status === 'rejected') {
  const missing = studioMissingForApproval(s);
  btns.push(missing.length
    ? `<button class="btn btn-gold ${cls}" data-admin-approve-blocked="${s.id}" aria-disabled="true" title="Missing: ${esc(missing.join(', '))}">Approve</button>`
    : `<button class="btn btn-gold ${cls}" data-admin-status="approved" data-studio="${s.id}">Approve</button>`);
  }
  btns.push(`<button class="btn btn-ghost ${cls}" data-admin-demo="${s.id}" data-demo-next="${s.is_demo === true ? '0' : '1'}">${s.is_demo === true ? 'Mark real' : 'Mark demo'}</button>`);
  if (small) btns.push(`<button class="btn btn-ghost ${cls}" data-admin-edit-btn="${s.id}">Edit</button>`);
  return btns.join('');
}
function bindAdminButtons(root) {
  if (!root) return;
  root.querySelectorAll('[data-admin-view]').forEach(btn =>
  btn.addEventListener('click', () => openAdminStudio(btn.dataset.adminView)));
  root.querySelectorAll('[data-admin-status]').forEach(btn =>
  btn.addEventListener('click', () => setStatus(btn.dataset.studio, btn.dataset.adminStatus, btn)));
  root.querySelectorAll('[data-admin-approve-blocked]').forEach(btn =>
  btn.addEventListener('click', () => {
    const st = adminData.studios.find(x => x.id === btn.dataset.adminApproveBlocked);
    const missing = st ? studioMissingForApproval(st) : [];
    toast('Cannot approve yet — missing: ' + missing.join(', ') + '. Ask the owner to complete these, or Edit the studio.');
  }));
  root.querySelectorAll('[data-admin-edit-btn]').forEach(btn =>
  btn.addEventListener('click', () => openAdminEdit(btn.dataset.adminEditBtn)));
  root.querySelectorAll('[data-admin-demo]').forEach(btn =>
  btn.addEventListener('click', () => setStudioDemo(btn.dataset.adminDemo, btn.dataset.demoNext === '1', btn)));
}
/* ----- Tabs ----- */
function setAdminTab(tab, opts = {}) {
  let next = ['shops', 'bookings', 'feedback', 'report', 'blocked', 'customers', 'reviews', 'audit', 'admins'].includes(tab)? tab : 'shops';
  if (next === 'admins' && !isSuperAdmin()) next = 'shops';
  if (!navRestoring && opts.push && next !== adminTab) {
    const prev = adminTab;
    navPush('admin-tab', () => setAdminTab(prev));
  }
  adminTab = next;
  let customerSearchTimer = null;
  const custSearchEl = $('adminCustomerSearch');
  if (custSearchEl && !custSearchEl.dataset.bound) {
  custSearchEl.dataset.bound = '1';
  custSearchEl.addEventListener('input', (ev) => {
  adminCustomerSearch = ev.target.value;
  clearTimeout(customerSearchTimer);
  customerSearchTimer = setTimeout(async () => {
    if (!isAdmin()) return;
    await loadAdminData();
    renderAdminCustomersTab();
    const el = $('adminCustomerSearch');
    if (el && document.activeElement !== el) { el.focus(); }
  }, 450);
  });
  }
  syncAdminWorkspaceTabs();
  document.querySelectorAll('[data-admin-tab]').forEach(btn => {
  const active = btn.dataset.adminTab === adminTab;
  btn.classList.toggle('is-active', active);
  btn.setAttribute('aria-selected', String(active));
  });
  $('adminPanelShops').hidden = adminTab!== 'shops';
  $('adminPanelBookings').hidden = adminTab!== 'bookings';
  $('adminPanelFeedback').hidden = adminTab!== 'feedback';
  $('adminPanelReport').hidden = adminTab!== 'report';
  $('adminPanelBlocked').hidden = adminTab!== 'blocked';
  $('adminPanelCustomers').hidden = adminTab!== 'customers';
  $('adminPanelReviews').hidden = adminTab!== 'reviews';
  $('adminPanelAudit').hidden = adminTab!== 'audit';
  const adminsPanel = $('adminPanelAdmins');
  if (adminsPanel) adminsPanel.hidden = adminTab!== 'admins';
}
function adminGo(tab, opts = {}) {
  if (opts.shopFilter) { adminFilter = opts.shopFilter; adminFilterChosen = true; }
  if (opts.bookingFilter) adminBookingFilter = opts.bookingFilter;
  setAdminTab(tab, { push: true });
  if (adminData) { renderAdminStats(); renderAdminShopsTab(); renderAdminBookingsTab(); renderAdminFeedbackTab(); renderAdminReportTab(); renderAdminCustomersTab(); renderAdminReviewsTab(); renderAdminAuditTab(); renderAdminAdminsTab(); }
  const tabs = document.querySelector('.admin-tabs');
  if (tabs) tabs.scrollIntoView({ behavior: reducedMotion()? 'auto' : 'smooth', block: 'start' });
}
/* ----- Overview stat cards (partner style) ----- */
function adminOverview() {
  const today = adminToday();
  const { studios, pending, bookings } = adminData;
  const todays = bookings.filter(b => b.booking_date === today && b.status!== 'cancelled');
  const upcoming = bookings.filter(b => b.status === 'confirmed' && b.booking_date >= today);
  const completedToday = bookings.filter(b => b.booking_date === today && b.status === 'completed');
  const demoIds = new Set(studios.filter(s => s.is_demo === true).map(s => s.id));
  const revenueToday = bookings
 .filter(b => b.booking_date === today && (b.status === 'completed' || b.status === 'confirmed') && !demoIds.has(b.studio_id))
 .reduce((sum, b) => sum + (Number(b.price) || 0), 0);
  const demoRevenueToday = bookings
 .filter(b => b.booking_date === today && (b.status === 'completed' || b.status === 'confirmed') && demoIds.has(b.studio_id))
 .reduce((sum, b) => sum + (Number(b.price) || 0), 0);
  return {
  totalShops: studios.length,
  liveShops: studios.filter(s => s.status === 'approved').length,
  pending: pending.length,
  todays: todays.length,
  upcoming: upcoming.length,
  completedToday: completedToday.length,
  revenueToday, demoRevenueToday,
  blocked: (adminData.blockedCustomers || []).length,
  newFeedback: (adminData.feedback || []).filter(f => f.status === 'new').length,
  deleteRequests: (adminData.deleteRequests || []).filter(r => r.status === 'pending').length
  };
}
function renderAdminStats() {
  const o = adminOverview();
  const card = (value, label, sub, go, extra = '') => `
  <button type="button" class="admin-stat admin-stat-btn ${extra}" data-admin-go="${go}">
  <strong>${value}</strong><span>${label}</span>${sub? `<small>${sub}</small>` : ''}
  </button>`;
  $('adminStats').innerHTML =
  card(o.totalShops, 'Total shops', `${o.liveShops} live`, 'shops:all') +
  card(o.pending, 'Pending approval', o.pending? 'Tap to review' : 'All caught up', 'shops:pending', o.pending? 'is-alert' : '') +
  card(o.todays, "Today's bookings", 'Tap to see today', 'bookings:today') +
  card(o.upcoming, 'Upcoming', 'Confirmed, today onwards', 'bookings:upcoming') +
  card(o.completedToday, 'Completed today', '', 'bookings:completed') +
  card(o.newFeedback, 'New feedback', o.newFeedback? 'Tap to read & reply' : 'All caught up', 'feedback:all', o.newFeedback? 'is-alert' : '') +
  card(inr(o.revenueToday), "Today's value (real studios)", o.demoRevenueToday ? 'Demo excluded: ' + inr(o.demoRevenueToday) : 'Pay at shop · demo excluded', 'bookings:today') +
  card(o.deleteRequests, 'Delete requests',
    isSuperAdmin()
      ? (o.deleteRequests? 'Tap to approve / reject' : 'None waiting')
      : (o.deleteRequests? 'Waiting for super admin' : 'None'),
    isSuperAdmin()? 'admins:all' : 'shops:all',
    o.deleteRequests? 'is-alert' : '');
  $('adminStats').querySelectorAll('[data-admin-go]').forEach(btn =>
  btn.addEventListener('click', () => {
  const [tab, filter] = btn.dataset.adminGo.split(':');
  if (tab === 'shops') adminGo('shops', { shopFilter: filter });
  else if (tab === 'admins') adminGo('admins');
  else if (tab === 'feedback') adminGo('feedback');
  else if (tab === 'report') adminGo('report');
  else adminGo('bookings', { bookingFilter: filter });
  }));
  const setBadge = (id, n) => { const el = $(id); el.hidden =!n; el.textContent = n; };
  setBadge('adminShopsBadge', o.pending);
  setBadge('adminBookingsBadge', o.todays);
  setBadge('adminBlockedBadge', o.blocked);
  setBadge('adminFeedbackBadge', o.newFeedback);
  setBadge('adminAdminsBadge', o.deleteRequests);
  renderShowDemoToggle();
}
/* ----- Shops tab ----- */
function adminShopCard(s) {
  const st = adminShopStatus(s);
  const today = adminToday();
  const todayBk = adminStudioBookings(s.id)
    .filter(b => b.booking_date === today && b.status !== 'cancelled').length;
  const review = s.status === 'pending' || s.status === 'rejected';
  return `<article class="admin-shop-card admin-shop-row status-${esc(s.status)}">
  <img class="admin-shop-photo" src="${esc(imgAt(safeImg(s.image_url, DEFAULT_PHOTO), 300))}" alt="${esc(s.name)}" loading="lazy" decoding="async">
  <div class="admin-shop-main">
  <strong class="admin-shop-name">${esc(s.name)} ${demoBadge(s)}</strong>
  <p class="booking-meta admin-shop-meta"><span class="status ${st.cls}">${st.label}</span>
  <span>${esc(s.area || '')} · ${s.is_open ? 'Open' : 'Closed'} · Today ${todayBk}</span></p>
  </div>
  <button class="btn ${review ? 'btn-gold' : 'btn-ghost'} btn-sm admin-manage-btn" data-admin-view="${s.id}">${review ? 'Review' : 'Manage'}</button>
  </article>`;
}
function adminShopMatches(s, q) {
  if (!q) return true;
  return [s.name, s.area, s.city, s.owner_name, s.phone, s.whatsapp]
 .some(v => String(v || '').toLowerCase().includes(q));
}
function renderAdminShopsTab() {
  if (!adminData) return;
  renderOwnDeleteRequests();
  const q = adminSearch.trim().toLowerCase();
  const search = $('adminSearch');
  if (search && search.value !== adminSearch) search.value = adminSearch;
  renderAdminChips();
  /* Pending first on All, then the rest — one simple list. */
  const list = adminData.studios
    .filter(s => adminShopInFilter(s, adminFilter) && adminShopMatches(s, q))
    .sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1));
  $('allStudios').innerHTML = list.length
    ? list.map(adminShopCard).join('')
    : `<div class="empty"><div class="empty-ico">M</div><h3>No shops found</h3><p>${q ? 'Try a different search.' : 'No shops in this group yet.'}</p></div>`;
  bindAdminButtons($('allStudios'));
}
function renderAdminChips() {
  const wrap = $('adminChips');
  if (!adminData) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = ADMIN_FILTERS.map(([key, label]) => {
  const count = adminData.studios.filter(s => adminShopInFilter(s, key)).length;
  return `<button class="filter-chip${adminFilter === key? ' is-active' : ''}" data-admin-filter="${key}">${label}<span class="chip-count">${count}</span></button>`;
  }).join('');
  wrap.querySelectorAll('[data-admin-filter]').forEach(btn =>
  btn.addEventListener('click', () => {
  adminFilter = btn.dataset.adminFilter; adminFilterChosen = true;
  renderAdminShopsTab();
  }));
}
/* ----- Bookings tab (ticket ticket style) ----- */
function adminBookingInFilter(b, filter) {
  const today = adminToday();
  if (filter === 'today') return b.booking_date === today;
  if (filter === 'upcoming') return b.status === 'confirmed' && b.booking_date >= today;
  if (filter === 'all') return true;
  return b.status === filter;
}
function adminBookingMatches(b, q) {
  if (!q) return true;
  return [b.customer_name, b.customer_mobile, b.booking_code,
  b.studios? b.studios.name : '', b.studios? b.studios.area : '',
  bookingServiceNames(b)]
 .some(v => String(v || '').toLowerCase().includes(q));
}
function adminBookingCard(b) {
  const st = adminBookingStatus(b);
  const today = adminToday();
  const d = new Date(b.booking_date + 'T00:00:00');
  const dayLabel = b.booking_date === today? 'Today'
  : b.booking_date === adminDatePlus(1)? 'Tomorrow'
  : d.toLocaleDateString('en-IN', { weekday: 'short' });
  const dateLabel = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const phoneDigits = digits10(b.customer_mobile);
  const cancellable = b.status === 'confirmed' && b.booking_date >= today;
  return `<article class="admin-ticket ${esc(b.status)}">
  <div class="admin-ticket-when">
  <small>${esc(dayLabel)}</small>
  <strong>${esc(dateLabel)}</strong>
  <span>${esc(fmtTime(b.slot_time))}</span>
  <small>${esc(bookingDuration(b))} mins</small>
  </div>
  <div class="admin-ticket-main">
  <div class="booking-head" style="margin-bottom:2px">
  <strong class="admin-ticket-shop">${esc(b.studios? b.studios.name : 'Studio')}${b.studios && b.studios.area? ' · ' + esc(b.studios.area) : ''}</strong>
  <span class="status ${st.cls}">${st.label}</span>
  </div>
  <p class="booking-meta">${esc(bookingServiceNames(b))} · ${esc(bookingTimeRange(b))}</p>
  ${bookingServicesDetailHtml(b)}
  <p class="booking-meta">${esc(b.customer_name)}${b.is_walk_in? ' <span class="walkin-badge">Walk-in</span>' : ''}${b.booked_for_name? ` · For <strong>${esc(b.booked_for_name)}</strong>` : ''} · ${esc(b.customer_mobile || 'no mobile (walk-in)')}${b.customer_is_new && !b.is_walk_in? ' <span class="new-customer-badge">New customer</span>' : ''}
  ${phoneDigits? `<a class="admin-contact-btn" href="tel:+91${phoneDigits}">Call</a> <a class="admin-contact-btn" href="https://wa.me/91${phoneDigits}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</p>
  <p class="booking-meta">Barber: ${esc(b.barbers? b.barbers.name : 'Any barber')} · ${esc(b.booking_code)} · <strong class="admin-ticket-amount">${inr(b.price)}</strong> <span>(pay at shop)</span></p>
  ${b.customer_note? `<p class="booking-note">Customer note: ${esc(b.customer_note)}</p>` : ''}
  ${b.partner_message? `<p class="booking-note">Studio message: ${esc(b.partner_message)}</p>` : ''}
  ${b.status === 'cancelled' && cancelReasonLabel(b)? `<p class="booking-meta cancel-reason">${esc(cancelReasonLabel(b))}</p>` : ''}
  ${cancellable? `<div class="booking-actions"><button class="btn btn-danger btn-sm" data-admin-cancel="${b.id}">Cancel booking</button></div>` : ''}
  </div>
  </article>`;
}
function renderAdminBookingChips() {
  const wrap = $('adminBookingChips');
  if (!adminData) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = ADMIN_BOOKING_FILTERS.map(([key, label]) => {
  const count = adminData.bookings.filter(b => adminBookingInFilter(b, key)).length;
  return `<button class="filter-chip${adminBookingFilter === key? ' is-active' : ''}" data-admin-booking-filter="${key}">${label}<span class="chip-count">${count}</span></button>`;
  }).join('');
  wrap.querySelectorAll('[data-admin-booking-filter]').forEach(btn =>
  btn.addEventListener('click', () => {
  adminBookingFilter = btn.dataset.adminBookingFilter;
  renderAdminBookingsTab();
  }));
}
function renderAdminBookingsTab() {
  if (!adminData) return;
  const search = $('adminBookingSearch');
  if (search.value!== adminBookingSearch) search.value = adminBookingSearch;
  renderAdminBookingChips();
  const q = adminBookingSearch.trim().toLowerCase();
  const asc = adminBookingFilter === 'today' || adminBookingFilter === 'upcoming';
  const list = adminData.bookings
 .filter(b => adminBookingInFilter(b, adminBookingFilter) && adminBookingMatches(b, q))
 .sort((a, b) => {
  const ka = `${a.booking_date} ${a.slot_time}`;
  const kb = `${b.booking_date} ${b.slot_time}`;
  return asc? ka.localeCompare(kb) : kb.localeCompare(ka);
  });
  const emptyText = {
  today: ['No bookings today', 'New customer bookings for today will appear here.'],
  upcoming: ['No upcoming bookings', 'Confirmed bookings from today onwards will appear here.'],
  completed: ['No completed bookings', 'Bookings marked Complete by shops will appear here.'],
  cancelled: ['No cancelled bookings', 'Cancelled bookings will appear here.'],
  no_show: ['No no-shows', 'Customers who did not come will appear here.'],
  all: ['No bookings yet', 'Book a slot on the customer site to see it here.']
  }[adminBookingFilter];
  if (!list.length) {
  $('adminBookings').innerHTML =
  `<div class="empty"><div class="empty-ico">M</div><h3>${q? 'No bookings found' : emptyText[0]}</h3><p>${q? 'Try a different search.' : emptyText[1]}</p></div>`;
  } else if (asc) {
  /* Group by day: Today / Tomorrow / date (ticket style). */
  const groups = [];
  list.forEach(b => {
  const last = groups[groups.length - 1];
  if (last && last.date === b.booking_date) last.items.push(b);
  else groups.push({ date: b.booking_date, items: [b] });
  });
  $('adminBookings').innerHTML = groups.map(g => {
  const label = g.date === adminToday()? 'Today'
  : g.date === adminDatePlus(1)? 'Tomorrow'
  : fmtDate(g.date);
  return `<h3 class="admin-day-head">${esc(label)} <span>· ${g.items.length} booking${g.items.length === 1? '' : 's'}</span></h3>` +
  g.items.map(adminBookingCard).join('');
  }).join('');
  } else {
  $('adminBookings').innerHTML = list.map(adminBookingCard).join('');
  }
  if ($('adminBookingsNote')) $('adminBookingsNote').textContent = adminData.bookings.length >= 500
 ? 'Showing the latest 500 bookings. Older bookings are not loaded here.'
  : '';
  $('adminBookings').querySelectorAll('[data-admin-cancel]').forEach(btn =>
  btn.addEventListener('click', () => openAdminCancelModal(btn.dataset.adminCancel)));
}
/* Admin cancel uses the same RPC as partners; the server lets
  admin cancel without the partner 3-per-day limit. */
function openAdminCancelModal(bookingId) {
  const b = adminData && adminData.bookings.find(x => x.id === bookingId);
  if (!b) return;
  openModal(`
  <div class="modal-head">
  <div><h3>Cancel this booking?</h3>
  <p>${esc(b.studios? b.studios.name : 'Studio')} · ${esc(bookingServiceNames(b))} · ${fmtDate(b.booking_date)} ${esc(bookingTimeRange(b))} · ${esc(b.customer_name)}</p></div>
  <button class="sheet-close" data-close-modal aria-label="Close">✕</button>
  </div>
  <div class="warn-box">The customer will see this booking as cancelled and the slot will open again.</div>
  <label>Reason *
  <select id="adminCancelReason">
  <option value="shop_closed">Shop closed</option>
  <option value="barber_unavailable">Barber unavailable</option>
  <option value="customer_request">Customer requested</option>
  <option value="other">Other</option>
  </select></label>
  <label>Note (optional)<textarea id="adminCancelNote" maxlength="200" rows="2" placeholder="Anything the customer should know?"></textarea></label>
  <div class="modal-actions">
  <button class="btn btn-ghost" data-close-modal>Keep booking</button>
  <button class="btn btn-danger-solid" id="adminConfirmCancelBtn">Yes, cancel booking</button>
  </div>`);
  $('adminConfirmCancelBtn').addEventListener('click', async (ev) => {
  if (hasContactInfo($('adminCancelNote').value.trim())) { toast(CONTACT_MSG); return; }
  const done = busy(ev.target, 'Cancelling…');
  try {
  const { error } = await sb.rpc('partner_cancel_booking', {
  p_booking_id: b.id,
  p_reason: $('adminCancelReason').value,
  p_note: $('adminCancelNote').value.trim() || null
  });
  if (error) throw error;
  closeModal();
  await refreshAdmin();
  toast('Booking cancelled');
  } catch (e) {
  if (/contact_info_not_allowed/.test(String(e && e.message || ''))) toast(CONTACT_MSG);
  else if (isMissingBackend(e)) toast(MIGRATION_MSG);
  else if (/booking_not_cancellable/.test(String(e && e.message || ''))) toast('This booking cannot be cancelled now (maybe already cancelled or past).');
  else toast('Could not cancel — please try again.');
  } finally { done(); }
  });
}

/* ----- Feedback tab (customer "Tell us anything") ----- */
const ADMIN_FEEDBACK_FILTERS = [
  ['all', 'All'], ['new', 'New'], ['seen', 'Seen'], ['resolved', '✓ Resolved']
];
const FEEDBACK_CATEGORY_LABELS = {
  booking_issue: 'Booking issue', studio_issue: 'Studio issue',
  app_problem: 'App problem', suggestion: 'Suggestion', other: 'Other'
};
function renderAdminFeedbackChips() {
  const wrap = $('adminFeedbackChips');
  if (!adminData) { wrap.innerHTML = ''; return; }
  const all = adminData.feedback || [];
  wrap.innerHTML = ADMIN_FEEDBACK_FILTERS.map(([key, label]) => {
  const count = key === 'all'? all.length
  : all.filter(f => f.status === key).length;
  return `<button class="filter-chip${adminFeedbackFilter === key? ' is-active' : ''}" data-admin-feedback-filter="${key}">${label}<span class="chip-count">${count}</span></button>`;
  }).join('');
  wrap.querySelectorAll('[data-admin-feedback-filter]').forEach(btn =>
  btn.addEventListener('click', () => {
  adminFeedbackFilter = btn.dataset.adminFeedbackFilter;
  renderAdminFeedbackTab();
  }));
}
function adminFeedbackCard(f) {
  const phoneDigits = digits10(f.customer_mobile);
  const statusLabel = f.status === 'resolved'? '✓ Resolved'
  : f.status === 'seen'? 'Seen' : 'New';
  const statusCls = f.status === 'resolved'? 'completed' : 'confirmed';
  const when = f.created_at
 ? new Date(f.created_at).toLocaleString('en-IN',
  { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  : '';
  return `<article class="booking-card feedback-admin-card" data-feedback-card="${esc(f.id)}">
  <div class="booking-head">
  <strong>${esc(FEEDBACK_CATEGORY_LABELS[f.category] || 'Other')}${f.app_rating? ' · ' + esc(String(f.app_rating)) + '★ app' : ''}</strong>
  <span class="status ${statusCls}">${statusLabel}</span>
  </div>
  ${f.studio_name ? `<p class="booking-note">Reported studio: <strong>${esc(f.studio_name)}</strong></p>` : ''}
  <p class="feedback-message">${esc(f.message)}</p>
  <p class="booking-meta">${esc(f.customer_name || 'Guest')}${f.customer_mobile? ' · ' + esc(f.customer_mobile) : ' · no mobile given'}${f.customer_id? '' : ' · guest'}
  ${phoneDigits? `<a class="admin-contact-btn" href="tel:+91${phoneDigits}">Call</a> <a class="admin-contact-btn" href="https://wa.me/91${phoneDigits}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</p>
  <p class="booking-meta">${f.booking_code? 'Booking ID ' + esc(f.booking_code) + ' · ' : ''}${esc(when)}</p>
  ${f.admin_reply? `<p class="booking-note">Your reply: ${esc(f.admin_reply)}</p>` : ''}
  <label class="feedback-reply-label">Reply to customer ${f.customer_id? '(shows in their My Bookings)' : '(guest — reply is saved, call/WhatsApp to reach them)'}
  <textarea data-feedback-reply maxlength="1000" rows="2" placeholder="Write a helpful reply…">${esc(f.admin_reply || '')}</textarea>
  </label>
  <small class="err" data-feedback-err role="alert"></small>
  <div class="booking-actions">
  ${f.status === 'new'? `<button class="btn btn-ghost btn-sm" data-feedback-status="seen" data-feedback-id="${esc(f.id)}">Mark seen</button>` : ''}
  <button class="btn btn-gold btn-sm" data-feedback-status="resolved" data-feedback-id="${esc(f.id)}">✓ Reply &amp; resolve</button>
  ${f.status!== 'resolved'? `<button class="btn btn-ghost btn-sm" data-feedback-status="resolved" data-feedback-noreply="1" data-feedback-id="${esc(f.id)}">Resolve without reply</button>` : ''}
  </div>
  </article>`;
}
function renderAdminFeedbackTab() {
  if (!adminData) return;
  renderAdminFeedbackChips();
  const all = adminData.feedback || [];
  if (adminData.feedbackMissing) {
  $('adminFeedback').innerHTML = `<div class="empty"><div class="empty-ico">M</div>
  <h3>Feedback is not live yet</h3>
  <p>Run the feedback upgrade (supabase/feedback.sql), then customer feedback will appear here.</p></div>`;
  return;
  }
  const list = adminFeedbackFilter === 'all'? all
  : all.filter(f => f.status === adminFeedbackFilter);
  $('adminFeedback').innerHTML = list.length
 ? list.map(adminFeedbackCard).join('')
  : `<div class="empty"><div class="empty-ico">M</div>
  <h3>${adminFeedbackFilter === 'new'? 'No new feedback' : 'No feedback here yet'}</h3>
  <p>When a customer taps "Tell us anything", their message will appear here.</p></div>`;
  $('adminFeedback').querySelectorAll('[data-feedback-status]').forEach(btn =>
  btn.addEventListener('click', () => setFeedbackStatus(btn)));
}
async function setFeedbackStatus(btn) {
  const card = btn.closest('[data-feedback-card]');
  const replyEl = card? card.querySelector('[data-feedback-reply]') : null;
  const err = card? card.querySelector('[data-feedback-err]') : null;
  const status = btn.dataset.feedbackStatus;
  const reply = btn.dataset.feedbackNoreply? null
  : (replyEl? replyEl.value.trim().slice(0, 1000) : '');
  if (status === 'resolved' &&!btn.dataset.feedbackNoreply &&!reply) {
  if (err) err.textContent = 'Write a reply first, or use "Resolve without reply".';
  if (replyEl) { replyEl.setAttribute('aria-invalid', 'true'); replyEl.focus(); }
  return;
  }
  if (reply && hasContactInfo(reply)) {
  if (err) err.textContent = CONTACT_MSG;
  if (replyEl) { replyEl.setAttribute('aria-invalid', 'true'); replyEl.focus(); }
  return;
  }
  const done = busy(btn, 'Saving…');
  try {
  const { error } = await sb.rpc('admin_set_feedback_status', {
  p_feedback_id: btn.dataset.feedbackId,
  p_status: status,
  p_admin_reply: reply || null
  });
  if (error) throw error;
  toast(status === 'resolved'? 'Feedback resolved ✓' : 'Marked as seen ');
  await refreshAdmin();
  } catch (e) {
  const msg = String((e && e.message) || '');
  if (err) err.textContent = msg.includes('contact_info_not_allowed')? CONTACT_MSG
  : isMissingBackend(e)? MIGRATION_MSG
  : 'Could not save — please try again.';
  } finally { done(); }
}

/* ---------- Partner: verification, calendar ----------
  Verification = Mudizo approval state (no document upload in
  the free model). Calendar shows only this studio's own
  bookings incl. walk-ins — server RPCs already scope data to
  the owner, so other studios' bookings never reach here. */
function verificationPanelHtml(studio) {
  const map = {
    approved: ['Verified & live', 'Your studio is approved by the Mudizo team. Customers can find and book you. Keep photos, services, prices and hours updated.'],
    pending: ['Verification pending', 'The Mudizo team is checking your studio details. You are not visible to customers yet — approval usually happens after the team confirms your shop.'],
    suspended: ['Suspended', 'Your studio is suspended by the Mudizo team and customers cannot book. Contact the team to resolve this.'],
    rejected: ['Not approved', 'This application was not approved. Correct your details and contact the Mudizo team, or register again with complete information.']
  };
  const [title, text] = map[studio.status] || map.pending;
  const photos = Array.isArray(studio.photos) ? studio.photos.length : (studio.image_url ? 1 : 0);
  const checks = [
    ['Studio details', !!(studio.name && studio.area && studio.address)],
    ['Photos', photos > 0],
    ['Services', (myServices[studio.id] || []).length > 0],
    ['Barbers', (myBarbers[studio.id] || []).length > 0],
    ['Opening hours', !!(studio.open_time && studio.close_time)]
  ];
  return `<div class="panel verification-panel">
    <h3>Business verification: ${esc(title)}</h3>
    <p style="color:var(--muted);font-size:.92rem">${esc(text)}</p>
    <ul class="verify-checks">${checks.map(([label, ok]) =>
      `<li class="${ok ? 'is-ok' : 'is-missing'}">${ok ? '✓' : '○'} ${esc(label)}${ok ? '' : ' — add it below'}</li>`).join('')}
    </ul>
  </div>`;
}
function calendarPanelHtml(studio) {
  const today = istDateStr(new Date());
  const offset = calendarWeekOffset[studio.id] || 0;
  const start = datePlusStr(today, offset * 7);
  const days = Array.from({ length: 7 }, (_, i) => datePlusStr(start, i));
  const rows = myBookings.filter(b => b.studio_id === studio.id &&
    days.includes(b.booking_date) && b.status !== 'cancelled');
  return `<div class="panel calendar-panel">
    <div class="calendar-head">
      <h3>Appointment calendar</h3>
      <div class="btn-row">
        <button class="btn btn-ghost btn-sm" data-cal-nav="-1" data-studio="${studio.id}" type="button">← Previous</button>
        <button class="btn btn-ghost btn-sm" data-cal-nav="${-offset}" data-studio="${studio.id}" type="button" ${offset === 0 ? 'disabled' : ''}>This week</button>
        <button class="btn btn-ghost btn-sm" data-cal-nav="1" data-studio="${studio.id}" type="button">Next →</button>
      </div>
    </div>
    <p class="fine calendar-range">${fmtDate(days[0])} – ${fmtDate(days[6])}</p>
    <div class="calendar-grid">
    ${days.map(ds => {
      const dayRows = rows.filter(b => b.booking_date === ds)
        .sort((a, b) => String(a.slot_time).localeCompare(String(b.slot_time)));
      const dow = new Date(ds + 'T00:00:00Z')
        .toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });
      return `<div class="calendar-day${ds === today ? ' is-today' : ''}">
        <strong>${esc(dow)} ${esc(ds.slice(8, 10))}</strong>
        ${dayRows.length ? dayRows.map(b => {
          const svc = bookingServiceNames(b);
          const name = b.customer_name || 'Customer';
          const label = isWalkInBlock(b) ? 'Walk-in block'
            : name + (svc && svc !== name ? ' · ' + svc : '');
          return `<div class="calendar-item ${esc(b.status)}" title="${esc(fmtTime(b.slot_time) + ' · ' + label + ' · ' + b.status.replace('_', '-'))}">
          <i class="cal-dot" aria-hidden="true"></i><span class="cal-time">${esc(fmtTime(b.slot_time))}</span><span class="cal-label">${esc(label)}</span>
        </div>`; }).join('') : '<small class="calendar-empty">No bookings</small>'}
      </div>`;
    }).join('')}
    </div>
  </div>`;
}

/* ---------- Admin: customers, reviews, audit ---------- */
function adminNotLiveHtml(what) {
  return `<div class="empty"><div class="empty-ico">M</div>
    <h3>${esc(what)} is not live yet</h3>
    <p>${esc(MIGRATION_MSG)}</p></div>`;
}
/* Admin People / Reports: same simple row + Manage sheet as Shops.
   Row = name + status + one meta line + Manage. All actions and
   detail live in the sheet, so lists stay fast to scan. */
function adminRowHtml(title, statusHtml, meta, manageKey, btnLabel = 'Manage') {
  return `<article class="admin-shop-card admin-shop-row admin-simple-row">
  <div class="admin-shop-main">
  <strong class="admin-shop-name">${title}</strong>
  <p class="booking-meta admin-shop-meta">${statusHtml}<span>${meta}</span></p>
  </div>
  <button class="btn btn-ghost btn-sm admin-manage-btn" data-admin-manage="${esc(manageKey)}" type="button">${btnLabel}</button>
  </article>`;
}
function adminSheetHtml(title, statusHtml, bodyHtml, actionsHtml = '') {
  return `<div class="modal-head"><div><h3>${title} ${statusHtml}</h3></div>
  <button class="sheet-close" data-close-modal aria-label="Close">✕</button></div>
  <div class="detail-rows">${bodyHtml}</div>
  ${actionsHtml ? `<div class="modal-actions">${actionsHtml}</div>` : ''}`;
}
function bindAdminPeopleActions(root) {
  if (!root) return;
  root.querySelectorAll('[data-customer-block]').forEach(btn =>
    btn.addEventListener('click', async () => {
      if (!window.confirm('Block this customer for 30 days? They cannot make new bookings.')) return;
      const done = busy(btn, 'Blocking…');
      try {
        const { error } = await sb.rpc('admin_block_customer', {
          p_profile_id: btn.dataset.customerBlock, p_days: 30
        });
        if (error) throw error;
        closeModal(); toast('Customer blocked for 30 days');
        await refreshAdmin();
      } catch (e) {
        toast(isMissingBackend(e) ? MIGRATION_MSG : 'Could not block — please try again.');
      } finally { done(); }
    }));
  const unblock = async (btn, id, mobile) => {
    if (!window.confirm('Unblock this customer? They can book again immediately.')) return;
    const done = busy(btn, 'Unblocking…');
    try {
      const { error } = await sb.rpc('admin_unblock_customer', {
        p_profile_id: id || null, p_mobile: mobile || null
      });
      if (error) throw error;
      closeModal(); toast('Customer unblocked ✓');
      await refreshAdmin();
    } catch (e) {
      toast(isMissingBackend(e) ? MIGRATION_MSG : 'Could not unblock — please try again.');
    } finally { done(); }
  };
  root.querySelectorAll('[data-customer-unblock]').forEach(btn =>
    btn.addEventListener('click', () =>
      unblock(btn, btn.dataset.customerUnblock, btn.dataset.customerMobile)));
  root.querySelectorAll('[data-unblock]').forEach(btn =>
    btn.addEventListener('click', () =>
      unblock(btn, btn.dataset.unblock, btn.dataset.unblockMobile)));
  root.querySelectorAll('[data-review-hidden]').forEach(btn =>
    btn.addEventListener('click', async () => {
      const hide = btn.dataset.hidden === '1';
      if (!window.confirm(hide
        ? 'Hide this review? Customers and the studio will no longer see it, and the rating is recalculated.'
        : 'Restore this review? It becomes visible again and counts in the rating.')) return;
      const done = busy(btn, 'Saving…');
      try {
        const { error } = await sb.rpc('admin_set_review_hidden', {
          p_review_id: btn.dataset.reviewHidden, p_hidden: hide
        });
        if (error) throw error;
        closeModal(); toast(hide ? 'Review hidden' : 'Review restored');
        await refreshAdmin();
      } catch (e) {
        toast(isMissingBackend(e) ? MIGRATION_MSG : 'Could not update review — please try again.');
      } finally { done(); }
    }));
  root.querySelectorAll('[data-revoke-admin]').forEach(btn =>
    btn.addEventListener('click', async () => {
      const email = btn.dataset.revokeAdmin;
      if (!window.confirm(`Remove admin access for ${email}? They become a normal customer account.`)) return;
      const done = busy(btn, 'Removing…');
      try {
        const { error } = await sb.rpc('admin_set_role',
          { p_email: email, p_role: 'customer' });
        if (error) throw error;
        closeModal(); toast('Admin access removed');
        await refreshAdmin();
      } catch (e) {
        toast(isMissingBackend(e) ? MIGRATION_MSG : 'Could not remove access — please try again.');
      } finally { done(); }
    }));
  const decide = async (btn, approve) => {
    const name = btn.dataset.studioName || 'this studio';
    if (!window.confirm(approve
      ? `Approve deletion of "${name}"? The studio is removed permanently and future bookings are cancelled.`
      : 'Reject this delete request? The studio stays as it is.')) return;
    const done = busy(btn, approve ? 'Removing…' : 'Rejecting…');
    try {
      const { error } = await sb.rpc('super_admin_decide_delete_request', {
        p_request_id: approve ? btn.dataset.deleteApprove : btn.dataset.deleteReject,
        p_approve: approve
      });
      if (error) throw error;
      closeModal();
      toast(approve ? 'Studio removed' : 'Delete request rejected — studio kept');
      await refreshAdmin();
    } catch (e) {
      if (/studio_has_bookings/.test(String((e && e.message) || ''))) toast('This studio has bookings, so it cannot be deleted. Use Suspend instead — bookings and records stay safe.');
      else toast(isMissingBackend(e) ? MIGRATION_MSG : 'Could not update the request — please try again.');
    } finally { done(); }
  };
  root.querySelectorAll('[data-delete-approve]').forEach(btn =>
    btn.addEventListener('click', () => decide(btn, true)));
  root.querySelectorAll('[data-delete-reject]').forEach(btn =>
    btn.addEventListener('click', () => decide(btn, false)));
}
function bindAdminManage(root) {
  if (!root) return;
  root.querySelectorAll('[data-admin-manage]').forEach(btn =>
    btn.addEventListener('click', () => {
      const [kind, idx] = btn.dataset.adminManage.split(':');
      openAdminManage(kind, Number(idx));
    }));
}
function openAdminManage(kind, idx) {
  if (!adminData) return;
  let html = '';
  if (kind === 'customer') {
    const c = (adminData.customers || [])[idx]; if (!c) return;
    const blocked = c.blocked_until && new Date(c.blocked_until) > new Date();
    const role = c.role === 'super_admin' ? 'Super admin' : c.role === 'admin' ? 'Admin' : c.role || 'customer';
    html = adminSheetHtml(esc(c.name || 'Customer'),
      `<span class="status ${blocked ? 'cancelled' : 'confirmed'}">${blocked ? 'Blocked' : esc(role)}</span>`,
      `<p>Mobile: <strong>${esc(c.mobile || 'no mobile saved')}</strong></p>
       <p>${Number(c.bookings_count || 0)} booking(s) · ${Number(c.completed_count || 0)} completed · ${Number(c.no_show_count || 0)} no-show(s)</p>
       ${blocked ? `<p>Blocked until ${esc(fmtDate(String(c.blocked_until).slice(0, 10)))}</p>` : ''}
       ${['admin', 'super_admin'].includes(c.role) ? '<p class="fine">Admin account — cannot be blocked here.</p>' : ''}`,
      ['admin', 'super_admin'].includes(c.role) ? '' : blocked
        ? `<button class="btn btn-gold" data-customer-unblock="${esc(c.profile_id || c.id)}" data-customer-mobile="${esc(c.mobile || '')}" type="button">Unblock</button>`
        : `<button class="btn btn-danger" data-customer-block="${esc(c.profile_id || c.id)}" type="button">Block 30 days</button>`);
  } else if (kind === 'blocked') {
    const c = (adminData.blockedCustomers || [])[idx]; if (!c) return;
    html = adminSheetHtml(esc(c.name || 'Customer'),
      '<span class="status cancelled">Blocked</span>',
      `<p>Mobile: <strong>${esc(c.mobile || '—')}</strong></p>
       <p>${esc(String(c.no_show_count || 0))} no-show(s) · blocked until ${esc(fmtDate(String(c.blocked_until).slice(0, 10)))}</p>`,
      `<button class="btn btn-gold" data-unblock="${esc(c.profile_id || '')}" data-unblock-mobile="${esc(c.mobile || '')}" type="button">Unblock customer</button>`);
  } else if (kind === 'review') {
    const r = (adminData.reviews || [])[idx]; if (!r) return;
    html = adminSheetHtml(esc(r.studio_name || 'Studio'),
      `<span class="status ${r.is_hidden ? 'cancelled' : 'confirmed'}">${r.is_hidden ? 'Hidden' : r.is_seeded ? 'Demo/seeded' : 'Visible'}</span>`,
      `<p><strong>${Number(r.rating || 0)} ★</strong> · ${esc(r.customer_name || 'Customer')}${r.created_at ? ' · ' + esc(fmtDate(String(r.created_at).slice(0, 10))) : ''}</p>
       <p class="feedback-message">${esc(r.review_text || '(rating only)')}</p>`,
      `<button class="btn ${r.is_hidden ? 'btn-gold' : 'btn-danger'}" data-review-hidden="${esc(r.id)}" data-hidden="${r.is_hidden ? '0' : '1'}" type="button">${r.is_hidden ? 'Restore review' : 'Hide review'}</button>`);
  } else if (kind === 'audit') {
    const a = (adminData.audit || [])[idx]; if (!a) return;
    html = adminSheetHtml(esc(String(a.action || '').replaceAll('_', ' ')),
      `<span class="status confirmed">${esc(a.entity_type || '')}</span>`,
      `${a.detail ? `<p>${esc(a.detail)}</p>` : ''}
       ${a.created_at ? `<p>${esc(new Date(a.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))}</p>` : ''}`);
  } else if (kind === 'admin') {
    const a = (adminData.admins || [])[idx]; if (!a) return;
    const isSuper = a.role === 'super_admin';
    html = adminSheetHtml(esc(a.name || 'Admin'),
      `<span class="status ${isSuper ? 'pending' : 'confirmed'}">${isSuper ? 'Super admin' : 'Admin'}</span>`,
      `<p>${esc(a.email || '')}</p>
       ${isSuper ? '<p class="fine">Super admin access cannot be removed.</p>' : ''}`,
      isSuper ? '' : `<button class="btn btn-danger" data-revoke-admin="${esc(a.email || '')}" type="button">Remove admin access</button>`);
  } else if (kind === 'deleterequest') {
    const r = (adminData.deleteRequests || [])[idx]; if (!r) return;
    const when = r.created_at
      ? new Date(r.created_at).toLocaleString('en-IN',
        { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
    const statusLabel = r.status === 'pending' ? 'Waiting for super admin'
      : r.status === 'approved' ? 'Approved — studio removed' : 'Rejected — studio kept';
    const statusCls = r.status === 'pending' ? 'pending'
      : r.status === 'approved' ? 'cancelled' : 'confirmed';
    html = adminSheetHtml(esc(r.studio_name || 'Studio'),
      `<span class="status ${statusCls}">${statusLabel}</span>`,
      `<p>Requested by ${esc(r.requested_by_name || 'Admin')}${when ? ' · ' + esc(when) : ''}</p>
       ${r.reason ? `<p>Reason: ${esc(r.reason)}</p>` : ''}`,
      isSuperAdmin() && r.status === 'pending'
        ? `<button class="btn btn-danger" data-delete-approve="${esc(r.id)}" data-studio-name="${esc(r.studio_name || '')}" type="button">Approve — remove studio</button>
           <button class="btn btn-ghost" data-delete-reject="${esc(r.id)}" type="button">Reject — keep studio</button>` : '');
  } else if (kind === 'topstudio') {
    const s = (adminTopStudios || [])[idx]; if (!s) return;
    html = adminSheetHtml(esc(s.name || 'Studio'),
      `<span class="rating">${Number(s.rating || 0).toFixed(1)} ★</span>`,
      `<p>${esc(s.area || '')} · ${s.bookings} bookings · ✓ ${s.completed} completed</p>
       <p>Revenue (pay at shop): <strong>${inr(s.revenue)}</strong> · ${(s.review_count || 0)} reviews</p>`);
  }
  if (!html) return;
  openModal(html, true);
  bindAdminPeopleActions($('modalRoot'));
}
function renderAdminCustomersTab() {
  const wrap = $('adminCustomers');
  if (!wrap || !adminData) return;
  const search = $('adminCustomerSearch');
  if (search && document.activeElement !== search) search.value = adminCustomerSearch;
  if (adminData.customersMissing) { wrap.innerHTML = adminNotLiveHtml('Customer management'); return; }
  const list = adminData.customers || [];
  wrap.innerHTML = list.length ? list.map((c, i) => {
    const blocked = c.blocked_until && new Date(c.blocked_until) > new Date();
    const role = c.role === 'super_admin' ? 'Super admin' : c.role === 'admin' ? 'Admin' : c.role || 'customer';
    return adminRowHtml(esc(c.name || 'Customer'),
      `<span class="status ${blocked ? 'cancelled' : 'confirmed'}">${blocked ? 'Blocked' : esc(role)}</span>`,
      `${esc(c.mobile || 'no mobile')} · ${Number(c.bookings_count || 0)} bookings`,
      'customer:' + i);
  }).join('')
  : '<div class="empty"><div class="empty-ico">M</div><h3>No customers found</h3><p>Try another name or mobile search.</p></div>';
  bindAdminManage(wrap);
}
function renderAdminReviewsTab() {
  const wrap = $('adminReviews');
  if (!wrap || !adminData) return;
  if (adminData.reviewsMissing) { wrap.innerHTML = adminNotLiveHtml('Review moderation'); return; }
  const list = adminData.reviews || [];
  wrap.innerHTML = list.length ? list.map((r, i) => adminRowHtml(
    `${esc(r.studio_name || 'Studio')} · ${Number(r.rating || 0)} ★`,
    `<span class="status ${r.is_hidden ? 'cancelled' : 'confirmed'}">${r.is_hidden ? 'Hidden' : r.is_seeded ? 'Demo/seeded' : 'Visible'}</span>`,
    `${esc(r.customer_name || 'Customer')}${r.created_at ? ' · ' + esc(fmtDate(String(r.created_at).slice(0, 10))) : ''}`,
    'review:' + i)).join('')
  : '<div class="empty"><div class="empty-ico">M</div><h3>No reviews yet</h3><p>Customer reviews will appear here for moderation.</p></div>';
  bindAdminManage(wrap);
}
function renderAdminAuditTab() {
  const wrap = $('adminAudit');
  if (!wrap || !adminData) return;
  if (adminData.auditMissing) { wrap.innerHTML = adminNotLiveHtml('Audit log'); return; }
  const list = adminData.audit || [];
  wrap.innerHTML = list.length ? list.map((a, i) => adminRowHtml(
    esc(String(a.action || '').replaceAll('_', ' ')),
    `<span class="status confirmed">${esc(a.entity_type || '')}</span>`,
    a.created_at ? esc(new Date(a.created_at).toLocaleString('en-IN',
      { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })) : '',
    'audit:' + i, 'View')).join('')
  : '<div class="empty"><div class="empty-ico">✓</div><h3>No admin actions logged yet</h3><p>Approvals, suspensions, blocks, feedback updates and review moderation will appear here.</p></div>';
  bindAdminManage(wrap);
}

/* ----- Admins tab (super admin only) + delete requests ----- */
function renderOwnDeleteRequests() {
  const wrap = $('adminOwnDeleteRequests');
  if (!wrap || !adminData) return;
  if (isSuperAdmin()) { wrap.innerHTML = ''; return; }
  const mine = adminData.deleteRequests || [];
  wrap.innerHTML = mine.length
    ? `<h3 class="admin-head">Your studio delete requests</h3>`
      + mine.map((r, i) => adminRowHtml(esc(r.studio_name || 'Studio'),
        `<span class="status ${r.status === 'pending' ? 'pending' : r.status === 'approved' ? 'cancelled' : 'confirmed'}">${r.status === 'pending' ? 'Waiting' : r.status === 'approved' ? 'Approved' : 'Rejected'}</span>`,
        'Delete request', 'deleterequest:' + i, 'View')).join('')
    : '';
  bindAdminManage(wrap);
}
function renderAdminAdminsTab() {
  const wrap = $('adminAdmins');
  const reqWrap = $('adminDeleteRequests');
  if (!wrap || !adminData) return;
  if (!isSuperAdmin()) { wrap.innerHTML = ''; if (reqWrap) reqWrap.innerHTML = ''; return; }
  if (adminData.adminsMissing) {
    wrap.innerHTML = adminNotLiveHtml('Admin access');
    if (reqWrap) reqWrap.innerHTML = '';
    return;
  }
  const list = adminData.admins || [];
  wrap.innerHTML = list.length ? list.map((a, i) => {
    const isSuper = a.role === 'super_admin';
    return adminRowHtml(esc(a.name || 'Admin'),
      `<span class="status ${isSuper ? 'pending' : 'confirmed'}">${isSuper ? 'Super admin' : 'Admin'}</span>`,
      esc(a.email || ''), 'admin:' + i);
  }).join('')
  : '<div class="empty"><div class="empty-ico">M</div><h3>No admins yet</h3><p>Give admin access using the email box above.</p></div>';
  bindAdminManage(wrap);
  const addBtn = $('adminAddBtn');
  if (addBtn && !addBtn.dataset.bound) {
    addBtn.dataset.bound = '1';
    addBtn.addEventListener('click', async () => {
      const email = ($('adminAddEmail').value || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        toast('Enter a correct email address'); return;
      }
      if (!window.confirm(`Give admin access to ${email}? They can approve and edit studios. Only you can remove this access, and studio deletion will still need your approval.`)) return;
      const done = busy(addBtn, 'Giving access…');
      try {
        const { error } = await sb.rpc('admin_set_role',
          { p_email: email, p_role: 'admin' });
        if (error) throw error;
        $('adminAddEmail').value = '';
        toast('Admin access given');
        await refreshAdmin();
      } catch (e) {
        const msg = String((e && e.message) || '');
        if (/user_not_found/.test(msg)) toast('No Mudizo account with that email yet — ask them to sign in once first, then try again.');
        else if (/user_owns_studio/.test(msg)) toast('This person owns a studio. Admins cannot own a studio — remove or transfer the studio first.');
        else if (/super_admin_only/.test(msg)) toast('Only the super admin can give admin access.');
        else toast(isMissingBackend(e) ? MIGRATION_MSG : 'Could not give access — please try again.');
      } finally { done(); }
    });
  }
  if (!reqWrap) return;
  if (adminData.deleteRequestsMissing) {
    reqWrap.innerHTML = adminNotLiveHtml('Studio delete requests');
    return;
  }
  const reqs = adminData.deleteRequests || [];
  reqWrap.innerHTML = reqs.length
    ? reqs.map((r, i) => adminRowHtml(esc(r.studio_name || 'Studio'),
      `<span class="status ${r.status === 'pending' ? 'pending' : r.status === 'approved' ? 'cancelled' : 'confirmed'}">${r.status === 'pending' ? 'Waiting' : r.status === 'approved' ? 'Approved' : 'Rejected'}</span>`,
      `Requested by ${esc(r.requested_by_name || 'Admin')}`,
      'deleterequest:' + i, r.status === 'pending' ? 'Review' : 'View')).join('')
    : '<div class="empty"><div class="empty-ico">✓</div><h3>No delete requests</h3><p>When an admin asks to delete a studio, it will appear here for your approval.</p></div>';
  bindAdminManage(reqWrap);
}

/* ----- Blocked tab ----- */
function renderAdminBlockedTab() {
  if (!adminData) return;
  const wrap = $('blockedCustomers');
  const blockedList = adminData.blockedCustomers || [];
  wrap.innerHTML = blockedList.length ? blockedList.map((c, i) => adminRowHtml(
    esc(c.name || 'Customer'),
    '<span class="status cancelled">Blocked</span>',
    `${esc(c.mobile || '—')} · until ${esc(fmtDate(String(c.blocked_until).slice(0, 10)))}`,
    'blocked:' + i)).join('')
  : `<div class="empty"><div class="empty-ico">✓</div><h3>No blocked customers</h3><p>2 no-shows will block a customer automatically for 30 days.</p></div>`;
  bindAdminManage(wrap);
}
async function renderAdmin() {
  if (!isAdmin()) {
  $('adminStats').innerHTML = '';
  setAdminTab('shops');
  $('allStudios').innerHTML = `
  <div class="empty"><div class="empty-ico">M</div>
  <h3>Admin access only</h3><p>This section is only for the platform admin.</p></div>`;
  $('adminChips').innerHTML = '';
  $('adminBookings').innerHTML = '';
  $('adminBookingChips').innerHTML = '';
  $('adminFeedback').innerHTML = '';
  $('adminFeedbackChips').innerHTML = '';
  $('blockedCustomers').innerHTML = '';
  $('adminCustomers').innerHTML = '';
  $('adminReviews').innerHTML = '';
  $('adminAudit').innerHTML = '';
  const aw = $('adminAdmins'); if (aw) aw.innerHTML = '';
  const dw = $('adminDeleteRequests'); if (dw) dw.innerHTML = '';
  return;
  }
  if (!adminData) {
  $('adminStats').innerHTML = skeletonPanels(1, 'Loading admin data…');
  $('allStudios').innerHTML = skeletonPanels(2);
  $('adminBookings').innerHTML = skeletonPanels(2);
  $('adminFeedback').innerHTML = skeletonPanels(2);
  $('blockedCustomers').innerHTML = skeletonPanels(1);
  await loadAdminData();
  if (!adminData) return;
  }
  setAdminTab(adminTab);
  renderAdminStats();
  renderAdminShopsTab();
  renderAdminBookingsTab();
  renderAdminFeedbackTab();
  renderAdminReportTab();
  renderAdminBlockedTab();
  renderAdminCustomersTab();
  renderAdminReviewsTab();
  renderAdminAuditTab();
  renderAdminAdminsTab();
  const sub = $('adminSub');
  if (sub) sub.textContent = isSuperAdmin()
    ? 'Super admin — shops, bookings, customers and admin access.'
    : 'Admin — shops, bookings and customers. Studio deletion needs super admin approval.';
  watchReveal($('view-admin'));
  refreshChrome();
}

async function refreshAdmin() {
  await loadAdminData();
  await loadMyData();
  renderAdmin();
  refreshChrome();
}
/* Keep current bookings current: while the admin view is open
  and visible, reload every 45s (skipped while a modal is open
  or a refresh is already running). Search text, tab and
  filters are kept across re-renders. */
let adminPollStarted = false;
function startAdminPoll() {
  if (adminPollStarted) return;
  adminPollStarted = true;
  setInterval(async () => {
  if (adminRefreshing ||!isAdmin() ||!adminData) return;
  if (!$('view-admin').classList.contains('is-active')) return;
  if (document.hidden || $('modalRoot').innerHTML) return;
  adminRefreshing = true;
  try {
  await loadAdminData();
  if (adminData && $('view-admin').classList.contains('is-active')) {
  renderAdminStats();
  renderAdminShopsTab();
  renderAdminBookingsTab();
  /* Never wipe a reply Hari is typing. */
  if (!document.activeElement ||
 !document.activeElement.closest ||
 !document.activeElement.closest('#adminPanelFeedback') &&
 !document.activeElement.closest('#adminPanelCustomers')) {
  renderAdminFeedbackTab();
  }
  renderAdminBlockedTab();
  if (!document.activeElement || document.activeElement.id !== 'adminAddEmail') {
  renderAdminAdminsTab();
  renderOwnDeleteRequests();
  }
  if (adminTab === 'report' &&
  (!document.activeElement || document.activeElement.id!== 'adminReportDate')) {
  loadAdminReport().then(renderAdminReportTab);
  }
  refreshChrome();
  }
  } catch (e) { /* next poll retries */ }
  finally { adminRefreshing = false; }
  }, 45000);
}

/* Instant counts: apply locally first, render chips/stats/badges
   immediately, then reconcile with the server. Roll back on error. */
function adminApplyLocal(studioId, patch) {
  if (!adminData) return null;
  const st = adminData.studios.find(x => x.id === studioId);
  if (!st) return null;
  const prev = { status: st.status, is_demo: st.is_demo };
  Object.assign(st, patch);
  adminData.pending = adminData.studios.filter(x => x.status === 'pending');
  renderAdminStats(); renderAdminShopsTab(); refreshChrome();
  return prev;
}
async function setStudioDemo(studioId, isDemo, btn) {
  const st = adminData && adminData.studios.find(x => x.id === studioId);
  if (!window.confirm(isDemo
    ? `Mark "${st ? st.name : 'this studio'}" as DEMO? Customers will see a DEMO badge.`
    : `Mark "${st ? st.name : 'this studio'}" as real? The DEMO badge will be removed.`)) return;
  const prev = adminApplyLocal(studioId, { is_demo: isDemo });
  const done = busy(btn, 'Updating…');
  const { error } = await sb.rpc('admin_set_studio_demo',
    { p_studio_id: studioId, p_is_demo: isDemo });
  done();
  if (error) {
    if (prev) adminApplyLocal(studioId, prev);
    toast(isMissingBackend(error) ? MIGRATION_MSG
      : /admin_only/.test(String(error.message || ''))
        ? 'Admin access only.' : 'Could not update — please try again.');
    return;
  }
  closeModal();
  toast(isDemo ? 'Marked as DEMO studio.' : 'Marked as real studio — DEMO badge removed.');
  refreshAdmin();
}
async function setStatus(studioId, status, btn) {
  const st = adminData && adminData.studios.find(x => x.id === studioId);
  const name = st ? st.name : 'this studio';
  /* Confirm destructive/hiding actions; approve/reactivate stay 1-tap. */
  if (status === 'suspended' && !window.confirm(`Suspend "${name}"? Customers cannot book it until reactivated.`)) return;
  if (status === 'rejected' && !window.confirm(`Reject "${name}"? It will not be shown to customers.`)) return;
  const prev = adminApplyLocal(studioId, { status });
  const labels = { approved: 'Approving…', rejected: 'Rejecting…', suspended: 'Suspending…' };
  const done = busy(btn, labels[status] || 'Updating…');
  const { error } = await sb.rpc('set_studio_status', { p_studio_id: studioId, p_status: status });
  done();
  if (error) {
  if (prev) adminApplyLocal(studioId, prev);
  const msg = String(error.message || '');
  if (/studio_incomplete/.test(msg)) toast('Cannot approve yet — missing: ' + msg.replace(/^.*studio_incomplete:\s*/, '') + '.');
  else if (/admin_only/.test(msg)) toast('Admin access only — your account is not admin yet.');
  else if (status === 'suspended' && (isMissingBackend(error) || /check|violates/i.test(msg))) toast(MIGRATION_MSG);
  else if (isMissingBackend(error)) toast(MIGRATION_MSG);
  else toast('Could not update — please try again.');
  return;
  }
  closeModal();
  toast(status === 'approved'? 'Studio is now live on the customer site'
  : status === 'suspended'? 'Studio suspended — customers cannot book it now'
  : 'Application rejected');
  refreshAdmin();
}

/* Admin studio detail modal (view + edit + remove). */
function openAdminStudio(studioId) {
  const s = adminData && adminData.studios.find(x => x.id === studioId);
  if (!s) return;
  const st = studioStatus(s);
  const gallery = studioGallery(s);
  const photos = gallery.length? gallery : [s.image_url || DEFAULT_PHOTO];
  const services = (adminData.services[s.id] || []).filter(x => x.is_active);
  const barbers = (adminData.barbers[s.id] || []).filter(x => x.is_active);
  const bookings = adminStudioBookings(s.id);
  const phoneDigits = digits10(s.phone);
  const waDigits = digits10(s.whatsapp || s.phone);
  const maps = safeHttps(s.maps_url);
  const pendingDeleteReq = (adminData.deleteRequests || [])
    .some(r => r.studio_id === s.id && r.status === 'pending');
  openModal(`
  <div class="modal-head">
  <div><h3>${esc(s.name)} ${demoBadge(s)} <span class="status ${st.cls}">${st.label}</span></h3>
  <p>${esc(s.area)}${s.city? ', ' + esc(s.city) : ''} · ${Number(s.rating || 0).toFixed(1)} ★ · ${(s.review_count || 0).toLocaleString('en-IN')} reviews · From ${inr(s.starting_price)}</p></div>
  <button class="sheet-close" data-close-modal aria-label="Close">✕</button>
  </div>
  <div class="detail-gallery">${photos.map((u, i) =>
  `<img src="${esc(imgAt(safeImg(u, DEFAULT_PHOTO), 1000))}" srcset="${esc(imgSrcset(safeImg(u, DEFAULT_PHOTO), [500, 800, 1200]))}" sizes="(max-width:640px) 80vw, 420px" alt="${esc(s.name)} photo ${i + 1}" loading="lazy" decoding="async">`).join('')}</div>
  <div class="detail-rows">
  <p>Owner: <strong>${esc(s.owner_name || '—')}</strong></p>
  <p>Phone: ${phoneDigits? `<a href="tel:+91${phoneDigits}">${esc(s.phone)}</a>` : esc(s.phone || '—')}
  ${waDigits? ` · <a href="https://wa.me/91${waDigits}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</p>
  <p>Address: <strong>${esc(s.address)}</strong>${s.pincode? ' – ' + esc(s.pincode) : ''}</p>
  ${maps? `<p><a href="${esc(maps)}" target="_blank" rel="noopener">Open in Google Maps</a></p>` : ''}
  ${(s.latitude!= null && s.longitude!= null)? `<p>Location: ${esc(s.latitude)}, ${esc(s.longitude)}</p>` : ''}
  <p>Hours: <strong>${esc(s.hours_label || (fmtTime(s.open_time) + ' – ' + fmtTime(s.close_time)))}</strong>${s.weekly_off? ` · ${esc(cap(s.weekly_off))} off` : ''} · ${s.is_open? 'Open now (toggle on)' : 'Closed (toggle off)'}</p>
  ${s.offer_text? `<p>Offer: <strong>${esc(s.offer_text)}</strong></p>` : ''}
  ${s.about? `<p>${esc(s.about)}</p>` : ''}
  <p>Applied: ${fmtDate(String(s.created_at).slice(0, 10))} · Status: <strong>${esc(s.status)}</strong></p>
  </div>
  ${(s.status === 'pending' || s.status === 'rejected') && studioMissingForApproval(s).length
    ? `<p class="admin-missing">Cannot approve yet — missing: ${esc(studioMissingForApproval(s).join(', '))}</p>` : ''}
  <div class="admin-manage-stats">
  <span>Today <strong>${bookings.filter(b => b.booking_date === adminToday() && b.status !== 'cancelled').length}</strong></span>
  <span>Total <strong>${bookings.length}</strong></span>
  <span>Services <strong>${services.length}</strong></span>
  <span>Barbers <strong>${barbers.length}</strong></span>
  </div>
  <div class="modal-actions admin-manage-contact">
  ${phoneDigits ? `<a class="btn btn-ghost" href="tel:+91${phoneDigits}">Call owner</a>` : ''}
  ${waDigits ? `<a class="btn btn-ghost" href="https://wa.me/91${waDigits}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
  <a class="btn btn-ghost" href="../customer/?studio=${encodeURIComponent(s.slug || s.id)}" target="_blank" rel="noopener">View studio</a>
  </div>
  <h4 class="form-section">Services (${services.length})</h4>
  ${services.length? `<ul class="mini-list">${services.map(x =>
  `<li><strong>${esc(x.name)}</strong><span>${inr(x.price)} · ${x.duration_min} mins</span></li>`).join('')}</ul>`
  : '<p class="empty-note">No services yet.</p>'}
  <h4 class="form-section">Barbers (${barbers.length})</h4>
  ${barbers.length? `<ul class="mini-list">${barbers.map(x =>
  `<li><strong>${esc(x.name)}</strong><span>${esc(x.role || 'Barber')}</span></li>`).join('')}</ul>`
  : '<p class="empty-note">No barbers yet.</p>'}
  <h4 class="form-section">Bookings (${bookings.length}${adminData.bookings.length >= 500? ' in latest 500' : ''})</h4>
  ${bookings.length? bookings.slice(0, 5).map(b => `
  <article class="booking-card ${esc(b.status)}">
  <div class="booking-head"><strong>${esc(bookingServiceNames(b))} · ${esc(bookingTimeRange(b))}</strong>
  <span class="status ${esc(b.status)}">${esc(b.status)}</span></div>
  <p class="booking-meta">${fmtDate(b.booking_date)} · ${esc(b.customer_name)} (${esc(b.customer_mobile)}) · ${inr(b.price)} · ${esc(b.booking_code)}</p>
  ${b.status === 'cancelled' && cancelReasonLabel(b)? `<p class="booking-meta cancel-reason">${esc(cancelReasonLabel(b))}</p>` : ''}
  </article>`).join('')
  : '<p class="empty-note">No bookings yet.</p>'}
  <div class="modal-actions">
  ${adminActionButtons(s, false).replace(`data-admin-view="${s.id}">View<`, 'data-close-modal>Close<')}
  <button class="btn btn-ghost" id="adminEditBtn">Edit studio</button>
  </div>
  ${bookings.length ? `
  <h4 class="form-section">Remove studio</h4>
  <p style="color:var(--muted);margin-bottom:12px">This studio has bookings, so it cannot be deleted. Use <strong>Suspend</strong> instead — customers stop seeing it and booking history stays safe.</p>`
  : isSuperAdmin() ? `
  <h4 class="form-section" style="color:var(--red)">Remove studio</h4>
  <p style="color:var(--muted);margin-bottom:12px">Permanently removes this studio, its services and barbers. Type the studio name or DELETE to confirm.</p>
  <label>Type "${esc(s.name)}" or DELETE<input type="text" id="adminDeleteInput" autocomplete="off" placeholder="DELETE"></label>
  <button class="btn btn-danger-solid btn-block" id="adminDeleteBtn" disabled>Remove studio permanently</button>`
  : `
  <h4 class="form-section" style="color:var(--red)">Delete studio</h4>
  ${pendingDeleteReq
    ? '<p style="color:var(--muted);margin-bottom:12px">A delete request for this studio is already waiting for super admin approval. The studio stays live until the super admin decides.</p>'
    : `<p style="color:var(--muted);margin-bottom:12px">Admins cannot delete a studio directly. Send a request — the super admin approves or rejects it. The studio stays live until then.</p>
  <label>Reason (optional)<input type="text" id="adminDeleteReason" maxlength="300" autocomplete="off" placeholder="Why should this studio be removed?"></label>
  <button class="btn btn-danger-solid btn-block" id="adminDeleteRequestBtn">Request deletion</button>`}`}
  `, true);
  bindAdminButtons($('modalRoot'));
  $('adminEditBtn').addEventListener('click', () => openAdminEdit(s.id));
  if (bookings.length) { /* delete guarded: Suspend only */ }
  else if (isSuperAdmin()) {
  const delInput = $('adminDeleteInput');
  const delBtn = $('adminDeleteBtn');
  delInput.addEventListener('input', () => {
  const v = delInput.value.trim();
  delBtn.disabled =!(v === 'DELETE' || v === s.name);
  });
  delBtn.addEventListener('click', async () => {
  if (!window.confirm(`Really remove "${s.name}" permanently?`)) return;
  const done = busy(delBtn, 'Removing…');
  try {
  const { error } = await sb.rpc('admin_delete_studio', { p_studio_id: s.id });
  if (error) throw error;
  closeModal();
  await refreshAdmin();
  toast('Studio removed');
  } catch (e) {
  if (/studio_has_bookings/.test(String((e && e.message) || ''))) toast('This studio has bookings, so it cannot be deleted. Use Suspend instead — bookings and records stay safe.');
  else if (isMissingBackend(e)) toast(MIGRATION_MSG);
  else toast('Could not remove studio — please try again.');
  } finally { done(); }
  });
  } else {
  const reqBtn = $('adminDeleteRequestBtn');
  if (reqBtn) reqBtn.addEventListener('click', async () => {
  if (!window.confirm(`Send a delete request for "${s.name}" to the super admin?`)) return;
  const done = busy(reqBtn, 'Sending request…');
  try {
  const { error } = await sb.rpc('admin_request_studio_delete', {
    p_studio_id: s.id,
    p_reason: ($('adminDeleteReason').value || '').trim() || null
  });
  if (error) throw error;
  closeModal();
  await refreshAdmin();
  toast('Delete request sent — super admin will approve or reject it');
  } catch (e) {
  const msg = String((e && e.message) || '');
  if (/studio_has_bookings/.test(msg)) toast('This studio has bookings, so it cannot be deleted. Use Suspend instead — bookings and records stay safe.');
  else if (/delete_request_already_pending/.test(msg)) toast('A delete request for this studio is already waiting for super admin approval.');
  else if (isMissingBackend(e)) toast(MIGRATION_MSG);
  else toast('Could not send the request — please try again.');
  } finally { done(); }
  });
  }
}

function openAdminEdit(studioId) {
  const s = adminData && adminData.studios.find(x => x.id === studioId);
  if (!s) return;
  const f = (field) => `data-admin-edit="${field}"`;
  const timeVal = (t) => String(t || '').slice(0, 5);
  openModal(`
  <div class="modal-head">
  <div><h3>Edit studio</h3><p>${esc(s.name)} · ${esc(s.status)}</p></div>
  <button class="sheet-close" data-close-modal aria-label="Close">✕</button>
  </div>
  <div class="form-grid">
  <label>Studio name *<input type="text" maxlength="80" ${f('name')} value="${esc(s.name)}"></label>
  <label>Owner name *<input type="text" maxlength="60" ${f('owner_name')} value="${esc(s.owner_name || '')}"></label>
  <label>Area *<input type="text" maxlength="60" ${f('area')} value="${esc(s.area)}"></label>
  <label>City *<input type="text" maxlength="60" ${f('city')} value="${esc(s.city || 'Coimbatore')}"></label>
  <label>Pincode<input type="tel" inputmode="numeric" maxlength="6" ${f('pincode')} value="${esc(s.pincode || '')}"></label>
  <label>Offer (optional)<input type="text" maxlength="80" ${f('offer_text')} value="${esc(s.offer_text || '')}"></label>
  <label>Mobile number *<input type="tel" inputmode="numeric" maxlength="10" ${f('phone')} value="${esc(digits10(s.phone))}"></label>
  <label>WhatsApp number *<input type="tel" inputmode="numeric" maxlength="10" ${f('whatsapp')} value="${esc(digits10(s.whatsapp || s.phone))}"></label>
  <label>Opening time *<input type="time" ${f('open_time')} value="${esc(timeVal(s.open_time))}"></label>
  <label>Closing time *<input type="time" ${f('close_time')} value="${esc(timeVal(s.close_time))}"></label>
  <label>Weekly off day<select ${f('weekly_off')}>${weeklyOffOptions(s.weekly_off || '')}</select></label>
  </div>
  <label>Address *<input type="text" maxlength="200" ${f('address')} value="${esc(s.address)}"></label>
  <label>About (max 500 letters)<textarea maxlength="500" rows="3" ${f('about')}>${esc(s.about || '')}</textarea></label>
  <label>Google Maps link (optional)<input type="url" maxlength="500" ${f('maps_url')} value="${esc(s.maps_url || '')}"></label>
  <div class="form-grid">
  <label>Latitude<input type="text" inputmode="decimal" ${f('latitude')} value="${esc(s.latitude?? '')}"></label>
  <label>Longitude<input type="text" inputmode="decimal" ${f('longitude')} value="${esc(s.longitude?? '')}"></label>
  </div>
  <label class="check-row"><input type="checkbox" id="adminEditOpen"${s.is_open? ' checked' : ''}> Studio open (customers can book)</label>
  <small class="err" id="adminEditErr" role="alert"></small>
  <div class="modal-actions">
  <button class="btn btn-ghost" id="adminEditBack">← Back to details</button>
  <button class="btn btn-gold" id="adminEditSave">Save changes</button>
  </div>
  `, true);
  $('adminEditBack').addEventListener('click', () => openAdminStudio(s.id));
  $('adminEditSave').addEventListener('click', async (ev) => {
  const values = {};
  document.querySelectorAll('[data-admin-edit]').forEach(el => {
  values[el.dataset.adminEdit] = el.value.trim();
  });
  values.phone = digits10(values.phone);
  values.whatsapp = digits10(values.whatsapp);
  const errors = validateStudio(values);
  if (values.offer_text && values.offer_text.length > 80) errors.offer_text = 'Offer must be within 80 letters';
  document.querySelectorAll('[data-admin-edit]')
  .forEach(el => el.removeAttribute('aria-invalid'));
  if (Object.keys(errors).length) {
  $('adminEditErr').textContent = Object.values(errors)[0];
  let firstInvalid = null;
  Object.keys(errors).forEach(field => {
  const inp = document.querySelector(`[data-admin-edit="${field}"]`);
  if (inp) { inp.setAttribute('aria-invalid', 'true'); inp.setAttribute('aria-describedby', 'adminEditErr'); if (!firstInvalid) firstInvalid = inp; }
  });
  toast('Please fix: ' + Object.values(errors)[0]);
  if (firstInvalid) firstInvalid.focus();
  return;
  }
  $('adminEditErr').textContent = '';
  const patch = {
 ...studioPatch(values),
  offer_text: values.offer_text || null,
  is_open: $('adminEditOpen').checked
  };
  const done = busy(ev.target, 'Saving…');
  try {
  const { error } = await sb.rpc('admin_update_studio', {
  p_studio_id: s.id, p_patch: patch
  });
  if (error) throw error;
  closeModal();
  await refreshAdmin();
  toast('Studio updated');
  } catch (e) {
  if (isMissingBackend(e)) toast(MIGRATION_MSG);
  else toast('Could not save — please try again.');
  } finally { done(); }
  });
}


/* ---------- Features batch 1: earnings, alert sound,
  holidays, review replies, poster QR, admin report ---------- */
const datePlusStr = (ds, days) => {
  const d = new Date(ds + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
function earningsPanelHtml(studio) {
  /* IST dates throughout. Earned = completed only. Upcoming
     value = confirmed bookings still in the future. Walk-in
     blocks and duplicate rows never count (countableBookings). */
  const today = istDateStr(new Date());
  const all = countableBookings(myBookings.filter(b => b.studio_id === studio.id));
  const done = all.filter(b => b.status === 'completed' && b.booking_date <= today);
  const doneToday = done.filter(b => b.booking_date === today);
  const monthStart = today.slice(0, 8) + '01';
  const doneMonth = done.filter(b => b.booking_date >= monthStart);
  const lists = partnerDayLists(studio.id).lists;
  const upcoming = countableBookings([...lists.today, ...lists.tomorrow, ...lists.upcoming]);
  const todayBookings = all.filter(b => b.booking_date === today &&
    (b.status === 'confirmed' || b.status === 'completed'));
  const days = Array.from({ length: 7 }, (_, i) => {
    const ds = datePlusStr(today, i - 6);
    return { ds, total: bookingValue(done.filter(b => b.booking_date === ds)) };
  });
  const max = Math.max(1, ...days.map(d => d.total));
  const card = (value, label, sub) => `<div class="admin-stat earn-card">
    <strong>${inr(value)}</strong><span>${label}</span><small>${sub}</small></div>`;
  return `<div class="panel earnings-panel">
  <h3>Earnings</h3>
  <div class="admin-stats earn-cards">
  ${card(bookingValue(doneToday), 'Earned today', doneToday.length + ' completed')}
  ${card(bookingValue(upcoming), 'Upcoming value', upcoming.length + ' booking' + (upcoming.length === 1 ? '' : 's'))}
  ${card(bookingValue(doneMonth), 'This month', doneMonth.length + ' completed')}
  </div>
  <p class="fine earn-line">Today ${todayBookings.length} booking${todayBookings.length === 1 ? '' : 's'} · ${doneToday.length} completed · ${upcoming.length} upcoming</p>
  <div class="earn-bars" aria-label="Last 7 days earnings">
  ${days.map(d => `<div class="earn-bar-wrap">
  <span class="earn-bar-val">${d.total ? inr(d.total) : ''}</span>
  <div class="earn-bar" style="height:${Math.max(4, Math.round(d.total / max * 64))}px"></div>
  <small>${new Date(d.ds + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</small>
  </div>`).join('')}
  </div>
  </div>`;
}
const ALERT_KEY = 'hgp_booking_alert_sound';
const alertSoundOn = () => {
  try { return localStorage.getItem(ALERT_KEY)!== 'off'; }
  catch (e) { return true; }
};
function alertPanelHtml() {
  const pushReady = !!window.MUDIZO_VAPID_PUBLIC_KEY;
  const pushBlocked = typeof Notification !== 'undefined' &&
    Notification.permission === 'denied';
  return `<div class="panel alert-panel">
  <div>
  <strong>New booking alert ${newBookingBadge? `<span class="nav-badge">${newBookingBadge} new</span>` : ''}</strong>
  <p style="color:var(--muted);font-size:.9rem;margin:.25rem 0 0">While this dashboard is open, a new booking plays a sound and shows here automatically.</p>
  </div>
  <div class="alert-actions">
  <button class="btn btn-ghost btn-sm" id="alertSoundToggle" type="button">${alertSoundOn()? 'Sound on' : 'Sound off'}</button>
  ${pushReady ? `<button class="btn btn-gold btn-sm" id="pushAlertsBtn" type="button"${pushAlertsEnabled ? ' disabled' : ''}>${pushAlertsEnabled ? 'Booking alerts enabled on this device ✓' : 'Enable booking alerts on this device'}</button>` : ''}
  </div>
  ${pushReady ? `<p class="push-note">${pushAlertsEnabled
    ? 'Booking alerts are on for this device.'
    : pushBlocked
    ? 'Notifications are blocked for Mudizo in this browser — allow notifications in browser settings, then tap the button.'
    : 'Get booking alerts on this device, even when the dashboard is not open.'}</p>` : ''}
  </div>`;
}
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}
/* Push readiness: only functional once the Mudizo team sets
  window.MUDIZO_VAPID_PUBLIC_KEY (shared config). Subscribes this
  device and saves the subscription as app_role 'partner'. */
async function enablePushAlerts(btn) {
  const key = window.MUDIZO_VAPID_PUBLIC_KEY;
  if (!key) {
    toast('Push alerts setup is pending from the Mudizo team — please try again later.');
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) ||
      !('Notification' in window)) {
    toast('Push alerts are not supported on this browser or device.');
    return;
  }
  const done = busy(btn, 'Enabling…');
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      toast('Notifications are blocked — allow notifications for Mudizo in browser settings, then try again.');
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(key)
      });
    }
    const json = sub.toJSON();
    let res = await sb.rpc('save_push_subscription',
      { p_subscription: json, p_app_role: 'partner' });
    if (res.error && isMissingBackend(res.error)) {
      res = await sb.rpc('save_push_subscription', {
        p_endpoint: json.endpoint,
        p_p256dh: json.keys ? json.keys.p256dh : null,
        p_auth: json.keys ? json.keys.auth : null,
        p_app_role: 'partner'
      });
    }
    if (res.error && isMissingBackend(res.error)) {
      res = await sb.rpc('save_push_subscription',
        { subscription: json, app_role: 'partner' });
    }
    if (res.error) throw res.error;
    pushAlertsEnabled = true;
    toast('Booking alerts enabled on this device.');
    renderDashboard();
  } catch (e) {
    toast(isMissingBackend(e) ? MIGRATION_MSG
      : 'Could not enable booking alerts — please try again.');
  } finally { done(); }
}
/* ----- Delay next slot (per studio) ----- */
function delayNextPanelHtml(studio) {
  const result = lastDelayResult[studio.id];
  return `<div class="panel delay-panel">
  <h3>Running late?</h3>
  <p style="color:var(--muted);font-size:.9rem">Tell the next customer you need 15 more minutes.</p>
  <button class="btn btn-gold" data-delay-next="${studio.id}" type="button">Delay next slot by 15 min</button>
  ${result ? `<p class="delay-result" role="status">${esc(result.text)}</p>` : ''}
  </div>`;
}
async function delayNextSlot(studioId, btn) {
  const __k = 'delay:' + studioId;
  if (__inFlight.has(__k)) return;
  __inFlight.add(__k);
  try { return await delayNextSlotInner(studioId, btn); }
  finally { __inFlight.delete(__k); }
}
async function delayNextSlotInner(studioId, btn) {
  if (!window.confirm(
    'Delay the next slot by 15 minutes?\n\n' +
    'The confirmed time will not move. The next customer will be ' +
    'informed in the app to expect about 15 mins delay.')) return;
  const done = busy(btn, 'Informing customer…');
  try {
    const { data, error } = await sb.rpc('partner_delay_next_slot',
      { p_studio_id: studioId, p_minutes: 15 });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.booking_id) { toast('No upcoming booking to delay.'); return; }
    const booking = myBookings.find(b => b.id === row.booking_id);
    const mins = Number(row.delay_minutes) || 15;
    const slot = row.slot_time || (booking && booking.slot_time);
    const date = row.booking_date || (booking && booking.booking_date);
    const name = (booking && booking.customer_name) || row.customer_name || '';
    const text = `Next booking${name ? ' (' + name + ')' : ''}` +
      `${date ? ' on ' + fmtDate(String(date).slice(0, 10)) : ''}` +
      `${slot ? ' at ' + fmtTime(slot) : ''} informed — expected delay ` +
      `about ${mins} mins. Confirmed time unchanged.`;
    lastDelayResult[studioId] = { text };
    await loadMyData();
    renderDashboard();
    toastUndo(text, async () => {
      const { error: undoErr } = await sb.rpc('partner_undo_delay',
        { p_booking_id: row.booking_id });
      if (undoErr) throw undoErr;
      delete lastDelayResult[studioId];
      await loadMyData(); renderDashboard();
      toast('Delay undone — customer informed time is back to normal.');
    });
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (isMissingBackend(e)) toast(MIGRATION_MSG);
    else if (/no_upcoming|no_booking|no_next/.test(msg)) toast('No upcoming booking to delay.');
    else if (/not_your_studio/.test(msg)) toast('This studio does not belong to your account.');
    else toast('Could not delay the next slot — please try again.');
  } finally { done(); }
}
function playAlertSound() {
  if (!alertSoundOn()) return;
  try {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  const ctx = playAlertSound._ctx || (playAlertSound._ctx = new Ctx());
  const beep = () => {
    /* Browsers may keep the context suspended until a tap.
       Scheduling while suspended would fire the beeps late,
       on some later tap — only beep once actually running. */
    if (ctx.state !== 'running') return;
    [880, 1174, 880, 1174, 1318].forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.35, ctx.currentTime + i * 0.18);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.18 + 0.16);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(ctx.currentTime + i * 0.18);
    osc.stop(ctx.currentTime + i * 0.18 + 0.17);
    });
  };
  if (ctx.state === 'suspended') ctx.resume().then(beep).catch(() => {});
  else beep();
  } catch (e) { /* sound blocked until user taps — toast still shows */ }
}
function detectNewBookings() {
  const ids = new Set(myBookings.map(b => b.id));
  if (knownBookingIds === null) { knownBookingIds = ids; return; }
  const fresh = myBookings.filter(b =>
 !knownBookingIds.has(b.id) && b.status === 'confirmed' && !b.is_walk_in);
  knownBookingIds = ids;
  if (fresh.length) {
  newBookingBadge += fresh.length;
  playAlertSound();
  const b = fresh[0];
  toast(`New booking! ${b.customer_name}${b.booked_for_name? ' for ' + b.booked_for_name : ''} · ${fmtDate(b.booking_date)} ${fmtTime(b.slot_time)} · ${bookingServiceNames(b)}`);
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  showNewBookingPopup(fresh);
  }
}
let partnerPollStarted = false;
let partnerRefreshing = false;
function startPartnerPoll() {
  if (partnerPollStarted) return;
  partnerPollStarted = true;
  setInterval(async () => {
  if (partnerRefreshing ||!currentUser ||!dataLoaded) return;
  if (!$('view-dashboard').classList.contains('is-active')) return;
  if (document.hidden || $('modalRoot').innerHTML) return;
  const ae = document.activeElement;
  if (ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) return;
  partnerRefreshing = true;
  try {
  const before = newBookingBadge;
  await loadMyData();
  if ($('view-dashboard').classList.contains('is-active'))
  renderDashboard();
  if (newBookingBadge!== before) refreshChrome();
  } catch (e) { /* next poll retries */ }
  finally { partnerRefreshing = false; }
  }, 45000);
}
function holidayPanelHtml(studio) {
  const today = istDateStr(new Date());
  const rows = myHolidays.filter(h => h.studio_id === studio.id &&
  String(h.holiday_date).slice(0, 10) >= today)
 .sort((a, b) => String(a.holiday_date).localeCompare(String(b.holiday_date)));
  return `<div class="panel holiday-panel">
  <h3>Holiday mode</h3>
  <p style="color:var(--muted);font-size:.9rem">Add a closed date — customers cannot book that day and will see “Holiday”. Existing bookings on that date are not cancelled automatically.</p>
  <div class="add-row">
  <input type="date" min="${today}" data-holiday-date="${studio.id}" aria-label="Holiday date">
  <input type="text" maxlength="120" placeholder="Reason (optional, e.g. Pongal)" data-holiday-reason="${studio.id}" aria-label="Holiday reason">
  <button class="btn btn-gold" data-add-holiday="${studio.id}" type="button">Add holiday</button>
  </div>
  ${rows.length? rows.map(h => `<div class="price-edit-row">
  <div><strong>${fmtDate(String(h.holiday_date).slice(0, 10))}</strong>
  ${h.reason? `<p>${esc(h.reason)}</p>` : ''}</div>
  <button class="btn btn-ghost btn-sm" data-remove-holiday="${esc(String(h.holiday_date).slice(0, 10))}" data-studio="${studio.id}" type="button">Remove</button>
  </div>`).join('') : '<p style="color:var(--muted);margin-top:8px">No upcoming holidays.</p>'}
  </div>`;
}
async function addHoliday(studioId, btn) {
  const dateEl = document.querySelector(`[data-holiday-date="${studioId}"]`);
  const reasonEl = document.querySelector(`[data-holiday-reason="${studioId}"]`);
  const date = dateEl? dateEl.value : '';
  const reason = reasonEl? reasonEl.value.trim().slice(0, 120) : '';
  if (!date) { toast('Pick a holiday date first.'); return; }
  if (reason && hasContactInfo(reason)) { toast(CONTACT_MSG); return; }
  const clash = myBookings.filter(b => b.studio_id === studioId &&
  b.status === 'confirmed' && b.booking_date === date).length;
  if (clash &&!window.confirm(`You already have ${clash} confirmed booking(s) on ${fmtDate(date)}. Holiday will block NEW bookings only — existing customers are not cancelled. Continue?`)) return;
  const done = busy(btn, 'Saving…');
  const { error } = await sb.rpc('set_studio_holiday', {
  p_studio_id: studioId, p_date: date, p_reason: reason || null
  });
  done();
  if (error) {
  toast(isMissingBackend(error)? MIGRATION_MSG
  : /contact_info_not_allowed/.test(String(error.message || ''))? CONTACT_MSG
  : 'Could not save holiday — please try again.');
  return;
  }
  toast('Holiday added — customers cannot book that date.');
  await loadMyData();
  renderDashboard();
}
async function removeHoliday(studioId, date, btn) {
  const done = busy(btn, 'Removing…');
  const { error } = await sb.rpc('remove_studio_holiday', {
  p_studio_id: studioId, p_date: date
  });
  done();
  if (error) { toast(isMissingBackend(error)? MIGRATION_MSG : 'Could not remove — please try again.'); return; }
  toast('Holiday removed — bookings open for that date.');
  await loadMyData();
  renderDashboard();
}
function reviewsPanelHtml(studio) {
  const rows = myReviews.filter(r => r.studio_id === studio.id).slice(0, 20);
  return `<div class="panel reviews-panel">
  <h3>Customer reviews &amp; replies</h3>
  ${rows.length? rows.map(r => `<div class="partner-review">
  <p><strong>${esc(r.customer_name)}</strong> <span class="rating">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</span>
  <small style="color:var(--muted)">${r.created_at? esc(fmtDate(istDateStr(r.created_at))) : ''}</small></p>
  ${r.review_text? `<p>${esc(r.review_text)}</p>` : ''}
  ${r.partner_reply? `<p class="review-reply">Your reply: ${esc(r.partner_reply)}</p>` : ''}
  <label class="outcome-msg-label">${r.partner_reply? 'Edit your reply' : 'Reply to this review'}
  <textarea rows="2" maxlength="500" data-review-reply="${r.id}" placeholder="e.g. Thank you! Visit again soon.">${esc(r.partner_reply || '')}</textarea></label>
  <div class="btn-row">
  <button class="btn btn-gold btn-sm" data-save-reply="${r.id}" type="button">Save reply</button>
  ${r.partner_reply? `<button class="btn btn-ghost btn-sm" data-clear-reply="${r.id}" type="button">Remove reply</button>` : ''}
  </div>
  </div>`).join('')
  : '<p class="empty-note">No reviews yet. After a customer completes a booking, they can review your studio here.</p>'}
  </div>`;
}
async function saveReviewReply(reviewId, btn, clear = false) {
  const el = document.querySelector(`[data-review-reply="${reviewId}"]`);
  const reply = clear? '' : (el? el.value.trim().slice(0, 500) : '');
  if (!clear &&!reply) { toast('Write a reply first.'); return; }
  if (reply && hasContactInfo(reply)) { toast(CONTACT_MSG); return; }
  const done = busy(btn, 'Saving…');
  const { error } = await sb.rpc('reply_to_review', {
  p_review_id: reviewId, p_reply: reply || null
  });
  done();
  if (error) {
  toast(isMissingBackend(error)? MIGRATION_MSG
  : /contact_info_not_allowed/.test(String(error.message || ''))? CONTACT_MSG
  : 'Could not save reply — please try again.');
  return;
  }
  toast(clear? 'Reply removed.' : 'Reply saved — customers can see it.');
  await loadMyData();
  renderDashboard();
}
function customerStudioUrl(studio) {
  const base = window.location.origin +
  window.location.pathname.replace(/partner\/?$/, '');
  /* Poster QR is the in-shop walk-in link. */
  return base + '?studio=' + encodeURIComponent(studio.slug || studio.id) + '&walkin=1';
}
function openPoster(studioId) {
  const studio = myStudios.find(s => s.id === studioId);
  if (!studio) return;
  const url = customerStudioUrl(studio);
  let qrHtml = '';
  try {
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  qrHtml = qr.createSvgTag({ cellSize: 6, margin: 12, scalable: true });
  } catch (e) {
  qrHtml = '<p>QR could not be generated — share the link below.</p>';
  }
  const root = $('modalRoot');
  const posterWasOpen = modalIsOpen();
  root.innerHTML = `<div class="modal-backdrop" data-close-modal>
  <div class="modal poster-modal" role="dialog" aria-modal="true" aria-label="Shop poster">
  <button class="modal-close" data-close-modal aria-label="Close">✕</button>
  <div class="poster" id="posterSheet">
  <img class="poster-logo" src="logo.png" srcset="icons/icon-512.png 512w, logo.png 1024w" sizes="120px" alt="Mudizo" loading="lazy" decoding="async">
  <h2>${esc(studio.name)}</h2>
  <p class="poster-area">${esc(studio.area)}${studio.city? ', ' + esc(studio.city) : ''}</p>
  ${studio.offer_text? `<p class="poster-offer">${esc(studio.offer_text)}</p>` : ''}
  <h3 class="poster-headline">Scan &amp; join the queue</h3>
  <div class="poster-qr">${qrHtml}</div>
  <p class="poster-sub">Book the next available chair here. Next time, no waiting — book before you arrive.</p>
  <p class="poster-url">${esc(url)}</p>
  </div>
  <div class="btn-row poster-actions">
  <button class="btn btn-gold" id="posterPrint" type="button">Print poster</button>
  <button class="btn btn-ghost" id="posterDownload" type="button">Download poster</button>
  </div>
  </div>
  </div>`;
  document.body.classList.add('modal-open');
  if (!posterWasOpen && !navRestoring && !navHas('modal')) {
    navPush('modal', () => closeModalInternal());
  }
  root.querySelectorAll('[data-close-modal]').forEach(el =>
  el.addEventListener('click', (ev) => {
  if (ev.target === el || el.classList.contains('modal-close')) closeModal();
  }));
  $('posterPrint').addEventListener('click', () => window.print());
  $('posterDownload').addEventListener('click', () => {
  const sheet = $('posterSheet');
  const html = '<!DOCTYPE html><html><head><meta charset="UTF-8">' +
  '<title>' + esc(studio.name) + ' — Mudizo poster</title>' +
  '<style>body{font-family:Arial,sans-serif;background:#111;display:grid;place-items:center;min-height:100vh;margin:0}' +
  '.poster{background:#000;color:#fff;text-align:center;padding:32px;border:3px solid #d9a441;border-radius:24px;max-width:420px}' +
  '.poster img{width:120px}.poster-qr{display:inline-block;background:#fff;padding:16px;border-radius:16px;line-height:0}.poster-qr svg{display:block;width:260px;height:260px;background:#fff;border-radius:6px}' +
  '.poster-headline{color:#d9a441;font-size:1.35rem;line-height:1.25;margin:14px 0 10px}' +
  '.poster-sub{color:#eee}' +
  '.poster-url{word-break:break-all;color:#d9a441}</style></head><body>' +
  sheet.outerHTML.replace('src="logo.png"',
  'src="' + window.location.origin +
  window.location.pathname.replace(/partner\/?$/, 'partner/') + 'logo.png"') +
  '</body></html>';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  a.download = 'mudizo-poster-' + (studio.slug || 'studio') + '.html';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  });
}

/* ----- Walk-in entry + customer list (features batch 2) ----- */
function walkInPanelHtml(studio) {
  const services = myServices[studio.id] || [];
  const barbers = myBarbers[studio.id] || [];
  const nowIst = new Date().toLocaleTimeString('en-GB',
  { timeZone: 'Asia/Kolkata', hour12: false }).slice(0, 5);
  return `<div class="panel walkin-panel">
  <h3>Walk-in backup</h3>
  <p style="color:var(--muted);font-size:.9rem">Customer cannot scan the QR? Add them here — slot blocks online booking. No mobile needed.</p>
  ${services.length ? `
  <div class="walkin-form">
  <label>Customer name (optional)
  <input type="text" maxlength="60" placeholder="e.g. Ramesh" data-walkin-name="${studio.id}"></label>
  <div>
  <p class="walkin-label">Services</p>
  <div class="filter-chips walkin-services" role="group" aria-label="Walk-in services">
  ${services.map(s => `<button type="button" class="filter-chip" data-walkin-service="${s.id}" data-studio="${studio.id}" aria-pressed="false">${esc(s.name)}<span class="chip-count">${inr(s.price)} · ${s.duration_min}m</span></button>`).join('')}
  </div>
  </div>
  <div class="add-row">
  <label>Barber
  <select data-walkin-barber="${studio.id}">
  <option value="">Any barber (first free)</option>
  ${barbers.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}
  </select></label>
  <label>Start time (today)
  <input type="time" value="${nowIst}" data-walkin-time="${studio.id}"></label>
  </div>
  <p class="walkin-total" data-walkin-total="${studio.id}">Select services to see total.</p>
  <small class="err" data-walkin-err="${studio.id}" role="alert"></small>
  <button class="btn btn-gold" data-add-walkin="${studio.id}" type="button">Add walk-in</button>
  </div>`
  : '<p style="color:var(--muted)">Add at least one service below first, then walk-ins can be added here.</p>'}
  </div>`;
}
function walkInSelected(studioId) {
  return [...document.querySelectorAll(
  `[data-walkin-service][data-studio="${studioId}"].is-active`)]
  .map(btn => btn.dataset.walkinService);
}
function refreshWalkInTotal(studioId) {
  const el = document.querySelector(`[data-walkin-total="${studioId}"]`);
  if (!el) return;
  const services = myServices[studioId] || [];
  const picked = walkInSelected(studioId)
  .map(id => services.find(s => s.id === id)).filter(Boolean);
  el.textContent = picked.length
  ? `${picked.map(s => s.name).join(' + ')} · ${picked.reduce((n, s) => n + Number(s.duration_min || 0), 0)} mins · Total ${inr(picked.reduce((n, s) => n + Number(s.price || 0), 0))} (pay at shop)`
  : 'Select services to see total.';
}
/* One walk-in = one person: kids service cannot combine with
   adult-only services (beard/shave/colour/facial/adult cut). */
function walkInIncompatible(names) {
  const kids = names.some(n => /kids|child|junior/i.test(n));
  const adult = names.some(n => !/kids|child|junior/i.test(n) &&
    /beard|shave|trim|colour|color|dye|facial|cleanup|haircut|\bcut\b|royal|package/i.test(n));
  return kids && adult;
}
const __walkInInFlight = new Set();
async function addWalkIn(studioId, btn) {
  if (__walkInInFlight.has(studioId)) return;
  if (!navigator.onLine) { toast('You are offline — reconnect to add the walk-in.'); return; }
  __walkInInFlight.add(studioId);
  try { return await addWalkInInner(studioId, btn); }
  finally { __walkInInFlight.delete(studioId); }
}
async function addWalkInInner(studioId, btn) {
  const serviceIds = walkInSelected(studioId);
  const walkErr = document.querySelector(`[data-walkin-err="${studioId}"]`);
  if (walkErr) walkErr.textContent = '';
  if (!serviceIds.length) {
  if (walkErr) walkErr.textContent = 'Select at least one service for the walk-in.';
  toast('Select at least one service for the walk-in.');
  const firstSvc = document.querySelector(`[data-walkin-service][data-studio="${studioId}"]`);
  if (firstSvc) firstSvc.focus();
  return;
  }
  const nameEl = document.querySelector(`[data-walkin-name="${studioId}"]`);
  const barberEl = document.querySelector(`[data-walkin-barber="${studioId}"]`);
  const timeEl = document.querySelector(`[data-walkin-time="${studioId}"]`);
  const name = nameEl ? nameEl.value.trim().slice(0, 60) : '';
  if (name && hasContactInfo(name)) { if (walkErr) walkErr.textContent = CONTACT_MSG; if (nameEl) { nameEl.setAttribute('aria-invalid', 'true'); nameEl.focus(); } toast(CONTACT_MSG); return; }
  const done = busy(btn, 'Adding…');
  try {
  const { data, error } = await sb.rpc('partner_add_walk_in', {
  p_studio_id: studioId,
  p_service_ids: serviceIds,
  p_barber_id: barberEl && barberEl.value ? barberEl.value : null,
  p_slot: timeEl && timeEl.value ? timeEl.value : null,
  p_name: name || null
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  toast(`Walk-in added${row && row.slot_time ? ' at ' + fmtTime(row.slot_time) : ''} — slot blocked for online booking.`);
  await loadMyData();
  renderDashboard();
  } catch (e) {
  const msg = String((e && e.message) || '');
  if (isMissingBackend(e)) toast(MIGRATION_MSG);
  else if (msg.includes('incompatible_services'))
  toast('Kids and adult services cannot be in one walk-in — add them separately.');
  else if (msg.includes('slot_full'))
  toast('That barber is busy at this time — pick another barber or start time.');
  else if (msg.includes('contact_info_not_allowed')) toast(CONTACT_MSG);
  else if (msg.includes('invalid_name'))
  toast('Please enter a valid customer name (no phone numbers).');
  else if (/invalid_services|too_many|duplicate|service_not_found/.test(msg))
  toast('There is a problem with the service selection — please select again.');
  else if (msg.includes('not_your_studio'))
  toast('This studio does not belong to your account.');
  else toast('Could not add walk-in — please try again.');
  } finally { done(); }
}

function showNewBookingPopup(fresh) {
  /* Never replace a modal the partner is already using. Go
     through openModal so the popup gets the scroll lock,
     backdrop/Escape close and the Back-button layer. */
  if (modalIsOpen()) return;
  const rows = fresh.slice(0, 3).map(b => `<p><strong>${esc(b.customer_name)}</strong>${b.booked_for_name ? ' for ' + esc(b.booked_for_name) : ''}<br>
  ${esc(fmtDate(b.booking_date))} · ${esc(fmtTime(b.slot_time))}<br>${esc(bookingServiceNames(b))}</p>`).join('');
  openModal(`
  <div role="alertdialog" aria-label="New booking">
  <h3>New booking${fresh.length > 1 ? 's (' + fresh.length + ')' : ''}!</h3>
  ${rows}
  ${fresh.length > 3 ? `<p>+ ${fresh.length - 3} more in your bookings list.</p>` : ''}
  <div class="modal-actions">
  <button class="btn btn-gold" id="newBookingOk" type="button">View bookings</button>
  </div></div>`);
  const ok = $('newBookingOk');
  if (ok) ok.addEventListener('click', () => {
    newBookingBadge = 0;
    closeModal(() => {
      renderDashboard();
      const target = document.querySelector('.partner-day-tabs');
      if (target && target.scrollIntoView) target.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    });
  });
}
async function quickBlock(studioId, minutes, btn) {
  const done = busy(btn, 'Blocking…');
  try {
    const { data, error } = await sb.rpc('partner_quick_block', { p_studio_id: studioId, p_minutes: minutes });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    await loadMyData(); renderDashboard();
    toastUndo(`Walk-in slot blocked for ${minutes} minutes${row && row.slot_time ? ' from ' + fmtTime(row.slot_time) : ''}. Online booking cannot take it.`,
      async () => {
        if (!row || !row.id) throw new Error('no_block_id');
        const { error: undoErr } = await sb.rpc('partner_cancel_booking',
          { p_booking_id: row.id, p_reason: 'other', p_note: null });
        if (undoErr) throw undoErr;
        await loadMyData(); renderDashboard();
        toast('Walk-in block removed — slot is open again.');
      });
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (isMissingBackend(e)) toast(MIGRATION_MSG);
    else if (msg.includes('incompatible_services'))
  toast('Kids and adult services cannot be in one walk-in — add them separately.');
  else if (msg.includes('slot_full')) toast('All barbers are busy right now — nothing to block.');
    else if (msg.includes('service_not_found')) toast('Add at least one service first, then the walk-in block can work.');
    else if (msg.includes('login_required')) toast('Please login again and try.');
    else if (msg.includes('not_your_studio')) toast('This studio does not belong to your account.');
    else toast('Could not block the slot — please try again.');
  } finally { done(); }
}
function customerListRowsHtml(studioId) {
  const rows = myCustomers[studioId];
  if (rows === null || rows === undefined)
  return '<p style="color:var(--muted)">Customer list will appear after the latest Mudizo update is live.</p>';
  const q = (customerSearch[studioId] || '').trim().toLowerCase();
  const list = rows.filter(r =>
  !q || String(r.customer_name || '').toLowerCase().includes(q));
  if (!list.length)
  return `<p class="empty-note">${q ? 'No customer matches this search.' : 'No customers yet. Completed bookings and walk-ins will appear here.'}</p>`;
  return list.slice(0, 100).map(r => `
  <div class="price-edit-row customer-row">
  <div><strong>${esc(r.customer_name)}</strong>
  ${r.is_repeat ? '<span class="repeat-badge">Repeat customer</span>' : ''}
  ${r.is_walk_in ? '<span class="walkin-badge">Walk-in</span>' : ''}
  <p>${Number(r.completed_visits) || 0} completed visit${Number(r.completed_visits) === 1 ? '' : 's'} · ${Number(r.total_bookings) || 0} booking${Number(r.total_bookings) === 1 ? '' : 's'}${r.last_visit ? ' · Last visit ' + fmtDate(String(r.last_visit).slice(0, 10)) : ''}</p></div>
  <strong>${inr(r.total_spent || 0)}</strong>
  </div>`).join('');
}
function customerListPanelHtml(studio) {
  const rows = myCustomers[studio.id] || [];
  const repeat = rows.filter(r => r.is_repeat).length;
  return `<div class="panel customers-panel">
  <h3>Your customers</h3>
  <p style="color:var(--muted);font-size:.9rem">${rows.length} customer${rows.length === 1 ? '' : 's'}${repeat ? ` · ${repeat} repeat` : ''}</p>
  <input type="search" maxlength="60" placeholder="Search customer name" data-customer-search="${studio.id}" value="${esc(customerSearch[studio.id] || '')}" aria-label="Search customers">
  <div data-customer-list="${studio.id}" style="margin-top:10px">${customerListRowsHtml(studio.id)}</div>
  </div>`;
}
function bindFeaturePanels(body) {
  const toggle = $('alertSoundToggle');
  if (toggle) toggle.addEventListener('click', () => {
  try {
  localStorage.setItem(ALERT_KEY, alertSoundOn()? 'off' : 'on');
  } catch (e) { /* ignore */ }
  if (alertSoundOn()) playAlertSound();
  renderDashboard();
  });
  body.querySelectorAll('[data-barber-filter]').forEach(btn =>
  btn.addEventListener('click', () => {
  partnerBarberFilter[btn.dataset.studio] = btn.dataset.barberFilter;
  renderDashboard();
  }));
  body.querySelectorAll('[data-add-holiday]').forEach(btn =>
  btn.addEventListener('click', () => addHoliday(btn.dataset.addHoliday, btn)));
  body.querySelectorAll('[data-remove-holiday]').forEach(btn =>
  btn.addEventListener('click', () =>
  removeHoliday(btn.dataset.studio, btn.dataset.removeHoliday, btn)));
  body.querySelectorAll('[data-save-reply]').forEach(btn =>
  btn.addEventListener('click', () => saveReviewReply(btn.dataset.saveReply, btn)));
  body.querySelectorAll('[data-clear-reply]').forEach(btn =>
  btn.addEventListener('click', () => saveReviewReply(btn.dataset.clearReply, btn, true)));
  body.querySelectorAll('[data-walkin-service]').forEach(btn =>
  btn.addEventListener('click', () => {
  if (!btn.classList.contains('is-active')) {
  const activeNames = [...body.querySelectorAll(`[data-walkin-service][data-studio="${btn.dataset.studio}"].is-active`)]
    .map(b => b.textContent);
  if (walkInIncompatible([...activeNames, btn.textContent])) {
  toast('Kids and adult services cannot be in one walk-in — add them separately.');
  return;
  }
  }
  btn.classList.toggle('is-active');
  btn.setAttribute('aria-pressed',
  String(btn.classList.contains('is-active')));
  refreshWalkInTotal(btn.dataset.studio);
  }));
  body.querySelectorAll('[data-add-walkin]').forEach(btn =>
  btn.addEventListener('click', () => addWalkIn(btn.dataset.addWalkin, btn)));
  body.querySelectorAll('[data-quick-block]').forEach(btn =>
  btn.addEventListener('click', () => quickBlock(btn.dataset.studio, Number(btn.dataset.quickBlock), btn)));
  body.querySelectorAll('[data-customer-search]').forEach(input =>
  input.addEventListener('input', () => {
  const studioId = input.dataset.customerSearch;
  customerSearch[studioId] = input.value;
  const list = body.querySelector(`[data-customer-list="${studioId}"]`);
  if (list) list.innerHTML = customerListRowsHtml(studioId);
  }));
  body.querySelectorAll('[data-cal-nav]').forEach(btn =>
  btn.addEventListener('click', () => {
    const id = btn.dataset.studio;
    calendarWeekOffset[id] = (calendarWeekOffset[id] || 0) + Number(btn.dataset.calNav || 0);
    renderDashboard();
  }));
  body.querySelectorAll('[data-poster]').forEach(btn =>
  btn.addEventListener('click', () => openPoster(btn.dataset.poster)));
  body.querySelectorAll('[data-booking-status]').forEach(btn =>
  btn.addEventListener('click', () =>
  sendBookingStatus(btn.dataset.booking, btn.dataset.bookingStatus, btn)));
  body.querySelectorAll('[data-delay-next]').forEach(btn =>
  btn.addEventListener('click', () => delayNextSlot(btn.dataset.delayNext, btn)));
  body.querySelectorAll('[data-barber-online]').forEach(btn =>
  btn.addEventListener('click', () =>
  setBarberOnline(btn.dataset.barberOnline, btn.dataset.studio, btn)));
  const pushBtn = body.querySelector('#pushAlertsBtn');
  if (pushBtn && !pushBtn.disabled)
  pushBtn.addEventListener('click', () => enablePushAlerts(pushBtn));
}
/* ----- Admin daily report + top studios ----- */
async function loadAdminReport() {
  if (!sb ||!isAdmin()) return;
  if (!adminReportDate) adminReportDate = adminToday();
  const [rep, top] = await Promise.all([
  sb.rpc('admin_daily_report', { p_date: adminReportDate }),
  sb.rpc('admin_top_studios', { p_days: 30 })
  ]);
  adminReportMissing =!!(rep.error && isMissingBackend(rep.error));
  adminReport = (!rep.error && rep.data)? rep.data : null;
  adminTopStudios = (!top.error && top.data)? top.data : null;
}
function adminReportText(r) {
  if (!r) return '';
  const top = r.top_studio
 ? `${r.top_studio.name} (${r.top_studio.bookings} bookings, ${inr(r.top_studio.revenue)})`
  : '—';
  return [
  `Mudizo daily report — ${fmtDate(r.date)}`,
  `Bookings: ${r.bookings} (confirmed ${r.confirmed}, completed ${r.completed}, cancelled ${r.cancelled}, no-show ${r.no_show})`,
  `Income value (real studios): ${inr(r.income)} (completed ${inr(r.completed_income)}) — pay at shop`,
  ...(r.demo_bookings != null ? [`Demo studios (excluded above): ${r.demo_bookings} bookings, ${inr(r.demo_income || 0)}`] : []),
  `Shops: ${r.live_shops} live, ${r.pending_shops} pending, ${r.new_shops} new today`,
  `Feedback: ${r.feedback} today, ${r.new_feedback} waiting`,
  `Reviews today: ${r.reviews}`,
  `Top studio: ${top}`
  ].join('\n');
}
function renderAdminReportTab() {
  const wrap = $('adminReport');
  const topWrap = $('adminTopStudios');
  if (!wrap ||!isAdmin()) return;
  if (!adminReportDate) adminReportDate = adminToday();
  if (adminReport === null &&!adminReportMissing) {
  wrap.innerHTML = skeletonPanels(1);
  loadAdminReport().then(renderAdminReportTab);
  } else if (adminReportMissing ||!adminReport) {
  wrap.innerHTML = `<div class="empty"><div class="empty-ico">M</div>
  <h3>Daily report not live yet</h3><p>${esc(MIGRATION_MSG)}</p></div>`;
  } else {
  const r = adminReport;
  const stat = (v, label) => `<div class="admin-stat"><strong>${v}</strong><span>${label}</span></div>`;
  wrap.innerHTML = `
  <div class="admin-toolbar report-toolbar">
  <label>Report date
  <input type="date" id="adminReportDate" value="${esc(adminReportDate)}" max="${esc(adminToday())}">
  </label>
  <button class="btn btn-gold btn-sm" id="adminReportCopy" type="button">Copy summary</button>
  <button class="btn btn-ghost btn-sm" id="adminReportShare" type="button">Share on WhatsApp</button>
  </div>
  <div class="admin-stats">
  ${stat(r.bookings, 'Bookings')}
  ${stat(r.confirmed, 'Confirmed')}
  ${stat(r.completed, '✓ Completed')}
  ${stat(r.cancelled, 'Cancelled')}
  ${stat(r.no_show, 'No-show')}
  ${stat(inr(r.income), 'Income value — real studios (pay at shop)')}
  ${stat(inr(r.completed_income), 'Completed income')}
  ${r.demo_bookings != null ? stat(r.demo_bookings + ' · ' + inr(r.demo_income || 0), 'Demo bookings · value (excluded)') : ''}
  ${stat(r.new_shops, 'New shops')}
  ${stat(r.live_shops, 'Live shops')}
  ${stat(r.pending_shops, 'Pending shops')}
  ${stat(r.feedback, 'Feedback today')}
  ${stat(r.new_feedback, 'Feedback waiting')}
  ${stat(r.reviews, 'Reviews today')}
  </div>
  <p class="report-top">Top studio today: ${r.top_studio
 ? `<strong>${esc(r.top_studio.name)}</strong> · ${r.top_studio.bookings} bookings · ${inr(r.top_studio.revenue)}`
  : 'No bookings on this date yet.'}</p>
  <pre class="report-text">${esc(adminReportText(r))}</pre>`;
  $('adminReportDate').addEventListener('change', async (ev) => {
  adminReportDate = ev.target.value || adminToday();
  adminReport = null;
  renderAdminReportTab();
  });
  $('adminReportCopy').addEventListener('click', async () => {
  const text = adminReportText(adminReport);
  try {
  await navigator.clipboard.writeText(text);
  toast('Daily report copied — paste it anywhere.');
  } catch (e) {
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); toast('Daily report copied.'); }
  catch (e2) { toast('Copy failed — select the report text manually.'); }
  ta.remove();
  }
  });
  $('adminReportShare').addEventListener('click', () => {
  window.open('https://wa.me/?text=' +
  encodeURIComponent(adminReportText(adminReport)), '_blank', 'noopener');
  });
  }
  if (!topWrap) return;
  if (adminTopStudios === null) {
  topWrap.innerHTML = adminReportMissing
 ? '<p style="color:var(--muted)">Top studios appear after the upgrade.</p>'
  : skeletonPanels(1);
  return;
  }
  topWrap.innerHTML = adminTopStudios.length
 ? adminTopStudios.map((s, i) => adminRowHtml(
    `${i + 1}. ${esc(s.name)}`,
    `<span class="rating">${Number(s.rating || 0).toFixed(1)} ★</span>`,
    `${esc(s.area || '')} · ${s.bookings} bookings · ${inr(s.revenue)}`,
    'topstudio:' + i)).join('')
  : '<p class="empty-note">No live studios yet.</p>';
  bindAdminManage(topWrap);
}


/* QR code generator (qrcode-generator by Kazuhiko Arase, MIT) — inlined so poster QR works offline, no external API. */
//---------------------------------------------------------------------
//
// QR Code Generator for JavaScript
//
// Copyright (c) 2009 Kazuhiko Arase
//
// URL: http://www.d-project.com/
//
// Licensed under the MIT license:
// http://www.opensource.org/licenses/mit-license.php
//
// The word 'QR Code' is registered trademark of
// DENSO WAVE INCORPORATED
// http://www.denso-wave.com/qrcode/faqpatent-e.html
//
//---------------------------------------------------------------------

var qrcode = function() {

  //---------------------------------------------------------------------
  // qrcode
  //---------------------------------------------------------------------

  /**
  * qrcode
  * @param typeNumber 1 to 40
  * @param errorCorrectionLevel 'L','M','Q','H'
  */
  var qrcode = function(typeNumber, errorCorrectionLevel) {

  var PAD0 = 0xEC;
  var PAD1 = 0x11;

  var _typeNumber = typeNumber;
  var _errorCorrectionLevel = QRErrorCorrectionLevel[errorCorrectionLevel];
  var _modules = null;
  var _moduleCount = 0;
  var _dataCache = null;
  var _dataList = [];

  var _this = {};

  var makeImpl = function(test, maskPattern) {

  _moduleCount = _typeNumber * 4 + 17;
  _modules = function(moduleCount) {
  var modules = new Array(moduleCount);
  for (var row = 0; row < moduleCount; row += 1) {
  modules[row] = new Array(moduleCount);
  for (var col = 0; col < moduleCount; col += 1) {
  modules[row][col] = null;
  }
  }
  return modules;
  }(_moduleCount);

  setupPositionProbePattern(0, 0);
  setupPositionProbePattern(_moduleCount - 7, 0);
  setupPositionProbePattern(0, _moduleCount - 7);
  setupPositionAdjustPattern();
  setupTimingPattern();
  setupTypeInfo(test, maskPattern);

  if (_typeNumber >= 7) {
  setupTypeNumber(test);
  }

  if (_dataCache == null) {
  _dataCache = createData(_typeNumber, _errorCorrectionLevel, _dataList);
  }

  mapData(_dataCache, maskPattern);
  };

  var setupPositionProbePattern = function(row, col) {

  for (var r = -1; r <= 7; r += 1) {

  if (row + r <= -1 || _moduleCount <= row + r) continue;

  for (var c = -1; c <= 7; c += 1) {

  if (col + c <= -1 || _moduleCount <= col + c) continue;

  if ( (0 <= r && r <= 6 && (c == 0 || c == 6) )
  || (0 <= c && c <= 6 && (r == 0 || r == 6) )
  || (2 <= r && r <= 4 && 2 <= c && c <= 4) ) {
  _modules[row + r][col + c] = true;
  } else {
  _modules[row + r][col + c] = false;
  }
  }
  }
  };

  var getBestMaskPattern = function() {

  var minLostPoint = 0;
  var pattern = 0;

  for (var i = 0; i < 8; i += 1) {

  makeImpl(true, i);

  var lostPoint = QRUtil.getLostPoint(_this);

  if (i == 0 || minLostPoint > lostPoint) {
  minLostPoint = lostPoint;
  pattern = i;
  }
  }

  return pattern;
  };

  var setupTimingPattern = function() {

  for (var r = 8; r < _moduleCount - 8; r += 1) {
  if (_modules[r][6]!= null) {
  continue;
  }
  _modules[r][6] = (r % 2 == 0);
  }

  for (var c = 8; c < _moduleCount - 8; c += 1) {
  if (_modules[6][c]!= null) {
  continue;
  }
  _modules[6][c] = (c % 2 == 0);
  }
  };

  var setupPositionAdjustPattern = function() {

  var pos = QRUtil.getPatternPosition(_typeNumber);

  for (var i = 0; i < pos.length; i += 1) {

  for (var j = 0; j < pos.length; j += 1) {

  var row = pos[i];
  var col = pos[j];

  if (_modules[row][col]!= null) {
  continue;
  }

  for (var r = -2; r <= 2; r += 1) {

  for (var c = -2; c <= 2; c += 1) {

  if (r == -2 || r == 2 || c == -2 || c == 2
  || (r == 0 && c == 0) ) {
  _modules[row + r][col + c] = true;
  } else {
  _modules[row + r][col + c] = false;
  }
  }
  }
  }
  }
  };

  var setupTypeNumber = function(test) {

  var bits = QRUtil.getBCHTypeNumber(_typeNumber);

  for (var i = 0; i < 18; i += 1) {
  var mod = (!test && ( (bits >> i) & 1) == 1);
  _modules[Math.floor(i / 3)][i % 3 + _moduleCount - 8 - 3] = mod;
  }

  for (var i = 0; i < 18; i += 1) {
  var mod = (!test && ( (bits >> i) & 1) == 1);
  _modules[i % 3 + _moduleCount - 8 - 3][Math.floor(i / 3)] = mod;
  }
  };

  var setupTypeInfo = function(test, maskPattern) {

  var data = (_errorCorrectionLevel << 3) | maskPattern;
  var bits = QRUtil.getBCHTypeInfo(data);

  // vertical
  for (var i = 0; i < 15; i += 1) {

  var mod = (!test && ( (bits >> i) & 1) == 1);

  if (i < 6) {
  _modules[i][8] = mod;
  } else if (i < 8) {
  _modules[i + 1][8] = mod;
  } else {
  _modules[_moduleCount - 15 + i][8] = mod;
  }
  }

  // horizontal
  for (var i = 0; i < 15; i += 1) {

  var mod = (!test && ( (bits >> i) & 1) == 1);

  if (i < 8) {
  _modules[8][_moduleCount - i - 1] = mod;
  } else if (i < 9) {
  _modules[8][15 - i - 1 + 1] = mod;
  } else {
  _modules[8][15 - i - 1] = mod;
  }
  }

  // fixed module
  _modules[_moduleCount - 8][8] = (!test);
  };

  var mapData = function(data, maskPattern) {

  var inc = -1;
  var row = _moduleCount - 1;
  var bitIndex = 7;
  var byteIndex = 0;
  var maskFunc = QRUtil.getMaskFunction(maskPattern);

  for (var col = _moduleCount - 1; col > 0; col -= 2) {

  if (col == 6) col -= 1;

  while (true) {

  for (var c = 0; c < 2; c += 1) {

  if (_modules[row][col - c] == null) {

  var dark = false;

  if (byteIndex < data.length) {
  dark = ( ( (data[byteIndex] >>> bitIndex) & 1) == 1);
  }

  var mask = maskFunc(row, col - c);

  if (mask) {
  dark =!dark;
  }

  _modules[row][col - c] = dark;
  bitIndex -= 1;

  if (bitIndex == -1) {
  byteIndex += 1;
  bitIndex = 7;
  }
  }
  }

  row += inc;

  if (row < 0 || _moduleCount <= row) {
  row -= inc;
  inc = -inc;
  break;
  }
  }
  }
  };

  var createBytes = function(buffer, rsBlocks) {

  var offset = 0;

  var maxDcCount = 0;
  var maxEcCount = 0;

  var dcdata = new Array(rsBlocks.length);
  var ecdata = new Array(rsBlocks.length);

  for (var r = 0; r < rsBlocks.length; r += 1) {

  var dcCount = rsBlocks[r].dataCount;
  var ecCount = rsBlocks[r].totalCount - dcCount;

  maxDcCount = Math.max(maxDcCount, dcCount);
  maxEcCount = Math.max(maxEcCount, ecCount);

  dcdata[r] = new Array(dcCount);

  for (var i = 0; i < dcdata[r].length; i += 1) {
  dcdata[r][i] = 0xff & buffer.getBuffer()[i + offset];
  }
  offset += dcCount;

  var rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
  var rawPoly = qrPolynomial(dcdata[r], rsPoly.getLength() - 1);

  var modPoly = rawPoly.mod(rsPoly);
  ecdata[r] = new Array(rsPoly.getLength() - 1);
  for (var i = 0; i < ecdata[r].length; i += 1) {
  var modIndex = i + modPoly.getLength() - ecdata[r].length;
  ecdata[r][i] = (modIndex >= 0)? modPoly.getAt(modIndex) : 0;
  }
  }

  var totalCodeCount = 0;
  for (var i = 0; i < rsBlocks.length; i += 1) {
  totalCodeCount += rsBlocks[i].totalCount;
  }

  var data = new Array(totalCodeCount);
  var index = 0;

  for (var i = 0; i < maxDcCount; i += 1) {
  for (var r = 0; r < rsBlocks.length; r += 1) {
  if (i < dcdata[r].length) {
  data[index] = dcdata[r][i];
  index += 1;
  }
  }
  }

  for (var i = 0; i < maxEcCount; i += 1) {
  for (var r = 0; r < rsBlocks.length; r += 1) {
  if (i < ecdata[r].length) {
  data[index] = ecdata[r][i];
  index += 1;
  }
  }
  }

  return data;
  };

  var createData = function(typeNumber, errorCorrectionLevel, dataList) {

  var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, errorCorrectionLevel);

  var buffer = qrBitBuffer();

  for (var i = 0; i < dataList.length; i += 1) {
  var data = dataList[i];
  buffer.put(data.getMode(), 4);
  buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber) );
  data.write(buffer);
  }

  // calc num max data.
  var totalDataCount = 0;
  for (var i = 0; i < rsBlocks.length; i += 1) {
  totalDataCount += rsBlocks[i].dataCount;
  }

  if (buffer.getLengthInBits() > totalDataCount * 8) {
  throw 'code length overflow. ('
  + buffer.getLengthInBits()
  + '>'
  + totalDataCount * 8
  + ')';
  }

  // end code
  if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
  buffer.put(0, 4);
  }

  // padding
  while (buffer.getLengthInBits() % 8!= 0) {
  buffer.putBit(false);
  }

  // padding
  while (true) {

  if (buffer.getLengthInBits() >= totalDataCount * 8) {
  break;
  }
  buffer.put(PAD0, 8);

  if (buffer.getLengthInBits() >= totalDataCount * 8) {
  break;
  }
  buffer.put(PAD1, 8);
  }

  return createBytes(buffer, rsBlocks);
  };

  _this.addData = function(data, mode) {

  mode = mode || 'Byte';

  var newData = null;

  switch(mode) {
  case 'Numeric' :
  newData = qrNumber(data);
  break;
  case 'Alphanumeric' :
  newData = qrAlphaNum(data);
  break;
  case 'Byte' :
  newData = qr8BitByte(data);
  break;
  case 'Kanji' :
  newData = qrKanji(data);
  break;
  default :
  throw 'mode:' + mode;
  }

  _dataList.push(newData);
  _dataCache = null;
  };

  _this.isDark = function(row, col) {
  if (row < 0 || _moduleCount <= row || col < 0 || _moduleCount <= col) {
  throw row + ',' + col;
  }
  return _modules[row][col];
  };

  _this.getModuleCount = function() {
  return _moduleCount;
  };

  _this.make = function() {
  if (_typeNumber < 1) {
  var typeNumber = 1;

  for (; typeNumber < 40; typeNumber++) {
  var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, _errorCorrectionLevel);
  var buffer = qrBitBuffer();

  for (var i = 0; i < _dataList.length; i++) {
  var data = _dataList[i];
  buffer.put(data.getMode(), 4);
  buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber) );
  data.write(buffer);
  }

  var totalDataCount = 0;
  for (var i = 0; i < rsBlocks.length; i++) {
  totalDataCount += rsBlocks[i].dataCount;
  }

  if (buffer.getLengthInBits() <= totalDataCount * 8) {
  break;
  }
  }

  _typeNumber = typeNumber;
  }

  makeImpl(false, getBestMaskPattern() );
  };

  _this.createTableTag = function(cellSize, margin) {

  cellSize = cellSize || 2;
  margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

  var qrHtml = '';

  qrHtml += '<table style="';
  qrHtml += ' border-width: 0px; border-style: none;';
  qrHtml += ' border-collapse: collapse;';
  qrHtml += ' padding: 0px; margin: ' + margin + 'px;';
  qrHtml += '">';
  qrHtml += '<tbody>';

  for (var r = 0; r < _this.getModuleCount(); r += 1) {

  qrHtml += '<tr>';

  for (var c = 0; c < _this.getModuleCount(); c += 1) {
  qrHtml += '<td style="';
  qrHtml += ' border-width: 0px; border-style: none;';
  qrHtml += ' border-collapse: collapse;';
  qrHtml += ' padding: 0px; margin: 0px;';
  qrHtml += ' width: ' + cellSize + 'px;';
  qrHtml += ' height: ' + cellSize + 'px;';
  qrHtml += ' background-color: ';
  qrHtml += _this.isDark(r, c)? '#000000' : '#ffffff';
  qrHtml += ';';
  qrHtml += '"/>';
  }

  qrHtml += '</tr>';
  }

  qrHtml += '</tbody>';
  qrHtml += '</table>';

  return qrHtml;
  };

  _this.createSvgTag = function(cellSize, margin, alt, title) {

  var opts = {};
  if (typeof arguments[0] == 'object') {
  // Called by options.
  opts = arguments[0];
  // overwrite cellSize and margin.
  cellSize = opts.cellSize;
  margin = opts.margin;
  alt = opts.alt;
  title = opts.title;
  }

  cellSize = cellSize || 2;
  margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

  // Compose alt property surrogate
  alt = (typeof alt === 'string')? {text: alt} : alt || {};
  alt.text = alt.text || null;
  alt.id = (alt.text)? alt.id || 'qrcode-description' : null;

  // Compose title property surrogate
  title = (typeof title === 'string')? {text: title} : title || {};
  title.text = title.text || null;
  title.id = (title.text)? title.id || 'qrcode-title' : null;

  var size = _this.getModuleCount() * cellSize + margin * 2;
  var c, mc, r, mr, qrSvg='', rect;

  rect = 'l' + cellSize + ',0 0,' + cellSize +
  ' -' + cellSize + ',0 0,-' + cellSize + 'z ';

  qrSvg += '<svg version="1.1" xmlns="http://www.w3.org/2000/svg"';
  qrSvg +=!opts.scalable? ' width="' + size + 'px" height="' + size + 'px"' : '';
  qrSvg += ' viewBox="0 0 ' + size + ' ' + size + '" ';
  qrSvg += ' preserveAspectRatio="xMinYMin meet"';
  qrSvg += (title.text || alt.text)? ' role="img" aria-labelledby="' +
  escapeXml([title.id, alt.id].join(' ').trim() ) + '"' : '';
  qrSvg += '>';
  qrSvg += (title.text)? '<title id="' + escapeXml(title.id) + '">' +
  escapeXml(title.text) + '</title>' : '';
  qrSvg += (alt.text)? '<description id="' + escapeXml(alt.id) + '">' +
  escapeXml(alt.text) + '</description>' : '';
  qrSvg += '<rect width="100%" height="100%" fill="white" cx="0" cy="0"/>';
  qrSvg += '<path d="';

  for (r = 0; r < _this.getModuleCount(); r += 1) {
  mr = r * cellSize + margin;
  for (c = 0; c < _this.getModuleCount(); c += 1) {
  if (_this.isDark(r, c) ) {
  mc = c*cellSize+margin;
  qrSvg += 'M' + mc + ',' + mr + rect;
  }
  }
  }

  qrSvg += '" stroke="transparent" fill="black"/>';
  qrSvg += '</svg>';

  return qrSvg;
  };

  _this.createDataURL = function(cellSize, margin) {

  cellSize = cellSize || 2;
  margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

  var size = _this.getModuleCount() * cellSize + margin * 2;
  var min = margin;
  var max = size - margin;

  return createDataURL(size, size, function(x, y) {
  if (min <= x && x < max && min <= y && y < max) {
  var c = Math.floor( (x - min) / cellSize);
  var r = Math.floor( (y - min) / cellSize);
  return _this.isDark(r, c)? 0 : 1;
  } else {
  return 1;
  }
  } );
  };

  _this.createImgTag = function(cellSize, margin, alt) {

  cellSize = cellSize || 2;
  margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

  var size = _this.getModuleCount() * cellSize + margin * 2;

  var img = '';
  img += '<img';
  img += '\u0020src="';
  img += _this.createDataURL(cellSize, margin);
  img += '"';
  img += '\u0020width="';
  img += size;
  img += '"';
  img += '\u0020height="';
  img += size;
  img += '"';
  if (alt) {
  img += '\u0020alt="';
  img += escapeXml(alt);
  img += '"';
  }
  img += ' loading="lazy" decoding="async"/>';

  return img;
  };

  var escapeXml = function(s) {
  var escaped = '';
  for (var i = 0; i < s.length; i += 1) {
  var c = s.charAt(i);
  switch(c) {
  case '<': escaped += '&lt;'; break;
  case '>': escaped += '&gt;'; break;
  case '&': escaped += '&amp;'; break;
  case '"': escaped += '&quot;'; break;
  default : escaped += c; break;
  }
  }
  return escaped;
  };

  var _createHalfASCII = function(margin) {
  var cellSize = 1;
  margin = (typeof margin == 'undefined')? cellSize * 2 : margin;

  var size = _this.getModuleCount() * cellSize + margin * 2;
  var min = margin;
  var max = size - margin;

  var y, x, r1, r2, p;

  var blocks = {
  '██': '█',
  '█ ': '▀',
  ' █': '▄',
  ' ': ' '
  };

  var blocksLastLineNoMargin = {
  '██': '▀',
  '█ ': '▀',
  ' █': ' ',
  ' ': ' '
  };

  var ascii = '';
  for (y = 0; y < size; y += 2) {
  r1 = Math.floor((y - min) / cellSize);
  r2 = Math.floor((y + 1 - min) / cellSize);
  for (x = 0; x < size; x += 1) {
  p = '█';

  if (min <= x && x < max && min <= y && y < max && _this.isDark(r1, Math.floor((x - min) / cellSize))) {
  p = ' ';
  }

  if (min <= x && x < max && min <= y+1 && y+1 < max && _this.isDark(r2, Math.floor((x - min) / cellSize))) {
  p += ' ';
  }
  else {
  p += '█';
  }

  // Output 2 characters per pixel, to create full square. 1 character per pixels gives only half width of square.
  ascii += (margin < 1 && y+1 >= max)? blocksLastLineNoMargin[p] : blocks[p];
  }

  ascii += '\n';
  }

  if (size % 2 && margin > 0) {
  return ascii.substring(0, ascii.length - size - 1) + Array(size+1).join('▀');
  }

  return ascii.substring(0, ascii.length-1);
  };

  _this.createASCII = function(cellSize, margin) {
  cellSize = cellSize || 1;

  if (cellSize < 2) {
  return _createHalfASCII(margin);
  }

  cellSize -= 1;
  margin = (typeof margin == 'undefined')? cellSize * 2 : margin;

  var size = _this.getModuleCount() * cellSize + margin * 2;
  var min = margin;
  var max = size - margin;

  var y, x, r, p;

  var white = Array(cellSize+1).join('██');
  var black = Array(cellSize+1).join(' ');

  var ascii = '';
  var line = '';
  for (y = 0; y < size; y += 1) {
  r = Math.floor( (y - min) / cellSize);
  line = '';
  for (x = 0; x < size; x += 1) {
  p = 1;

  if (min <= x && x < max && min <= y && y < max && _this.isDark(r, Math.floor((x - min) / cellSize))) {
  p = 0;
  }

  // Output 2 characters per pixel, to create full square. 1 character per pixels gives only half width of square.
  line += p? white : black;
  }

  for (r = 0; r < cellSize; r += 1) {
  ascii += line + '\n';
  }
  }

  return ascii.substring(0, ascii.length-1);
  };

  _this.renderTo2dContext = function(context, cellSize) {
  cellSize = cellSize || 2;
  var length = _this.getModuleCount();
  for (var row = 0; row < length; row++) {
  for (var col = 0; col < length; col++) {
  context.fillStyle = _this.isDark(row, col)? 'black' : 'white';
  context.fillRect(col * cellSize, row * cellSize, cellSize, cellSize);
  }
  }
  }

  return _this;
  };

  //---------------------------------------------------------------------
  // qrcode.stringToBytes
  //---------------------------------------------------------------------

  qrcode.stringToBytesFuncs = {
  'default' : function(s) {
  var bytes = [];
  for (var i = 0; i < s.length; i += 1) {
  var c = s.charCodeAt(i);
  bytes.push(c & 0xff);
  }
  return bytes;
  }
  };

  qrcode.stringToBytes = qrcode.stringToBytesFuncs['default'];

  //---------------------------------------------------------------------
  // qrcode.createStringToBytes
  //---------------------------------------------------------------------

  /**
  * @param unicodeData base64 string of byte array.
  * [16bit Unicode],[16bit Bytes],...
  * @param numChars
  */
  qrcode.createStringToBytes = function(unicodeData, numChars) {

  // create conversion map.

  var unicodeMap = function() {

  var bin = base64DecodeInputStream(unicodeData);
  var read = function() {
  var b = bin.read();
  if (b == -1) throw 'eof';
  return b;
  };

  var count = 0;
  var unicodeMap = {};
  while (true) {
  var b0 = bin.read();
  if (b0 == -1) break;
  var b1 = read();
  var b2 = read();
  var b3 = read();
  var k = String.fromCharCode( (b0 << 8) | b1);
  var v = (b2 << 8) | b3;
  unicodeMap[k] = v;
  count += 1;
  }
  if (count!= numChars) {
  throw count + '!= ' + numChars;
  }

  return unicodeMap;
  }();

  var unknownChar = '?'.charCodeAt(0);

  return function(s) {
  var bytes = [];
  for (var i = 0; i < s.length; i += 1) {
  var c = s.charCodeAt(i);
  if (c < 128) {
  bytes.push(c);
  } else {
  var b = unicodeMap[s.charAt(i)];
  if (typeof b == 'number') {
  if ( (b & 0xff) == b) {
  // 1byte
  bytes.push(b);
  } else {
  // 2bytes
  bytes.push(b >>> 8);
  bytes.push(b & 0xff);
  }
  } else {
  bytes.push(unknownChar);
  }
  }
  }
  return bytes;
  };
  };

  //---------------------------------------------------------------------
  // QRMode
  //---------------------------------------------------------------------

  var QRMode = {
  MODE_NUMBER : 1 << 0,
  MODE_ALPHA_NUM : 1 << 1,
  MODE_8BIT_BYTE : 1 << 2,
  MODE_KANJI : 1 << 3
  };

  //---------------------------------------------------------------------
  // QRErrorCorrectionLevel
  //---------------------------------------------------------------------

  var QRErrorCorrectionLevel = {
  L : 1,
  M : 0,
  Q : 3,
  H : 2
  };

  //---------------------------------------------------------------------
  // QRMaskPattern
  //---------------------------------------------------------------------

  var QRMaskPattern = {
  PATTERN000 : 0,
  PATTERN001 : 1,
  PATTERN010 : 2,
  PATTERN011 : 3,
  PATTERN100 : 4,
  PATTERN101 : 5,
  PATTERN110 : 6,
  PATTERN111 : 7
  };

  //---------------------------------------------------------------------
  // QRUtil
  //---------------------------------------------------------------------

  var QRUtil = function() {

  var PATTERN_POSITION_TABLE = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110],
  [6, 30, 58, 86, 114],
  [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126],
  [6, 26, 52, 78, 104, 130],
  [6, 30, 56, 82, 108, 134],
  [6, 34, 60, 86, 112, 138],
  [6, 30, 58, 86, 114, 142],
  [6, 34, 62, 90, 118, 146],
  [6, 30, 54, 78, 102, 126, 150],
  [6, 24, 50, 76, 102, 128, 154],
  [6, 28, 54, 80, 106, 132, 158],
  [6, 32, 58, 84, 110, 136, 162],
  [6, 26, 54, 82, 110, 138, 166],
  [6, 30, 58, 86, 114, 142, 170]
  ];
  var G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | (1 << 0);
  var G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | (1 << 0);
  var G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);

  var _this = {};

  var getBCHDigit = function(data) {
  var digit = 0;
  while (data!= 0) {
  digit += 1;
  data >>>= 1;
  }
  return digit;
  };

  _this.getBCHTypeInfo = function(data) {
  var d = data << 10;
  while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
  d ^= (G15 << (getBCHDigit(d) - getBCHDigit(G15) ) );
  }
  return ( (data << 10) | d) ^ G15_MASK;
  };

  _this.getBCHTypeNumber = function(data) {
  var d = data << 12;
  while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
  d ^= (G18 << (getBCHDigit(d) - getBCHDigit(G18) ) );
  }
  return (data << 12) | d;
  };

  _this.getPatternPosition = function(typeNumber) {
  return PATTERN_POSITION_TABLE[typeNumber - 1];
  };

  _this.getMaskFunction = function(maskPattern) {

  switch (maskPattern) {

  case QRMaskPattern.PATTERN000 :
  return function(i, j) { return (i + j) % 2 == 0; };
  case QRMaskPattern.PATTERN001 :
  return function(i, j) { return i % 2 == 0; };
  case QRMaskPattern.PATTERN010 :
  return function(i, j) { return j % 3 == 0; };
  case QRMaskPattern.PATTERN011 :
  return function(i, j) { return (i + j) % 3 == 0; };
  case QRMaskPattern.PATTERN100 :
  return function(i, j) { return (Math.floor(i / 2) + Math.floor(j / 3) ) % 2 == 0; };
  case QRMaskPattern.PATTERN101 :
  return function(i, j) { return (i * j) % 2 + (i * j) % 3 == 0; };
  case QRMaskPattern.PATTERN110 :
  return function(i, j) { return ( (i * j) % 2 + (i * j) % 3) % 2 == 0; };
  case QRMaskPattern.PATTERN111 :
  return function(i, j) { return ( (i * j) % 3 + (i + j) % 2) % 2 == 0; };

  default :
  throw 'bad maskPattern:' + maskPattern;
  }
  };

  _this.getErrorCorrectPolynomial = function(errorCorrectLength) {
  var a = qrPolynomial([1], 0);
  for (var i = 0; i < errorCorrectLength; i += 1) {
  a = a.multiply(qrPolynomial([1, QRMath.gexp(i)], 0) );
  }
  return a;
  };

  _this.getLengthInBits = function(mode, type) {

  if (1 <= type && type < 10) {

  // 1 - 9

  switch(mode) {
  case QRMode.MODE_NUMBER : return 10;
  case QRMode.MODE_ALPHA_NUM : return 9;
  case QRMode.MODE_8BIT_BYTE : return 8;
  case QRMode.MODE_KANJI : return 8;
  default :
  throw 'mode:' + mode;
  }

  } else if (type < 27) {

  // 10 - 26

  switch(mode) {
  case QRMode.MODE_NUMBER : return 12;
  case QRMode.MODE_ALPHA_NUM : return 11;
  case QRMode.MODE_8BIT_BYTE : return 16;
  case QRMode.MODE_KANJI : return 10;
  default :
  throw 'mode:' + mode;
  }

  } else if (type < 41) {

  // 27 - 40

  switch(mode) {
  case QRMode.MODE_NUMBER : return 14;
  case QRMode.MODE_ALPHA_NUM : return 13;
  case QRMode.MODE_8BIT_BYTE : return 16;
  case QRMode.MODE_KANJI : return 12;
  default :
  throw 'mode:' + mode;
  }

  } else {
  throw 'type:' + type;
  }
  };

  _this.getLostPoint = function(qrcode) {

  var moduleCount = qrcode.getModuleCount();

  var lostPoint = 0;

  // LEVEL1

  for (var row = 0; row < moduleCount; row += 1) {
  for (var col = 0; col < moduleCount; col += 1) {

  var sameCount = 0;
  var dark = qrcode.isDark(row, col);

  for (var r = -1; r <= 1; r += 1) {

  if (row + r < 0 || moduleCount <= row + r) {
  continue;
  }

  for (var c = -1; c <= 1; c += 1) {

  if (col + c < 0 || moduleCount <= col + c) {
  continue;
  }

  if (r == 0 && c == 0) {
  continue;
  }

  if (dark == qrcode.isDark(row + r, col + c) ) {
  sameCount += 1;
  }
  }
  }

  if (sameCount > 5) {
  lostPoint += (3 + sameCount - 5);
  }
  }
  };

  // LEVEL2

  for (var row = 0; row < moduleCount - 1; row += 1) {
  for (var col = 0; col < moduleCount - 1; col += 1) {
  var count = 0;
  if (qrcode.isDark(row, col) ) count += 1;
  if (qrcode.isDark(row + 1, col) ) count += 1;
  if (qrcode.isDark(row, col + 1) ) count += 1;
  if (qrcode.isDark(row + 1, col + 1) ) count += 1;
  if (count == 0 || count == 4) {
  lostPoint += 3;
  }
  }
  }

  // LEVEL3

  for (var row = 0; row < moduleCount; row += 1) {
  for (var col = 0; col < moduleCount - 6; col += 1) {
  if (qrcode.isDark(row, col)
  &&!qrcode.isDark(row, col + 1)
  && qrcode.isDark(row, col + 2)
  && qrcode.isDark(row, col + 3)
  && qrcode.isDark(row, col + 4)
  &&!qrcode.isDark(row, col + 5)
  && qrcode.isDark(row, col + 6) ) {
  lostPoint += 40;
  }
  }
  }

  for (var col = 0; col < moduleCount; col += 1) {
  for (var row = 0; row < moduleCount - 6; row += 1) {
  if (qrcode.isDark(row, col)
  &&!qrcode.isDark(row + 1, col)
  && qrcode.isDark(row + 2, col)
  && qrcode.isDark(row + 3, col)
  && qrcode.isDark(row + 4, col)
  &&!qrcode.isDark(row + 5, col)
  && qrcode.isDark(row + 6, col) ) {
  lostPoint += 40;
  }
  }
  }

  // LEVEL4

  var darkCount = 0;

  for (var col = 0; col < moduleCount; col += 1) {
  for (var row = 0; row < moduleCount; row += 1) {
  if (qrcode.isDark(row, col) ) {
  darkCount += 1;
  }
  }
  }

  var ratio = Math.abs(100 * darkCount / moduleCount / moduleCount - 50) / 5;
  lostPoint += ratio * 10;

  return lostPoint;
  };

  return _this;
  }();

  //---------------------------------------------------------------------
  // QRMath
  //---------------------------------------------------------------------

  var QRMath = function() {

  var EXP_TABLE = new Array(256);
  var LOG_TABLE = new Array(256);

  // initialize tables
  for (var i = 0; i < 8; i += 1) {
  EXP_TABLE[i] = 1 << i;
  }
  for (var i = 8; i < 256; i += 1) {
  EXP_TABLE[i] = EXP_TABLE[i - 4]
  ^ EXP_TABLE[i - 5]
  ^ EXP_TABLE[i - 6]
  ^ EXP_TABLE[i - 8];
  }
  for (var i = 0; i < 255; i += 1) {
  LOG_TABLE[EXP_TABLE[i] ] = i;
  }

  var _this = {};

  _this.glog = function(n) {

  if (n < 1) {
  throw 'glog(' + n + ')';
  }

  return LOG_TABLE[n];
  };

  _this.gexp = function(n) {

  while (n < 0) {
  n += 255;
  }

  while (n >= 256) {
  n -= 255;
  }

  return EXP_TABLE[n];
  };

  return _this;
  }();

  //---------------------------------------------------------------------
  // qrPolynomial
  //---------------------------------------------------------------------

  function qrPolynomial(num, shift) {

  if (typeof num.length == 'undefined') {
  throw num.length + '/' + shift;
  }

  var _num = function() {
  var offset = 0;
  while (offset < num.length && num[offset] == 0) {
  offset += 1;
  }
  var _num = new Array(num.length - offset + shift);
  for (var i = 0; i < num.length - offset; i += 1) {
  _num[i] = num[i + offset];
  }
  return _num;
  }();

  var _this = {};

  _this.getAt = function(index) {
  return _num[index];
  };

  _this.getLength = function() {
  return _num.length;
  };

  _this.multiply = function(e) {

  var num = new Array(_this.getLength() + e.getLength() - 1);

  for (var i = 0; i < _this.getLength(); i += 1) {
  for (var j = 0; j < e.getLength(); j += 1) {
  num[i + j] ^= QRMath.gexp(QRMath.glog(_this.getAt(i) ) + QRMath.glog(e.getAt(j) ) );
  }
  }

  return qrPolynomial(num, 0);
  };

  _this.mod = function(e) {

  if (_this.getLength() - e.getLength() < 0) {
  return _this;
  }

  var ratio = QRMath.glog(_this.getAt(0) ) - QRMath.glog(e.getAt(0) );

  var num = new Array(_this.getLength() );
  for (var i = 0; i < _this.getLength(); i += 1) {
  num[i] = _this.getAt(i);
  }

  for (var i = 0; i < e.getLength(); i += 1) {
  num[i] ^= QRMath.gexp(QRMath.glog(e.getAt(i) ) + ratio);
  }

  // recursive call
  return qrPolynomial(num, 0).mod(e);
  };

  return _this;
  };

  //---------------------------------------------------------------------
  // QRRSBlock
  //---------------------------------------------------------------------

  var QRRSBlock = function() {

  var RS_BLOCK_TABLE = [

  // L
  // M
  // Q
  // H

  // 1
  [1, 26, 19],
  [1, 26, 16],
  [1, 26, 13],
  [1, 26, 9],

  // 2
  [1, 44, 34],
  [1, 44, 28],
  [1, 44, 22],
  [1, 44, 16],

  // 3
  [1, 70, 55],
  [1, 70, 44],
  [2, 35, 17],
  [2, 35, 13],

  // 4
  [1, 100, 80],
  [2, 50, 32],
  [2, 50, 24],
  [4, 25, 9],

  // 5
  [1, 134, 108],
  [2, 67, 43],
  [2, 33, 15, 2, 34, 16],
  [2, 33, 11, 2, 34, 12],

  // 6
  [2, 86, 68],
  [4, 43, 27],
  [4, 43, 19],
  [4, 43, 15],

  // 7
  [2, 98, 78],
  [4, 49, 31],
  [2, 32, 14, 4, 33, 15],
  [4, 39, 13, 1, 40, 14],

  // 8
  [2, 121, 97],
  [2, 60, 38, 2, 61, 39],
  [4, 40, 18, 2, 41, 19],
  [4, 40, 14, 2, 41, 15],

  // 9
  [2, 146, 116],
  [3, 58, 36, 2, 59, 37],
  [4, 36, 16, 4, 37, 17],
  [4, 36, 12, 4, 37, 13],

  // 10
  [2, 86, 68, 2, 87, 69],
  [4, 69, 43, 1, 70, 44],
  [6, 43, 19, 2, 44, 20],
  [6, 43, 15, 2, 44, 16],

  // 11
  [4, 101, 81],
  [1, 80, 50, 4, 81, 51],
  [4, 50, 22, 4, 51, 23],
  [3, 36, 12, 8, 37, 13],

  // 12
  [2, 116, 92, 2, 117, 93],
  [6, 58, 36, 2, 59, 37],
  [4, 46, 20, 6, 47, 21],
  [7, 42, 14, 4, 43, 15],

  // 13
  [4, 133, 107],
  [8, 59, 37, 1, 60, 38],
  [8, 44, 20, 4, 45, 21],
  [12, 33, 11, 4, 34, 12],

  // 14
  [3, 145, 115, 1, 146, 116],
  [4, 64, 40, 5, 65, 41],
  [11, 36, 16, 5, 37, 17],
  [11, 36, 12, 5, 37, 13],

  // 15
  [5, 109, 87, 1, 110, 88],
  [5, 65, 41, 5, 66, 42],
  [5, 54, 24, 7, 55, 25],
  [11, 36, 12, 7, 37, 13],

  // 16
  [5, 122, 98, 1, 123, 99],
  [7, 73, 45, 3, 74, 46],
  [15, 43, 19, 2, 44, 20],
  [3, 45, 15, 13, 46, 16],

  // 17
  [1, 135, 107, 5, 136, 108],
  [10, 74, 46, 1, 75, 47],
  [1, 50, 22, 15, 51, 23],
  [2, 42, 14, 17, 43, 15],

  // 18
  [5, 150, 120, 1, 151, 121],
  [9, 69, 43, 4, 70, 44],
  [17, 50, 22, 1, 51, 23],
  [2, 42, 14, 19, 43, 15],

  // 19
  [3, 141, 113, 4, 142, 114],
  [3, 70, 44, 11, 71, 45],
  [17, 47, 21, 4, 48, 22],
  [9, 39, 13, 16, 40, 14],

  // 20
  [3, 135, 107, 5, 136, 108],
  [3, 67, 41, 13, 68, 42],
  [15, 54, 24, 5, 55, 25],
  [15, 43, 15, 10, 44, 16],

  // 21
  [4, 144, 116, 4, 145, 117],
  [17, 68, 42],
  [17, 50, 22, 6, 51, 23],
  [19, 46, 16, 6, 47, 17],

  // 22
  [2, 139, 111, 7, 140, 112],
  [17, 74, 46],
  [7, 54, 24, 16, 55, 25],
  [34, 37, 13],

  // 23
  [4, 151, 121, 5, 152, 122],
  [4, 75, 47, 14, 76, 48],
  [11, 54, 24, 14, 55, 25],
  [16, 45, 15, 14, 46, 16],

  // 24
  [6, 147, 117, 4, 148, 118],
  [6, 73, 45, 14, 74, 46],
  [11, 54, 24, 16, 55, 25],
  [30, 46, 16, 2, 47, 17],

  // 25
  [8, 132, 106, 4, 133, 107],
  [8, 75, 47, 13, 76, 48],
  [7, 54, 24, 22, 55, 25],
  [22, 45, 15, 13, 46, 16],

  // 26
  [10, 142, 114, 2, 143, 115],
  [19, 74, 46, 4, 75, 47],
  [28, 50, 22, 6, 51, 23],
  [33, 46, 16, 4, 47, 17],

  // 27
  [8, 152, 122, 4, 153, 123],
  [22, 73, 45, 3, 74, 46],
  [8, 53, 23, 26, 54, 24],
  [12, 45, 15, 28, 46, 16],

  // 28
  [3, 147, 117, 10, 148, 118],
  [3, 73, 45, 23, 74, 46],
  [4, 54, 24, 31, 55, 25],
  [11, 45, 15, 31, 46, 16],

  // 29
  [7, 146, 116, 7, 147, 117],
  [21, 73, 45, 7, 74, 46],
  [1, 53, 23, 37, 54, 24],
  [19, 45, 15, 26, 46, 16],

  // 30
  [5, 145, 115, 10, 146, 116],
  [19, 75, 47, 10, 76, 48],
  [15, 54, 24, 25, 55, 25],
  [23, 45, 15, 25, 46, 16],

  // 31
  [13, 145, 115, 3, 146, 116],
  [2, 74, 46, 29, 75, 47],
  [42, 54, 24, 1, 55, 25],
  [23, 45, 15, 28, 46, 16],

  // 32
  [17, 145, 115],
  [10, 74, 46, 23, 75, 47],
  [10, 54, 24, 35, 55, 25],
  [19, 45, 15, 35, 46, 16],

  // 33
  [17, 145, 115, 1, 146, 116],
  [14, 74, 46, 21, 75, 47],
  [29, 54, 24, 19, 55, 25],
  [11, 45, 15, 46, 46, 16],

  // 34
  [13, 145, 115, 6, 146, 116],
  [14, 74, 46, 23, 75, 47],
  [44, 54, 24, 7, 55, 25],
  [59, 46, 16, 1, 47, 17],

  // 35
  [12, 151, 121, 7, 152, 122],
  [12, 75, 47, 26, 76, 48],
  [39, 54, 24, 14, 55, 25],
  [22, 45, 15, 41, 46, 16],

  // 36
  [6, 151, 121, 14, 152, 122],
  [6, 75, 47, 34, 76, 48],
  [46, 54, 24, 10, 55, 25],
  [2, 45, 15, 64, 46, 16],

  // 37
  [17, 152, 122, 4, 153, 123],
  [29, 74, 46, 14, 75, 47],
  [49, 54, 24, 10, 55, 25],
  [24, 45, 15, 46, 46, 16],

  // 38
  [4, 152, 122, 18, 153, 123],
  [13, 74, 46, 32, 75, 47],
  [48, 54, 24, 14, 55, 25],
  [42, 45, 15, 32, 46, 16],

  // 39
  [20, 147, 117, 4, 148, 118],
  [40, 75, 47, 7, 76, 48],
  [43, 54, 24, 22, 55, 25],
  [10, 45, 15, 67, 46, 16],

  // 40
  [19, 148, 118, 6, 149, 119],
  [18, 75, 47, 31, 76, 48],
  [34, 54, 24, 34, 55, 25],
  [20, 45, 15, 61, 46, 16]
  ];

  var qrRSBlock = function(totalCount, dataCount) {
  var _this = {};
  _this.totalCount = totalCount;
  _this.dataCount = dataCount;
  return _this;
  };

  var _this = {};

  var getRsBlockTable = function(typeNumber, errorCorrectionLevel) {

  switch(errorCorrectionLevel) {
  case QRErrorCorrectionLevel.L :
  return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 0];
  case QRErrorCorrectionLevel.M :
  return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 1];
  case QRErrorCorrectionLevel.Q :
  return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 2];
  case QRErrorCorrectionLevel.H :
  return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 3];
  default :
  return undefined;
  }
  };

  _this.getRSBlocks = function(typeNumber, errorCorrectionLevel) {

  var rsBlock = getRsBlockTable(typeNumber, errorCorrectionLevel);

  if (typeof rsBlock == 'undefined') {
  throw 'bad rs block @ typeNumber:' + typeNumber +
  '/errorCorrectionLevel:' + errorCorrectionLevel;
  }

  var length = rsBlock.length / 3;

  var list = [];

  for (var i = 0; i < length; i += 1) {

  var count = rsBlock[i * 3 + 0];
  var totalCount = rsBlock[i * 3 + 1];
  var dataCount = rsBlock[i * 3 + 2];

  for (var j = 0; j < count; j += 1) {
  list.push(qrRSBlock(totalCount, dataCount) );
  }
  }

  return list;
  };

  return _this;
  }();

  //---------------------------------------------------------------------
  // qrBitBuffer
  //---------------------------------------------------------------------

  var qrBitBuffer = function() {

  var _buffer = [];
  var _length = 0;

  var _this = {};

  _this.getBuffer = function() {
  return _buffer;
  };

  _this.getAt = function(index) {
  var bufIndex = Math.floor(index / 8);
  return ( (_buffer[bufIndex] >>> (7 - index % 8) ) & 1) == 1;
  };

  _this.put = function(num, length) {
  for (var i = 0; i < length; i += 1) {
  _this.putBit( ( (num >>> (length - i - 1) ) & 1) == 1);
  }
  };

  _this.getLengthInBits = function() {
  return _length;
  };

  _this.putBit = function(bit) {

  var bufIndex = Math.floor(_length / 8);
  if (_buffer.length <= bufIndex) {
  _buffer.push(0);
  }

  if (bit) {
  _buffer[bufIndex] |= (0x80 >>> (_length % 8) );
  }

  _length += 1;
  };

  return _this;
  };

  //---------------------------------------------------------------------
  // qrNumber
  //---------------------------------------------------------------------

  var qrNumber = function(data) {

  var _mode = QRMode.MODE_NUMBER;
  var _data = data;

  var _this = {};

  _this.getMode = function() {
  return _mode;
  };

  _this.getLength = function(buffer) {
  return _data.length;
  };

  _this.write = function(buffer) {

  var data = _data;

  var i = 0;

  while (i + 2 < data.length) {
  buffer.put(strToNum(data.substring(i, i + 3) ), 10);
  i += 3;
  }

  if (i < data.length) {
  if (data.length - i == 1) {
  buffer.put(strToNum(data.substring(i, i + 1) ), 4);
  } else if (data.length - i == 2) {
  buffer.put(strToNum(data.substring(i, i + 2) ), 7);
  }
  }
  };

  var strToNum = function(s) {
  var num = 0;
  for (var i = 0; i < s.length; i += 1) {
  num = num * 10 + chatToNum(s.charAt(i) );
  }
  return num;
  };

  var chatToNum = function(c) {
  if ('0' <= c && c <= '9') {
  return c.charCodeAt(0) - '0'.charCodeAt(0);
  }
  throw 'illegal char :' + c;
  };

  return _this;
  };

  //---------------------------------------------------------------------
  // qrAlphaNum
  //---------------------------------------------------------------------

  var qrAlphaNum = function(data) {

  var _mode = QRMode.MODE_ALPHA_NUM;
  var _data = data;

  var _this = {};

  _this.getMode = function() {
  return _mode;
  };

  _this.getLength = function(buffer) {
  return _data.length;
  };

  _this.write = function(buffer) {

  var s = _data;

  var i = 0;

  while (i + 1 < s.length) {
  buffer.put(
  getCode(s.charAt(i) ) * 45 +
  getCode(s.charAt(i + 1) ), 11);
  i += 2;
  }

  if (i < s.length) {
  buffer.put(getCode(s.charAt(i) ), 6);
  }
  };

  var getCode = function(c) {

  if ('0' <= c && c <= '9') {
  return c.charCodeAt(0) - '0'.charCodeAt(0);
  } else if ('A' <= c && c <= 'Z') {
  return c.charCodeAt(0) - 'A'.charCodeAt(0) + 10;
  } else {
  switch (c) {
  case ' ' : return 36;
  case '$' : return 37;
  case '%' : return 38;
  case '*' : return 39;
  case '+' : return 40;
  case '-' : return 41;
  case '.' : return 42;
  case '/' : return 43;
  case ':' : return 44;
  default :
  throw 'illegal char :' + c;
  }
  }
  };

  return _this;
  };

  //---------------------------------------------------------------------
  // qr8BitByte
  //---------------------------------------------------------------------

  var qr8BitByte = function(data) {

  var _mode = QRMode.MODE_8BIT_BYTE;
  var _data = data;
  var _bytes = qrcode.stringToBytes(data);

  var _this = {};

  _this.getMode = function() {
  return _mode;
  };

  _this.getLength = function(buffer) {
  return _bytes.length;
  };

  _this.write = function(buffer) {
  for (var i = 0; i < _bytes.length; i += 1) {
  buffer.put(_bytes[i], 8);
  }
  };

  return _this;
  };

  //---------------------------------------------------------------------
  // qrKanji
  //---------------------------------------------------------------------

  var qrKanji = function(data) {

  var _mode = QRMode.MODE_KANJI;
  var _data = data;

  var stringToBytes = qrcode.stringToBytesFuncs['SJIS'];
  if (!stringToBytes) {
  throw 'sjis not supported.';
  }
 !function(c, code) {
  // self test for sjis support.
  var test = stringToBytes(c);
  if (test.length!= 2 || ( (test[0] << 8) | test[1])!= code) {
  throw 'sjis not supported.';
  }
  }('\u53cb', 0x9746);

  var _bytes = stringToBytes(data);

  var _this = {};

  _this.getMode = function() {
  return _mode;
  };

  _this.getLength = function(buffer) {
  return ~~(_bytes.length / 2);
  };

  _this.write = function(buffer) {

  var data = _bytes;

  var i = 0;

  while (i + 1 < data.length) {

  var c = ( (0xff & data[i]) << 8) | (0xff & data[i + 1]);

  if (0x8140 <= c && c <= 0x9FFC) {
  c -= 0x8140;
  } else if (0xE040 <= c && c <= 0xEBBF) {
  c -= 0xC140;
  } else {
  throw 'illegal char at ' + (i + 1) + '/' + c;
  }

  c = ( (c >>> 8) & 0xff) * 0xC0 + (c & 0xff);

  buffer.put(c, 13);

  i += 2;
  }

  if (i < data.length) {
  throw 'illegal char at ' + (i + 1);
  }
  };

  return _this;
  };

  //=====================================================================
  // GIF Support etc.
  //

  //---------------------------------------------------------------------
  // byteArrayOutputStream
  //---------------------------------------------------------------------

  var byteArrayOutputStream = function() {

  var _bytes = [];

  var _this = {};

  _this.writeByte = function(b) {
  _bytes.push(b & 0xff);
  };

  _this.writeShort = function(i) {
  _this.writeByte(i);
  _this.writeByte(i >>> 8);
  };

  _this.writeBytes = function(b, off, len) {
  off = off || 0;
  len = len || b.length;
  for (var i = 0; i < len; i += 1) {
  _this.writeByte(b[i + off]);
  }
  };

  _this.writeString = function(s) {
  for (var i = 0; i < s.length; i += 1) {
  _this.writeByte(s.charCodeAt(i) );
  }
  };

  _this.toByteArray = function() {
  return _bytes;
  };

  _this.toString = function() {
  var s = '';
  s += '[';
  for (var i = 0; i < _bytes.length; i += 1) {
  if (i > 0) {
  s += ',';
  }
  s += _bytes[i];
  }
  s += ']';
  return s;
  };

  return _this;
  };

  //---------------------------------------------------------------------
  // base64EncodeOutputStream
  //---------------------------------------------------------------------

  var base64EncodeOutputStream = function() {

  var _buffer = 0;
  var _buflen = 0;
  var _length = 0;
  var _base64 = '';

  var _this = {};

  var writeEncoded = function(b) {
  _base64 += String.fromCharCode(encode(b & 0x3f) );
  };

  var encode = function(n) {
  if (n < 0) {
  // error.
  } else if (n < 26) {
  return 0x41 + n;
  } else if (n < 52) {
  return 0x61 + (n - 26);
  } else if (n < 62) {
  return 0x30 + (n - 52);
  } else if (n == 62) {
  return 0x2b;
  } else if (n == 63) {
  return 0x2f;
  }
  throw 'n:' + n;
  };

  _this.writeByte = function(n) {

  _buffer = (_buffer << 8) | (n & 0xff);
  _buflen += 8;
  _length += 1;

  while (_buflen >= 6) {
  writeEncoded(_buffer >>> (_buflen - 6) );
  _buflen -= 6;
  }
  };

  _this.flush = function() {

  if (_buflen > 0) {
  writeEncoded(_buffer << (6 - _buflen) );
  _buffer = 0;
  _buflen = 0;
  }

  if (_length % 3!= 0) {
  // padding
  var padlen = 3 - _length % 3;
  for (var i = 0; i < padlen; i += 1) {
  _base64 += '=';
  }
  }
  };

  _this.toString = function() {
  return _base64;
  };

  return _this;
  };

  //---------------------------------------------------------------------
  // base64DecodeInputStream
  //---------------------------------------------------------------------

  var base64DecodeInputStream = function(str) {

  var _str = str;
  var _pos = 0;
  var _buffer = 0;
  var _buflen = 0;

  var _this = {};

  _this.read = function() {

  while (_buflen < 8) {

  if (_pos >= _str.length) {
  if (_buflen == 0) {
  return -1;
  }
  throw 'unexpected end of file./' + _buflen;
  }

  var c = _str.charAt(_pos);
  _pos += 1;

  if (c == '=') {
  _buflen = 0;
  return -1;
  } else if (c.match(/^\s$/) ) {
  // ignore if whitespace.
  continue;
  }

  _buffer = (_buffer << 6) | decode(c.charCodeAt(0) );
  _buflen += 6;
  }

  var n = (_buffer >>> (_buflen - 8) ) & 0xff;
  _buflen -= 8;
  return n;
  };

  var decode = function(c) {
  if (0x41 <= c && c <= 0x5a) {
  return c - 0x41;
  } else if (0x61 <= c && c <= 0x7a) {
  return c - 0x61 + 26;
  } else if (0x30 <= c && c <= 0x39) {
  return c - 0x30 + 52;
  } else if (c == 0x2b) {
  return 62;
  } else if (c == 0x2f) {
  return 63;
  } else {
  throw 'c:' + c;
  }
  };

  return _this;
  };

  //---------------------------------------------------------------------
  // gifImage (B/W)
  //---------------------------------------------------------------------

  var gifImage = function(width, height) {

  var _width = width;
  var _height = height;
  var _data = new Array(width * height);

  var _this = {};

  _this.setPixel = function(x, y, pixel) {
  _data[y * _width + x] = pixel;
  };

  _this.write = function(out) {

  //---------------------------------
  // GIF Signature

  out.writeString('GIF87a');

  //---------------------------------
  // Screen Descriptor

  out.writeShort(_width);
  out.writeShort(_height);

  out.writeByte(0x80); // 2bit
  out.writeByte(0);
  out.writeByte(0);

  //---------------------------------
  // Global Color Map

  // black
  out.writeByte(0x00);
  out.writeByte(0x00);
  out.writeByte(0x00);

  // white
  out.writeByte(0xff);
  out.writeByte(0xff);
  out.writeByte(0xff);

  //---------------------------------
  // Image Descriptor

  out.writeString(',');
  out.writeShort(0);
  out.writeShort(0);
  out.writeShort(_width);
  out.writeShort(_height);
  out.writeByte(0);

  //---------------------------------
  // Local Color Map

  //---------------------------------
  // Raster Data

  var lzwMinCodeSize = 2;
  var raster = getLZWRaster(lzwMinCodeSize);

  out.writeByte(lzwMinCodeSize);

  var offset = 0;

  while (raster.length - offset > 255) {
  out.writeByte(255);
  out.writeBytes(raster, offset, 255);
  offset += 255;
  }

  out.writeByte(raster.length - offset);
  out.writeBytes(raster, offset, raster.length - offset);
  out.writeByte(0x00);

  //---------------------------------
  // GIF Terminator
  out.writeString(';');
  };

  var bitOutputStream = function(out) {

  var _out = out;
  var _bitLength = 0;
  var _bitBuffer = 0;

  var _this = {};

  _this.write = function(data, length) {

  if ( (data >>> length)!= 0) {
  throw 'length over';
  }

  while (_bitLength + length >= 8) {
  _out.writeByte(0xff & ( (data << _bitLength) | _bitBuffer) );
  length -= (8 - _bitLength);
  data >>>= (8 - _bitLength);
  _bitBuffer = 0;
  _bitLength = 0;
  }

  _bitBuffer = (data << _bitLength) | _bitBuffer;
  _bitLength = _bitLength + length;
  };

  _this.flush = function() {
  if (_bitLength > 0) {
  _out.writeByte(_bitBuffer);
  }
  };

  return _this;
  };

  var getLZWRaster = function(lzwMinCodeSize) {

  var clearCode = 1 << lzwMinCodeSize;
  var endCode = (1 << lzwMinCodeSize) + 1;
  var bitLength = lzwMinCodeSize + 1;

  // Setup LZWTable
  var table = lzwTable();

  for (var i = 0; i < clearCode; i += 1) {
  table.add(String.fromCharCode(i) );
  }
  table.add(String.fromCharCode(clearCode) );
  table.add(String.fromCharCode(endCode) );

  var byteOut = byteArrayOutputStream();
  var bitOut = bitOutputStream(byteOut);

  // clear code
  bitOut.write(clearCode, bitLength);

  var dataIndex = 0;

  var s = String.fromCharCode(_data[dataIndex]);
  dataIndex += 1;

  while (dataIndex < _data.length) {

  var c = String.fromCharCode(_data[dataIndex]);
  dataIndex += 1;

  if (table.contains(s + c) ) {

  s = s + c;

  } else {

  bitOut.write(table.indexOf(s), bitLength);

  if (table.size() < 0xfff) {

  if (table.size() == (1 << bitLength) ) {
  bitLength += 1;
  }

  table.add(s + c);
  }

  s = c;
  }
  }

  bitOut.write(table.indexOf(s), bitLength);

  // end code
  bitOut.write(endCode, bitLength);

  bitOut.flush();

  return byteOut.toByteArray();
  };

  var lzwTable = function() {

  var _map = {};
  var _size = 0;

  var _this = {};

  _this.add = function(key) {
  if (_this.contains(key) ) {
  throw 'dup key:' + key;
  }
  _map[key] = _size;
  _size += 1;
  };

  _this.size = function() {
  return _size;
  };

  _this.indexOf = function(key) {
  return _map[key];
  };

  _this.contains = function(key) {
  return typeof _map[key]!= 'undefined';
  };

  return _this;
  };

  return _this;
  };

  var createDataURL = function(width, height, getPixel) {
  var gif = gifImage(width, height);
  for (var y = 0; y < height; y += 1) {
  for (var x = 0; x < width; x += 1) {
  gif.setPixel(x, y, getPixel(x, y) );
  }
  }

  var b = byteArrayOutputStream();
  gif.write(b);

  var base64 = base64EncodeOutputStream();
  var bytes = b.toByteArray();
  for (var i = 0; i < bytes.length; i += 1) {
  base64.writeByte(bytes[i]);
  }
  base64.flush();

  return 'data:image/gif;base64,' + base64;
  };

  //---------------------------------------------------------------------
  // returns qrcode function.

  return qrcode;
}();

// multibyte support
!function() {

  qrcode.stringToBytesFuncs['UTF-8'] = function(s) {
  // http://stackoverflow.com/questions/18729405/how-to-convert-utf8-string-to-byte-array
  function toUTF8Array(str) {
  var utf8 = [];
  for (var i=0; i < str.length; i++) {
  var charcode = str.charCodeAt(i);
  if (charcode < 0x80) utf8.push(charcode);
  else if (charcode < 0x800) {
  utf8.push(0xc0 | (charcode >> 6),
  0x80 | (charcode & 0x3f));
  }
  else if (charcode < 0xd800 || charcode >= 0xe000) {
  utf8.push(0xe0 | (charcode >> 12),
  0x80 | ((charcode>>6) & 0x3f),
  0x80 | (charcode & 0x3f));
  }
  // surrogate pair
  else {
  i++;
  // UTF-16 encodes 0x10000-0x10FFFF by
  // subtracting 0x10000 and splitting the
  // 20 bits of 0x0-0xFFFFF into two halves
  charcode = 0x10000 + (((charcode & 0x3ff)<<10)
  | (str.charCodeAt(i) & 0x3ff));
  utf8.push(0xf0 | (charcode >>18),
  0x80 | ((charcode>>12) & 0x3f),
  0x80 | ((charcode>>6) & 0x3f),
  0x80 | (charcode & 0x3f));
  }
  }
  return utf8;
  }
  return toUTF8Array(s);
  };

}();

(function (factory) {
  if (typeof define === 'function' && define.amd) {
  define([], factory);
  } else if (typeof exports === 'object') {
  module.exports = factory();
  }
}(function () {
  return qrcode;
}));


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
function bindRegistration() {
  resetRegRows();
  $('addRegService').addEventListener('click', () =>
  $('regServices').appendChild(regServiceRow()));
  $('addRegBarber').addEventListener('click', () =>
  $('regBarbers').appendChild(regBarberRow()));
  $('pPhotos').addEventListener('change', onRegPhotosPicked);
  $('pWhatsappSame').addEventListener('change', (ev) => {
  $('pWhatsappWrap').hidden = ev.target.checked;
  if (!ev.target.checked) $('pWhatsapp').value = digits10($('pPhone').value);
  });
  /* Keep the first barber in sync with the owner name until edited. */
  let lastOwner = '';
  $('pOwner').addEventListener('input', (ev) => {
  const first = $('regBarbers').querySelector('[data-bar-name]');
  if (first && (first.value === '' || first.value === lastOwner)) {
  first.value = ev.target.value;
  }
  lastOwner = ev.target.value;
  });
  $('pLocationBtn').addEventListener('click', (ev) => {
  useMyLocation(ev.target, $('pLocationStatus'), (lat, lng) => {
  regLatLng = { lat, lng };
  });
  });
}

let inited = false;
async function init() {
  if (inited) return;
  inited = true;
  navInit();
  $('year').textContent = new Date().getFullYear();
  bindNav();
  bindPartnerChrome();
  if (window.location.hash === '#about') showView('about', { noPush: true });
  bindRegistration();
  watchHeaderShadow();
  watchReveal(document);
  refreshChrome();

  $('tabLogin').addEventListener('click', () => showAuth('login'));
  $('tabRegister').addEventListener('click', () => showAuth('register'));
  $('loginForm').addEventListener('submit', submitLogin);
  $('googleLoginBtn').addEventListener('click', loginWithGoogle);
  showWebviewBanner(false);
  $('partnerForm').addEventListener('submit', submitPartnerForm);
  $('successLogin').addEventListener('click', () => showView('dashboard'));
  $('successRegisterAnother').addEventListener('click', () => showAuth('register'));
  $('adminSearch').addEventListener('input', (ev) => {
  adminSearch = ev.target.value;
  if (adminData) renderAdminShopsTab(); /* list only — search box keeps focus */
  });
  $('adminBookingSearch').addEventListener('input', (ev) => {
  adminBookingSearch = ev.target.value;
  if (adminData) renderAdminBookingsTab();
  });
  document.querySelectorAll('[data-admin-tab]').forEach(btn =>
  btn.addEventListener('click', () => setAdminTab(btn.dataset.adminTab, { push: true })));
  document.querySelectorAll('[data-admin-workspace-btn]').forEach(btn =>
  btn.addEventListener('click', () => {
    const ws = btn.dataset.adminWorkspaceBtn;
    if (adminWorkspaceOf(adminTab) === ws) return; /* keep current tab */
    setAdminTab(ADMIN_WORKSPACES[ws][0], { push: true });
  }));
  $('adminRefreshBtn').addEventListener('click', async (ev) => {
  if (!isAdmin() || adminRefreshing) return;
  adminRefreshing = true;
  const done = busy(ev.target, 'Refreshing…');
  try { await refreshAdmin(); toast('Admin data refreshed'); }
  catch (e) { toast('Could not refresh — please try again.'); }
  finally { adminRefreshing = false; done(); }
  });
  startAdminPoll();
  startPartnerPoll();
  /* Customer status (On the way / late / help) must arrive even
     after tab switch: refresh feed on focus/visibility. */
  const refreshStatusFeed = async () => {
    if (!currentUser || document.hidden) return;
    await loadBookingStatusFeed();
    detectNewCustomerStatuses();
    if ($('view-dashboard') && $('view-dashboard').classList.contains('is-active') &&
        !$('modalRoot').innerHTML) renderDashboard();
  };
  document.addEventListener('visibilitychange', refreshStatusFeed);
  window.addEventListener('focus', refreshStatusFeed);
  $('changeEmail').addEventListener('click', () => showLoginStep('email'));
  $('resendLink').addEventListener('click', async (ev) => {
  if (!loginEmailAddress || ev.target.disabled) return;
  ev.target.disabled = true;
  setTimeout(() => { ev.target.disabled = false; }, 60000);
  $('checkErr').textContent = '';
  const done = busy(ev.target, 'Sending…');
  try {
  await sendLoginLink(loginEmailAddress);
  toast('New login link sent to ' + loginEmailAddress);
  } catch (e) {
  $('checkErr').textContent = friendlyAuthError(e, 'resend');
  } finally { done(); }
  });

  if (!sb) {
  $('loginErr').textContent = 'Login service could not load — please refresh the page.'; toast('Backend not connected — check shared/config.js');
  return;
  }
  /* Auth return (Google OAuth or email magic link): supabase-js
  reads the session from the redirect URL (detectSessionInUrl).
  A cancelled/expired login comes back with an error instead —
  explain it simply. */
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const queryParams = new URLSearchParams(window.location.search);
  const cameFromAuth = hashParams.has('access_token') || hashParams.has('error')
  || queryParams.has('code') || queryParams.has('error');
  const cleanAuthUrl = () => {
  const url = new URL(window.location.href);
  ['code', 'state', 'error', 'error_code', 'error_description']
 .forEach(k => url.searchParams.delete(k));
  url.hash = '';
  history.replaceState({ mudizoDepth: navStack.length }, '', url.pathname + url.search);
  };
  if (hashParams.has('error') || queryParams.has('error')) {
  $('loginErr').textContent =
  'Login was cancelled or the link expired. Please try again.';
  cleanAuthUrl();
  }

  /* Restore session (login persists on this device), including
  the session supabase-js just parsed from the redirect URL. */
  const { data } = await sb.auth.getSession();
  if (data && data.session) {
  currentUser = data.session.user;
  await afterLogin();
  if (cameFromAuth) {
  cleanAuthUrl();
  toast('Welcome! You are logged in.');
  }
  showView(isAdmin()? 'admin' : 'dashboard', { root: true });
  }
  sb.auth.onAuthStateChange(async (event, session) => {
  if (event === 'SIGNED_OUT') {
  const wasLoggedIn = !!currentUser;
  clearSessionState();
  refreshChrome();
  if (wasLoggedIn && !window.__hgLoggingOut) {
  toast('Your session has expired. Please login again to continue.');
  showView('landing', { root: true });
  }
  window.__hgLoggingOut = false;
  } else if (session && (!currentUser || currentUser.id!== session.user.id)) {
  currentUser = session.user;
  await afterLogin();
  if (event === 'SIGNED_IN') {
  cleanAuthUrl();
  showView(isAdmin()? 'admin' : 'dashboard', { root: true });
  }
  }
  });
}

document.addEventListener('DOMContentLoaded', init);


/* ---------- Polish: header shrink, ripple, stat count-up ---------- */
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
    const btn = e.target.closest && e.target.closest('.btn, .chip, .admin-tabs button');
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
  /* Count-up dashboard numbers once they appear (transform-free,
     text only, ~600ms). Handles plain numbers and ₹ amounts. */
  const seen = new WeakSet();
  const animate = (el) => {
    const raw = el.textContent.trim();
    const m = raw.match(/^(₹)?([\d,]+)(.*)$/);
    if (!m) return;
    const target = Number(m[2].replace(/,/g, ''));
    if (!Number.isFinite(target) || target <= 0) return;
    const prefix = m[1] || '', suffix = m[3] || '';
    const t0 = performance.now(), dur = 600;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - k, 3);
      el.textContent = prefix + Math.round(target * eased).toLocaleString('en-IN') + suffix;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  const scan = () => document.querySelectorAll('.admin-stat strong').forEach(el => {
    if (seen.has(el)) return; seen.add(el); animate(el);
  });
  new MutationObserver(() => scan()).observe(document.body, { childList: true, subtree: true });
  scan();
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

/* ---------- Theme: light by default, dark toggle, saved on device ----------
   splash-boot.js applies the saved choice before first paint. */
(function initThemeToggle() {
  const btn = document.getElementById('themeToggle');
  const apply = (theme, save) => {
    document.documentElement.dataset.theme = theme;
    const dark = theme === 'dark';
    if (btn) { btn.textContent = dark ? 'Light' : 'Dark'; btn.setAttribute('aria-pressed', String(dark)); }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#12100c' : '#000000');
    if (save) { try { localStorage.setItem('mudizo-partner-theme', theme); } catch (e) { /* private mode */ } }
  };
  apply(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', false);
  window.__mudizoTogglePartnerTheme = () =>
    apply(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true);
  if (btn) btn.addEventListener('click', window.__mudizoTogglePartnerTheme);
})();

/* Global demo show/hide (app_config; tolerates missing migration) */
let showDemoCfg = null;
async function renderShowDemoToggle() {
  const host = $('adminStats'); if (!host || !sb) return;
  if (showDemoCfg === null) {
    try {
      const { data, error } = await sb.from('app_config')
        .select('value').eq('key', 'show_demo').maybeSingle();
      showDemoCfg = error ? 'missing' : !(data && data.value === false);
    } catch (e) { showDemoCfg = 'missing'; }
  }
  let el = $('showDemoToggle');
  if (!el) {
    el = document.createElement('div');
    el.id = 'showDemoToggle'; el.className = 'panel show-demo-panel';
    host.after(el);
  }
  if (showDemoCfg === 'missing') {
    el.innerHTML = '<strong>Demo studios</strong><p class="fine">Run supabase/gemini-next-round.sql to enable show/hide.</p>';
    return;
  }
  el.innerHTML = `<strong>Demo studios on customer site: ${showDemoCfg ? 'Shown' : 'Hidden'}</strong>
    <p class="fine">${showDemoCfg ? 'Hide them when Shop #1 goes live.' : 'Customers see real studios only.'}</p>
    <button class="btn ${showDemoCfg ? 'btn-danger' : 'btn-gold'}" id="showDemoBtn" type="button">${showDemoCfg ? 'Hide demo studios' : 'Show demo studios'}</button>`;
  $('showDemoBtn').addEventListener('click', async (e) => {
    const next = !showDemoCfg;
    if (!window.confirm(next ? 'Show demo studios to customers again?'
      : 'Hide all demo studios from customers? Real studios stay visible.')) return;
    const done = busy(e.currentTarget, 'Saving…');
    const { error } = await sb.rpc('admin_set_show_demo', { p_show: next });
    done();
    if (error) { toast('Could not save — run the migration first.'); return; }
    showDemoCfg = next; renderShowDemoToggle();
    toast(next ? 'Demo studios shown.' : 'Demo studios hidden from customers.');
  });
}
