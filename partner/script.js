'use strict';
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
   booking cancel (max 3/day), account delete, Zomato-style admin.
   New backend pieces (pincode/maps_url/lat/lng/weekly_off columns,
   cancel/delete/admin RPCs, studio-photos bucket) come from a
   migration that may not be run yet — every new feature degrades
   with a friendly message instead of crashing, and registration /
   dashboard save retry without the new columns so nothing breaks.
========================================================= */

const IMG = (id, w = 900) => `https://images.unsplash.com/photo-${id}?q=80&w=${w}&auto=format&fit=crop`;
const DEFAULT_PHOTO = IMG('1585747860715-2ba37e788b70');
const MIGRATION_MSG = 'This feature needs the latest update — please ask the Mudizo team to run the upgrade, then try again.';
const NEW_STUDIO_COLS = ['pincode', 'maps_url', 'latitude', 'longitude', 'weekly_off'];
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const CANCEL_REASONS = {
  shop_closed: 'Shop closed',
  barber_unavailable: 'Barber unavailable',
  customer_request: 'Customer requested',
  other: 'Other'
};

const sb = (window.HGP_SUPABASE && window.supabase)
  ? window.supabase.createClient(window.HGP_SUPABASE.url, window.HGP_SUPABASE.publishableKey, {
      auth: { detectSessionInUrl: true }   /* pick up the auth session from the redirect URL */
    })
  : null;

let currentUser = null;      // Supabase auth user
let currentProfile = null;   // profiles row (role: customer|partner|admin)
let loginEmailAddress = '';
let myStudios = [];          // studios owned by currentUser
let myServices = {};         // studio_id -> services[]
let myBarbers = {};          // studio_id -> barbers[]
let myBookings = [];         // bookings for own studios
let adminData = null;        // {studios, pending, bookings, services, barbers} when admin
let adminFilter = 'all';     // admin status chip
let adminSearch = '';        // admin shop search text (kept across re-renders)
let adminTab = 'shops';      // shops | bookings | feedback | blocked
let adminFeedbackFilter = 'all'; // all | new | seen | resolved
let adminBookingFilter = 'today'; // today|upcoming|completed|cancelled|no_show|all
let adminBookingSearch = ''; // admin booking search text
let adminRefreshing = false; // auto-refresh guard
let dataLoaded = false;      // true once loadMyData finished (skeleton until then)
let regPhotos = [];          // [{file, url}] picked at registration, uploaded on submit
let regLatLng = null;        // {lat, lng} from "use my current location"
let partnerDayFilter = {};   // studio_id -> today|tomorrow|upcoming|past

/* ---------- Utils ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeImg = (u, fb) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:' ? x.href : fb; } catch (e) { return fb; } };
const safeHttps = (u) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:' ? x.href : ''; } catch (e) { return ''; } };
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isAdmin = () => !!(currentProfile && currentProfile.role === 'admin');
const digits10 = (s) => String(s || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').slice(-10);
const cap = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
/* In-app only contact: free text must not carry a phone number,
   WhatsApp/social link or email (server blocks it too). */
const hasContactInfo = (t) => !!t && (
  /(wa\.me|whatsapp\.com|api\.whatsapp|tel:|t\.me\/|instagram\.com|facebook\.com)/i.test(t)
  || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(t)
  || /(^|[^0-9])(\+?91[\s.\-]?)?[6-9]([\s.\-]?[0-9]){9}([^0-9]|$)/.test(t));
const CONTACT_MSG = 'Please do not add phone numbers or contact links — all communication stays inside the app.';
/* RPC booking rows are flat; map to the nested shape the cards
   already use. Partner rows never contain a mobile number. */
function mapBookingRow(r) {
  return {
    ...r,
    services: r.service_name ? { name: r.service_name } : (r.services || null),
    barbers: r.barber_name ? { name: r.barber_name } : (r.barbers || null),
    studios: r.studio_name ? { name: r.studio_name, area: r.studio_area || '' } : (r.studios || null)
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
  return b.service_names || (b.services ? b.services.name : 'Service');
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
  return svc ? Number(svc.duration_min) || 30 : 30;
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
  if (!sb || !rows || !rows.length) return rows;
  try {
    const { data, error } = await sb.from('booking_services')
      .select('booking_id, service_name, price, duration_min, sort_order')
      .in('booking_id', rows.map(r => r.id))
      .order('sort_order');
    if (error || !data) return rows;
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
function hoursLabel(open, close, weeklyOff) {
  const base = `${fmtTime(open)} – ${fmtTime(close)}`;
  return (weeklyOff ? `${base} · ${cap(weeklyOff)} off` : `${base} · All days`).slice(0, 60);
}
function studioStatus(s) {
  if (s.status === 'approved') return { label: s.is_open ? 'Live' : 'Closed by you', cls: s.is_open ? 'live' : 'cancelled' };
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

/* ---------- Migration-missing friendly handling ---------- */
function isMissingBackend(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '');
  return ['PGRST202', 'PGRST204', '42883', '42703'].includes(code)
    || /does not exist|schema cache|could not find.*(function|column)|function .* not found/i.test(msg);
}
function stripNewCols(obj) {
  const out = { ...obj };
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
  let current = { ...patch };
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

/* ---------- Modal (cancel booking / admin detail / admin edit) ---------- */
function openModal(html, wide) {
  closeModal();
  const root = $('modalRoot');
  root.innerHTML = `<div class="modal-backdrop" id="modalBackdrop">
    <div class="modal-card${wide ? ' wide' : ''}" role="dialog" aria-modal="true">${html}</div></div>`;
  document.body.classList.add('modal-open');
  $('modalBackdrop').addEventListener('click', (ev) => {
    if (ev.target.id === 'modalBackdrop') closeModal();
  });
  root.querySelectorAll('[data-close-modal]').forEach(b =>
    b.addEventListener('click', closeModal));
  const first = root.querySelector('input,select,textarea,button:not([data-close-modal])');
  if (first) first.focus();
}
function closeModal() {
  $('modalRoot').innerHTML = '';
  document.body.classList.remove('modal-open');
}
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeModal(); });

/* ---------- Photos: compress in browser, upload to studio-photos ---------- */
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
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    if (bitmap.close) bitmap.close();
    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.82));
    return blob || file;
  } catch (e) {
    return file;   /* compression is best-effort; upload the original */
  }
}
/* Upload path MUST be <auth.uid()>/<filename> (storage policy). */
async function uploadPhotos(files) {
  const urls = [];
  let failed = 0;
  for (const file of files) {
    try {
      const blob = await compressImage(file);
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
  if (v.maps_url && !safeHttps(v.maps_url)) e.maps_url = 'Paste a valid https:// Google Maps link';
  if (!v.open_time) e.open_time = 'Pick opening time';
  if (!v.close_time) e.close_time = 'Pick closing time';
  if (v.open_time && v.close_time && v.close_time <= v.open_time) {
    e.close_time = 'Closing time must be after opening time';
  }
  if (v.weekly_off && !WEEKDAYS.includes(v.weekly_off)) e.weekly_off = 'Pick a valid day';
  if (v.latitude !== '' && v.latitude != null) {
    const lat = Number(v.latitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) e.latitude = 'Latitude looks wrong';
  }
  if (v.longitude !== '' && v.longitude != null) {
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
    latitude: v.latitude === '' || v.latitude == null ? null : Number(v.latitude),
    longitude: v.longitude === '' || v.longitude == null ? null : Number(v.longitude),
    open_time: v.open_time,
    close_time: v.close_time,
    weekly_off: v.weekly_off || null,
    hours_label: hoursLabel(v.open_time, v.close_time, v.weekly_off)
  };
}
function weeklyOffOptions(selected) {
  return `<option value="">No weekly off (open all days)</option>` +
    WEEKDAYS.map(d => `<option value="${d}"${d === selected ? ' selected' : ''}>${cap(d)}</option>`).join('');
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

function busy(btn, label) {
  if (!btn) return () => {};
  const old = btn.innerHTML;   /* keep icons (e.g. Google "G") intact */
  btn.disabled = true;
  btn.textContent = label;
  return () => { btn.disabled = false; btn.innerHTML = old; };
}

/* ---------- View switching (in place, animated, no scroll jumping) ---------- */
const VIEWS = ['landing', 'dashboard', 'admin'];
function showView(name) {
  if ((name === 'dashboard' || name === 'admin') && !currentUser) {
    toast('Please login first');
    name = 'landing';
  }
  if (name === 'admin' && currentUser && !isAdmin()) {
    toast('Admin access only');
    name = 'dashboard';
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
  const loggedIn = !!currentUser;
  $('partnerNav').hidden = !loggedIn;
  $('hamburger').hidden = !loggedIn;
  document.querySelectorAll('.admin-only').forEach(el => { el.hidden = !isAdmin(); });
  const pending = adminData ? adminData.pending.length : 0;
  $('pendingCount').hidden = pending === 0;
  $('pendingCount').textContent = pending;
}

/* ---------- Auth: Google first, email magic link as fallback ----------
   Google = one tap, no email rate limit. Email fallback: Supabase
   Free plan cannot edit email templates and the default email
   contains only a sign-in LINK (no 6-digit code), so that login
   is: enter email -> click the link in the email -> back here.
   Both return to this page; supabase-js reads the session from
   the redirect URL (detectSessionInUrl). */
function showAuth(which) {
  $('tabLogin').classList.toggle('is-active', which === 'login');
  $('tabRegister').classList.toggle('is-active', which === 'register');
  $('tabLogin').setAttribute('aria-selected', String(which === 'login'));
  $('tabRegister').setAttribute('aria-selected', String(which === 'register'));
  $('loginForm').hidden = which !== 'login';
  $('partnerForm').hidden = which !== 'register';
  $('partnerSuccess').hidden = true;
}
function showLoginStep(step) {
  $('loginStepEmail').hidden = step !== 'email';
  $('loginStepCheck').hidden = step !== 'check';
  const panel = $('loginForm');
  panel.classList.remove('enter-next', 'enter-prev');
  void panel.offsetWidth;   /* restart the slide animation in place */
  panel.classList.add(step === 'check' ? 'enter-next' : 'enter-prev');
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

async function loginWithGoogle() {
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
  status.hidden = false;
  status.textContent = 'Opening Google sign-in…';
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
    leaving = true;   /* redirecting to Google — stay disabled */
  } catch (e) {
    status.hidden = true;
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
  if (!$('loginStepCheck').hidden) return;   /* step 2 has nothing to submit */
  const email = $('loginEmail').value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    $('loginErr').textContent = 'Enter a valid email address';
    return;
  }
  $('loginErr').textContent = '';
  const status = $('loginStatus');
  status.hidden = false;
  status.textContent = 'Sending login link to ' + email + '…';
  const done = busy($('sendLinkBtn'), 'Sending link…');
  try {
    await sendLoginLink(email);
    status.hidden = true;
    loginEmailAddress = email;
    $('loginSentTo').textContent =
      `We sent a login link to ${email}. Click it to sign in.`;
    $('checkErr').textContent = '';
    showLoginStep('check');
  } catch (e) {
    status.hidden = true;
    const message = /login_timeout/.test((e && e.message) || '')
      ? 'No response from the login service — check your internet and try again.'
      : friendlyAuthError(e, 'send');
    $('loginErr').textContent = message;
    toast(message);
  } finally { done(); }
}

async function afterLogin() {
  if (!currentUser) { currentProfile = null; return; }
  const { data } = await sb.from('profiles').select('id, role, name, mobile, mobile_changed_at, booking_blocked_until, no_show_cleared_at').eq('id', currentUser.id).maybeSingle();
  currentProfile = data || { id: currentUser.id, role: 'customer' };
  await loadMyData();
  if (isAdmin()) await loadAdminData();
  refreshChrome();
}

function clearSessionState() {
  currentUser = null;
  currentProfile = null;
  myStudios = []; myServices = {}; myBarbers = {}; myBookings = []; adminData = null; dataLoaded = false;
}

async function logout() {
  if (sb) await sb.auth.signOut();
  clearSessionState();
  showLoginStep('email');
  toast('Logged out');
  showView('landing');
}

/* ---------- Data loading ---------- */
async function loadMyData() {
  myStudios = []; myServices = {}; myBarbers = {}; myBookings = [];
  dataLoaded = false;
  if (!sb || !currentUser) { dataLoaded = true; return; }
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
    sb.from('services').select('id, studio_id, slug, name, description, price, duration_min, is_active').in('studio_id', ids).eq('is_active', true).order('price'),
    sb.from('barbers').select('id, studio_id, slug, name, role, experience_label, rating, image_url, is_active').in('studio_id', ids).eq('is_active', true).order('name'),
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
  dataLoaded = true;
}

async function loadAdminData() {
  adminData = null;
  if (!sb || !isAdmin()) return;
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
  adminData = {
    studios: all,
    pending: all.filter(s => s.status === 'pending'),
    bookings: await attachBookingServices(bookings.data || []),
    services,
    barbers,
    blockedCustomers,
    feedback,
    feedbackMissing
  };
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
      <img src="${esc(p.url)}" alt="Shop photo ${i + 1}">
      ${i === 0 ? '<span class="cover-badge">Cover</span>' : ''}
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
  const files = [...(ev.target.files || [])].filter(f => f.type.startsWith('image/'));
  ev.target.value = '';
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
    whatsapp: digits10(sameWhatsapp ? $('pPhone').value : $('pWhatsapp').value),
    about: $('pAbout').value.trim(),
    maps_url: $('pMaps').value.trim(),
    open_time: $('pOpen').value,
    close_time: $('pClose').value,
    weekly_off: $('pWeeklyOff').value,
    latitude: regLatLng ? String(regLatLng.lat) : '',
    longitude: regLatLng ? String(regLatLng.lng) : ''
  };
  const errors = validateStudio(values, { requirePincode: true });
  const errId = {
    name: 'pStudio', owner_name: 'pOwner', area: 'pArea', city: 'pCity',
    address: 'pAddress', pincode: 'pPincode', phone: 'pPhone', whatsapp: 'pWhatsapp',
    about: 'pAbout', maps_url: 'pMaps', open_time: 'pOpen', close_time: 'pClose',
    weekly_off: 'pWeeklyOff'
  };
  document.querySelectorAll('#partnerForm .err').forEach(e => { e.textContent = ''; });
  Object.entries(errors).forEach(([field, msg]) => {
    const el = document.querySelector(`[data-err="${errId[field] || field}"]`);
    if (el) el.textContent = msg;
  });
  const svc = collectRegServices();
  if (svc.error) document.querySelector('[data-err="regServices"]').textContent = svc.error;
  const bar = collectRegBarbers();
  if (bar.error) document.querySelector('[data-err="regBarbers"]').textContent = bar.error;
  if (Object.keys(errors).length || svc.error || bar.error) {
    toast('Please fix the highlighted fields');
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
        studio_id: studio.id, slug: i === 0 ? 'owner' : null, name: b.name,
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
    document.querySelectorAll('#partnerForm .err').forEach(e => { e.textContent = ''; });
    $('partnerForm').hidden = true;
    $('partnerSuccess').hidden = false;
    $('partnerSuccessText').textContent =
      `Thanks ${values.owner_name}! "${values.name}" (${values.area}) has been submitted. The Mudizo team will review and approve it — then customers can book your studio.` +
      photoNote +
      (degraded ? ' Note: pincode / maps / location / weekly-off will save after the Mudizo team runs the latest update — you can re-add them in your dashboard then.' : '') +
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
  const who = b.cancelled_by ? ` by ${b.cancelled_by}` : '';
  return `Cancelled${who}: ${CANCEL_REASONS[b.cancel_reason] || b.cancel_reason}` +
    (b.cancel_note ? ` — ${b.cancel_note}` : '');
}
function bookingCard(b, opts = {}) {
  const service = bookingServiceNames(b);
  const barber = b.barbers ? b.barbers.name : 'Any barber';
  const reason = b.status === 'cancelled' ? cancelReasonLabel(b) : '';
  const statusLabel = b.status === 'no_show' ? 'No-show' : b.status;
  return `
    <article class="booking-card ${esc(b.status)}">
      <div class="booking-head">
        <strong>${esc(service)} · ${esc(bookingTimeRange(b))}</strong>
        <span class="status ${esc(b.status)}">${esc(statusLabel)}</span>
      </div>
      ${bookingServicesDetailHtml(b)}
      <p class="booking-meta">${fmtDate(b.booking_date)} · with ${esc(barber)} · Total ${inr(b.price)} · ${esc(b.booking_code)}
      <br>👤 ${esc(b.customer_name)}${b.customer_is_new ? ' <span class="new-customer-badge">🆕 New customer</span>' : ''}</p>
      ${b.customer_note ? `<p class="booking-note">📝 Customer note: ${esc(b.customer_note)}</p>` : ''}
      ${b.partner_message ? `<p class="booking-note">💬 Your message: ${esc(b.partner_message)}</p>` : ''}
      ${reason ? `<p class="booking-meta cancel-reason">${esc(reason)}</p>` : ''}
      ${opts.cancellable ? `<div class="booking-actions">
        <button class="btn btn-danger btn-sm" data-cancel-booking="${b.id}">Cancel booking</button>
      </div>` : ''}
      ${opts.outcome ? `<div class="outcome-box">
        <span class="outcome-q">Is the service done?</span>
        <label class="outcome-msg-label">Message to customer (optional, shown in the app)
          <input type="text" maxlength="200" data-outcome-message="${b.id}" placeholder="e.g. Thanks for visiting!"></label>
        <div class="outcome-btns">
          <button class="btn btn-gold outcome-complete" data-outcome="completed" data-booking="${b.id}">✓ Complete</button>
          <button class="btn btn-danger" data-outcome="no_show" data-booking="${b.id}">No-show / fake</button>
        </div>
      </div>` : ''}
    </article>`;
}

async function markOutcome(bookingId, outcome, btn) {
  if (outcome === 'completed' &&
      !window.confirm('Mark this booking as completed? The customer will see it as "Completed".')) return;
  if (outcome === 'no_show' &&
      !window.confirm('Mark this customer as no-show? 2 no-shows will block their account + mobile for 30 days.')) return;
  const done = busy(btn, 'Saving…');
  try {
    const msgEl = document.querySelector(`[data-outcome-message="${bookingId}"]`);
    const message = msgEl ? msgEl.value.trim().slice(0, 200) : '';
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
    const result = Array.isArray(data) ? data[0] : data;
    if (outcome === 'no_show' && result && result.blocked_until) {
      toast('No-show recorded — customer blocked for 30 days ⛔');
    } else if (outcome === 'no_show') {
      toast('No-show recorded (' + ((result && result.no_show_count) || 1) + ' of 2 before block)');
    } else {
      toast('Marked completed ✓');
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

const skeletonPanels = (n = 3) => Array.from({ length: n }, () => `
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
    <h3>⚠ Delete my account</h3>
    <p>This permanently deletes your login, your studio(s), services, barbers and photos. This cannot be undone. Past bookings stay with the platform for records.</p>
    <label>Type DELETE to confirm<input type="text" id="deleteConfirmInput" placeholder="DELETE" autocomplete="off"></label>
    <button class="btn btn-danger-solid" id="deleteAccountBtn" disabled>Delete my account permanently</button>
  </div>`;
}
function bindDangerZone(body) {
  const input = body.querySelector('#deleteConfirmInput');
  const btn = body.querySelector('#deleteAccountBtn');
  if (!input || !btn) return;
  input.addEventListener('input', () => { btn.disabled = input.value.trim() !== 'DELETE'; });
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
    try { await sb.auth.signOut(); } catch (e) { /* user already gone */ }
    clearSessionState();
    closeModal();
    showLoginStep('email');
    showView('landing');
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
    </div>
    <label>Address *<input type="text" maxlength="200" ${f('address')} value="${esc(studio.address)}"></label>
    <label>About your shop (max 500 letters)<textarea maxlength="500" rows="3" ${f('about')}>${esc(studio.about || '')}</textarea></label>
    <label>Google Maps link (optional)<input type="url" maxlength="500" placeholder="https://maps.app.goo.gl/…" ${f('maps_url')} value="${esc(studio.maps_url || '')}"></label>
    <div class="form-grid">
      <label>Latitude<input type="text" inputmode="decimal" placeholder="e.g. 11.016800" ${f('latitude')} value="${esc(studio.latitude ?? '')}"></label>
      <label>Longitude<input type="text" inputmode="decimal" placeholder="e.g. 76.955800" ${f('longitude')} value="${esc(studio.longitude ?? '')}"></label>
    </div>
    <div class="btn-row" style="justify-content:flex-start;margin-top:0;margin-bottom:16px">
      <button class="btn btn-ghost btn-sm" type="button" data-use-location="${studio.id}">📍 Use my current location</button>
      <span class="fine" style="margin-top:0" data-location-status="${studio.id}" role="status" aria-live="polite"></span>
    </div>
    <small class="err" data-edit-err="${studio.id}" role="alert"></small>
    <button class="btn btn-gold btn-block" data-save-studio="${studio.id}">Save details</button>

    <h4 class="form-section">Shop photos</h4>
    <p class="fine" style="margin-top:0">First photo is your cover photo. Maximum 10 photos.</p>
    <div class="photo-preview" data-photo-manager="${studio.id}"></div>
    <label style="margin-top:14px">Add more photos<input type="file" accept="image/*" multiple data-photo-add="${studio.id}"></label>
  </div>`;
}
function studioGallery(studio) {
  const gallery = Array.isArray(studio.gallery_urls) ? studio.gallery_urls.filter(Boolean) : [];
  if (gallery.length) return gallery;
  return studio.image_url && studio.image_url !== DEFAULT_PHOTO ? [studio.image_url] : [];
}
function renderPhotoManager(studio) {
  const wrap = document.querySelector(`[data-photo-manager="${studio.id}"]`);
  if (!wrap) return;
  const gallery = studioGallery(studio);
  wrap.innerHTML = gallery.length ? gallery.map((url, i) => `
    <div class="photo-thumb">
      <img src="${esc(safeImg(url, DEFAULT_PHOTO))}" alt="Shop photo ${i + 1}">
      ${i === 0 ? '<span class="cover-badge">Cover</span>'
        : `<button class="photo-cover-btn" type="button" data-photo-cover="${i}" data-studio="${studio.id}">Make cover</button>`}
      <button class="photo-remove" type="button" data-photo-remove="${i}" data-studio="${studio.id}" aria-label="Remove photo ${i + 1}">✕</button>
    </div>`).join('')
    : '<p style="color:var(--muted)">No photos yet — add your shop photos below.</p>';
  wrap.querySelectorAll('[data-photo-remove]').forEach(btn =>
    btn.addEventListener('click', () => changeGallery(studio.id, (g) => g.filter((_, i) => i !== Number(btn.dataset.photoRemove)), btn)));
  wrap.querySelectorAll('[data-photo-cover]').forEach(btn =>
    btn.addEventListener('click', () => changeGallery(studio.id, (g) => {
      const idx = Number(btn.dataset.photoCover);
      return [g[idx], ...g.filter((_, i) => i !== idx)];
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
  const files = [...(input.files || [])].filter(f => f.type.startsWith('image/'));
  input.value = '';
  if (!studio || !files.length) return;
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
    await saveGallery(studio, [...gallery, ...up.urls]);
    toast(up.failed ? `Photos added, ${up.failed} could not upload` : 'Photos added');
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
  if (Object.keys(errors).length) {
    errEl.textContent = Object.values(errors)[0];
    toast('Please fix: ' + Object.values(errors)[0]);
    return;
  }
  errEl.textContent = '';
  const done = busy(btn, 'Saving…');
  try {
    const patch = { ...studioPatch(values), offer_text: values.offer_text || null };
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
    b.studio_id === studioId && b.cancelled_by === 'partner'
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
    <div class="warn-box">⚠ You can cancel <strong>max 3 bookings per day</strong> per studio.
      Today you have used <strong>${used} of 3</strong> (approx., based on bookings loaded here).
      Customer will see this booking as cancelled.</div>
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
function partnerBookingsHtml(studio) {
  const { today, tomorrow, awaiting, lists } = partnerDayLists(studio.id);
  const active = ['today', 'tomorrow', 'upcoming', 'past']
    .includes(partnerDayFilter[studio.id])
    ? partnerDayFilter[studio.id] : 'today';
  const tabs = [
    ['today', 'Today'], ['tomorrow', 'Tomorrow'],
    ['upcoming', 'Upcoming'], ['past', 'Past / Completed']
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
  const list = lists[active];
  return `
    ${awaiting.length ? `<h3 class="admin-head">⏰ To be completed (${awaiting.length})</h3>
      <p style="color:var(--muted);font-size:.9rem;margin-bottom:12px">Bookings whose time has come — press <strong>✓ Complete</strong> after the service. If the customer did not come, mark No-show. 2 no-shows block the customer for 30 days.</p>
      ${awaiting.map(b => bookingCard(b, { outcome: true })).join('')}` : ''}
    <h3 class="admin-head">🎟 Bookings</h3>
    <div class="filter-chips partner-day-tabs" role="tablist" aria-label="Bookings by day">
      ${tabs.map(([key, label]) => `<button type="button" role="tab"
        aria-selected="${String(active === key)}"
        class="filter-chip${active === key ? ' is-active' : ''}"
        data-day-filter="${key}" data-studio="${studio.id}">${label}<span class="chip-count">${lists[key].length}</span></button>`).join('')}
    </div>
    <h4 class="partner-day-head">${esc(heads[active])} <span>· ${list.length} booking${list.length === 1 ? '' : 's'}</span></h4>
    ${list.length
      ? list.map(b => bookingCard(b, {
          cancellable: b.status === 'confirmed' && b.booking_date >= today
        })).join('')
      : `<div class="empty"><div class="empty-ico">✂</div><h3>${empty[0]}</h3><p>${empty[1]}</p></div>`}`;
}

function renderDashboard() {
  const body = $('dashboardBody');
  if (currentUser && !dataLoaded) { body.innerHTML = skeletonPanels(); return; }
  $('dashboardSub').textContent = currentUser
    ? `Logged in as ${currentUser.email}` : 'Your bookings and services.';

  if (!myStudios.length) {
    body.innerHTML = `
      <div class="empty"><div class="empty-ico">✂</div>
      <h3>No studio yet</h3>
      <p>Register your studio and the Mudizo team will approve it before customers can book.</p>
      <button class="btn btn-gold" id="dashRegister">Register your studio</button></div>`
      + dangerZoneHtml();
    $('dashRegister').addEventListener('click', () => { showView('landing'); showAuth('register'); });
    bindDangerZone(body);
    watchReveal(body);
    return;
  }

  const today = localToday();
  body.innerHTML = myStudios.map(studio => {
    const services = myServices[studio.id] || [];
    const mine = myBookings.filter(b => b.studio_id === studio.id && b.status === 'confirmed');
    const dayLists = partnerDayLists(studio.id).lists;
    const earnings = mine.reduce((sum, b) => sum + b.price, 0);
    const live = studio.status === 'approved';
    const st = studioStatus(studio);
    return `
    <div class="panel studio-status-card">
      <img src="${esc(safeImg(studio.image_url, DEFAULT_PHOTO))}" alt="${esc(studio.name)}">
      <div>
        <h3>${esc(studio.name)} <span class="status ${st.cls}">${st.label}</span></h3>
        <p>📍 ${esc(studio.area)}${studio.city ? ', ' + esc(studio.city) : ''}${studio.pincode ? ' – ' + esc(studio.pincode) : ''} · ${esc(studio.hours_label || (fmtTime(studio.open_time) + ' – ' + fmtTime(studio.close_time)))}</p>
        <p><span class="rating">${Number(studio.rating || 0).toFixed(1)} ★</span> ${(studio.review_count || 0).toLocaleString('en-IN')} reviews · From ${inr(studio.starting_price)}</p>
        <p class="${live && studio.is_open ? 'open-now' : 'closed-now'}">${live
          ? (studio.is_open ? 'Open — customers can book' : 'Closed by you — customers see "Closed"')
          : studio.status === 'pending'
            ? 'Waiting for Mudizo approval — not visible to customers yet'
            : studio.status === 'suspended'
              ? 'Suspended by admin — customers cannot book. Contact the Mudizo team for details.'
              : 'Not approved — contact the Mudizo team for details'}</p>
      </div>
      <div class="toggle-row">
        <span class="toggle-label" id="openToggleLabel-${studio.id}">${studio.is_open ? 'Studio open' : 'Studio closed'}</span>
        <button class="switch" data-toggle-open="${studio.id}" role="switch" aria-checked="${String(!!studio.is_open)}" aria-labelledby="openToggleLabel-${studio.id}"${studio.status === 'suspended' ? ' disabled' : ''}></button>
      </div>
    </div>

    <div class="admin-stats">
      <div class="admin-stat"><strong>${dayLists.today.length}</strong><span>Today's bookings</span></div>
      <div class="admin-stat"><strong>${dayLists.tomorrow.length}</strong><span>Tomorrow's bookings</span></div>
      <div class="admin-stat"><strong>${mine.length}</strong><span>Total upcoming bookings</span></div>
      <div class="admin-stat"><strong>${inr(earnings)}</strong><span>Earnings estimate (upcoming)</span></div>
      <div class="admin-stat"><strong>${services.length}</strong><span>Services listed</span></div>
    </div>

    <details class="panel edit-panel">
      <summary>✏️ Edit studio details &amp; photos</summary>
      ${editFormHtml(studio)}
    </details>

    <div class="dash-grid">
      <div>
        ${partnerBookingsHtml(studio)}
      </div>
      <div class="panel">
        <h3>Services &amp; prices</h3>
        <p style="color:var(--muted);font-size:.9rem;margin-bottom:8px">${services.length
          ? 'Edit a price and save — customers see the new price on the customer site.'
          : 'Add at least one service so customers can book online.'}</p>
        ${services.map(s => `
          <div class="price-edit-row">
            <div><strong>${esc(s.name)}</strong><p>${s.duration_min} mins</p></div>
            <span class="price-input">₹<input type="number" min="50" max="10000" value="${s.price}" data-price-for="${s.id}" aria-label="Price for ${esc(s.name)}"></span>
            <button class="btn btn-ghost btn-sm" data-remove-service="${s.id}" data-studio="${studio.id}" aria-label="Remove ${esc(s.name)}">Remove</button>
          </div>`).join('')}
        ${services.length ? `<button class="btn btn-gold btn-block" data-save-prices="${studio.id}" style="margin-top:16px">Save prices</button>` : ''}
        <h3 style="margin-top:22px">Add a service</h3>
        <div class="add-row">
          <input type="text" maxlength="60" placeholder="Service name (e.g. Beard Trim)" data-new-service-name="${studio.id}" aria-label="New service name">
          <input type="number" min="50" max="10000" placeholder="₹ Price" data-new-service-price="${studio.id}" aria-label="New service price">
          <input type="number" min="10" max="240" step="5" value="30" data-new-service-duration="${studio.id}" aria-label="Duration in minutes">
          <button class="btn btn-gold" data-add-service="${studio.id}">Add service</button>
        </div>
        <h3 style="margin-top:22px">Barbers</h3>
        ${(myBarbers[studio.id] || []).length ? (myBarbers[studio.id] || []).map(b => `
          <div class="price-edit-row">
            <div><strong>${esc(b.name)}</strong><p>${esc(b.role || 'Barber')}</p></div>
            <button class="btn btn-ghost btn-sm" data-remove-barber="${b.id}" data-studio="${studio.id}" aria-label="Remove ${esc(b.name)}">Remove</button>
          </div>`).join('') : '<p style="color:var(--muted)">No barbers yet — add yourself so customers can pick a barber.</p>'}
        <div class="add-row" style="margin-top:12px">
          <input type="text" maxlength="60" placeholder="Barber name" data-new-barber-name="${studio.id}" aria-label="New barber name">
          <input type="text" maxlength="40" placeholder="Role (e.g. Senior Barber)" data-new-barber-role="${studio.id}" aria-label="New barber role">
          <button class="btn btn-gold" data-add-barber="${studio.id}">Add barber</button>
        </div>
      </div>
    </div>`;
  }).join('') + `
    <div class="btn-row" style="margin-top:8px;margin-bottom:24px">
      <button class="btn btn-ghost" id="dashRegisterAnother">+ Register another studio</button>
    </div>` + dangerZoneHtml();

  body.querySelectorAll('[data-toggle-open]').forEach(btn =>
    btn.addEventListener('click', () => toggleOpen(btn.dataset.toggleOpen, btn)));
  body.querySelectorAll('[data-save-prices]').forEach(btn =>
    btn.addEventListener('click', () => savePrices(btn.dataset.savePrices, btn)));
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
      partnerDayFilter[btn.dataset.studio] = btn.dataset.dayFilter;
      renderDashboard();
    }));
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
}

async function toggleOpen(studioId, btn) {
  const studio = myStudios.find(s => s.id === studioId);
  if (!studio) return;
  btn.disabled = true;
  const { error } = await sb.from('studios')
    .update({ is_open: !studio.is_open }).eq('id', studioId);
  btn.disabled = false;
  if (error) { toast('Could not update — please try again.'); return; }
  studio.is_open = !studio.is_open;
  toast(studio.is_open
    ? 'Studio open — customers can book again'
    : 'Studio marked closed — customer site now shows "Closed"');
  renderDashboard();   /* in place — no scroll change */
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
  renderDashboard();   /* in place — no scroll change */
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

/* ---------- Admin only — app-style overview + tabs ----------
   Reference style: Zomato Partner (stat cards, status chips,
   prominent pending approvals) + BookMyShow (ticket-style
   booking cards, date grouping). Shops, bookings and blocked
   customers live in separate tabs — never one mixed list. */
const ADMIN_FILTERS = [
  ['all', 'All'], ['pending', 'Pending'], ['approved', 'Approved'],
  ['suspended', 'Suspended'], ['rejected', 'Rejected']
];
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
  if (s.status === 'pending') return { label: '⏳ Pending', cls: 'pending' };
  if (s.status === 'approved') return { label: s.is_open ? '✓ Approved · Open' : '✓ Approved · Closed', cls: 'approved' };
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
function adminActionButtons(s, small = true) {
  const cls = small ? 'btn-sm' : '';
  const btns = [`<button class="btn btn-ghost ${cls}" data-admin-view="${s.id}">View</button>`];
  if (s.status === 'pending') {
    btns.push(`<button class="btn btn-gold ${cls}" data-admin-status="approved" data-studio="${s.id}">✓ Approve</button>`);
    btns.push(`<button class="btn btn-danger ${cls}" data-admin-status="rejected" data-studio="${s.id}">Reject</button>`);
  } else if (s.status === 'approved') {
    btns.push(`<button class="btn btn-danger ${cls}" data-admin-status="suspended" data-studio="${s.id}">Suspend</button>`);
  } else if (s.status === 'suspended') {
    btns.push(`<button class="btn btn-gold ${cls}" data-admin-status="approved" data-studio="${s.id}">Reactivate</button>`);
  } else if (s.status === 'rejected') {
    btns.push(`<button class="btn btn-gold ${cls}" data-admin-status="approved" data-studio="${s.id}">Approve</button>`);
  }
  if (small) btns.push(`<button class="btn btn-ghost ${cls}" data-admin-edit-btn="${s.id}">✏️ Edit</button>`);
  return btns.join('');
}
function bindAdminButtons(root) {
  if (!root) return;
  root.querySelectorAll('[data-admin-view]').forEach(btn =>
    btn.addEventListener('click', () => openAdminStudio(btn.dataset.adminView)));
  root.querySelectorAll('[data-admin-status]').forEach(btn =>
    btn.addEventListener('click', () => setStatus(btn.dataset.studio, btn.dataset.adminStatus, btn)));
  root.querySelectorAll('[data-admin-edit-btn]').forEach(btn =>
    btn.addEventListener('click', () => openAdminEdit(btn.dataset.adminEditBtn)));
}
/* ----- Tabs ----- */
function setAdminTab(tab) {
  adminTab = ['shops', 'bookings', 'feedback', 'blocked'].includes(tab) ? tab : 'shops';
  document.querySelectorAll('[data-admin-tab]').forEach(btn => {
    const active = btn.dataset.adminTab === adminTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('adminPanelShops').hidden = adminTab !== 'shops';
  $('adminPanelBookings').hidden = adminTab !== 'bookings';
  $('adminPanelFeedback').hidden = adminTab !== 'feedback';
  $('adminPanelBlocked').hidden = adminTab !== 'blocked';
}
function adminGo(tab, opts = {}) {
  if (opts.shopFilter) adminFilter = opts.shopFilter;
  if (opts.bookingFilter) adminBookingFilter = opts.bookingFilter;
  setAdminTab(tab);
  if (adminData) { renderAdminStats(); renderAdminShopsTab(); renderAdminBookingsTab(); renderAdminFeedbackTab(); }
  const tabs = document.querySelector('.admin-tabs');
  if (tabs) tabs.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
}
/* ----- Overview stat cards (Zomato Partner style) ----- */
function adminOverview() {
  const today = adminToday();
  const { studios, pending, bookings } = adminData;
  const todays = bookings.filter(b => b.booking_date === today && b.status !== 'cancelled');
  const upcoming = bookings.filter(b => b.status === 'confirmed' && b.booking_date >= today);
  const completedToday = bookings.filter(b => b.booking_date === today && b.status === 'completed');
  const revenueToday = bookings
    .filter(b => b.booking_date === today && (b.status === 'completed' || b.status === 'confirmed'))
    .reduce((sum, b) => sum + (Number(b.price) || 0), 0);
  return {
    totalShops: studios.length,
    liveShops: studios.filter(s => s.status === 'approved').length,
    pending: pending.length,
    todays: todays.length,
    upcoming: upcoming.length,
    completedToday: completedToday.length,
    revenueToday,
    blocked: (adminData.blockedCustomers || []).length,
    newFeedback: (adminData.feedback || []).filter(f => f.status === 'new').length
  };
}
function renderAdminStats() {
  const o = adminOverview();
  const card = (value, label, sub, go, extra = '') => `
    <button type="button" class="admin-stat admin-stat-btn ${extra}" data-admin-go="${go}">
      <strong>${value}</strong><span>${label}</span>${sub ? `<small>${sub}</small>` : ''}
    </button>`;
  $('adminStats').innerHTML =
    card(o.totalShops, '🏪 Total shops', `${o.liveShops} live`, 'shops:all') +
    card(o.pending, '⏳ Pending approval', o.pending ? 'Tap to review' : 'All caught up', 'shops:pending', o.pending ? 'is-alert' : '') +
    card(o.todays, "🎟 Today's bookings", 'Tap to see today', 'bookings:today') +
    card(o.upcoming, '📅 Current / upcoming', 'Confirmed, today onwards', 'bookings:upcoming') +
    card(o.completedToday, '✓ Completed today', '', 'bookings:completed') +
    card(o.newFeedback, '💬 New feedback', o.newFeedback ? 'Tap to read & reply' : 'All caught up', 'feedback:all', o.newFeedback ? 'is-alert' : '') +
    card(inr(o.revenueToday), "💵 Today's value", 'Pay at shop · confirmed + completed', 'bookings:today');
  $('adminStats').querySelectorAll('[data-admin-go]').forEach(btn =>
    btn.addEventListener('click', () => {
      const [tab, filter] = btn.dataset.adminGo.split(':');
      if (tab === 'shops') adminGo('shops', { shopFilter: filter });
      else if (tab === 'feedback') adminGo('feedback');
      else adminGo('bookings', { bookingFilter: filter });
    }));
  const setBadge = (id, n) => { const el = $(id); el.hidden = !n; el.textContent = n; };
  setBadge('adminShopsBadge', o.pending);
  setBadge('adminBookingsBadge', o.todays);
  setBadge('adminBlockedBadge', o.blocked);
  setBadge('adminFeedbackBadge', o.newFeedback);
}
/* ----- Shops tab ----- */
function adminShopCard(s) {
  const st = adminShopStatus(s);
  const today = adminToday();
  const svcCount = (adminData.services[s.id] || []).filter(x => x.is_active).length;
  const allBk = adminStudioBookings(s.id);
  const todayBk = allBk.filter(b => b.booking_date === today && b.status !== 'cancelled').length;
  const phoneDigits = digits10(s.phone);
  const waDigits = digits10(s.whatsapp || s.phone);
  return `<article class="admin-shop-card status-${esc(s.status)}">
    <img class="admin-shop-photo" src="${esc(safeImg(s.image_url, DEFAULT_PHOTO))}" alt="${esc(s.name)}">
    <div class="admin-shop-main">
      <div class="booking-head" style="margin-bottom:2px">
        <strong class="admin-shop-name">${esc(s.name)}</strong>
        <span class="status ${st.cls}">${st.label}</span>
      </div>
      <p class="booking-meta">📍 ${esc(s.area)}${s.city ? ', ' + esc(s.city) : ''} ·
        <span class="rating">${Number(s.rating || 0).toFixed(1)} ★</span> (${(s.review_count || 0).toLocaleString('en-IN')}) ·
        From ${inr(s.starting_price)} · ${svcCount} services</p>
      <p class="booking-meta">👤 ${esc(s.owner_name || '—')} · 📞 ${esc(s.phone || '—')}
        ${phoneDigits ? `<a class="admin-contact-btn" href="tel:+91${phoneDigits}">Call</a>` : ''}
        ${waDigits ? `<a class="admin-contact-btn" href="https://wa.me/91${waDigits}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</p>
      <p class="admin-shop-counts">
        <span class="count-pill${todayBk ? ' has' : ''}">🎟 Today: ${todayBk} booking${todayBk === 1 ? '' : 's'}</span>
        <span class="count-pill">Total: ${allBk.length}${adminData.bookings.length >= 500 ? ' (latest 500)' : ''}</span>
      </p>
      <div class="booking-actions">${adminActionButtons(s)}</div>
    </div>
  </article>`;
}
function adminShopMatches(s, q) {
  if (!q) return true;
  return [s.name, s.area, s.city, s.owner_name, s.phone, s.whatsapp]
    .some(v => String(v || '').toLowerCase().includes(q));
}
function renderAdminShopsTab() {
  if (!adminData) return;
  const q = adminSearch.trim().toLowerCase();
  /* Pending section: prominent at the top on the All view.
     On a specific filter the list itself shows those shops,
     so the section hides to avoid duplicate cards. */
  const showPending = adminFilter === 'all';
  $('pendingSection').hidden = !showPending;
  if (showPending) {
    const pending = adminData.pending.filter(s => adminShopMatches(s, q));
    $('pendingList').innerHTML = pending.length
      ? pending.map(adminShopCard).join('')
      : `<div class="empty"><div class="empty-ico">✓</div><h3>All caught up</h3><p>No pending studio applications right now.</p></div>`;
    bindAdminButtons($('pendingList'));
  }
  const search = $('adminSearch');
  if (search.value !== adminSearch) search.value = adminSearch;
  renderAdminChips();
  const list = adminData.studios.filter(s => {
    if (adminFilter === 'all' && s.status === 'pending') return false; /* shown above */
    if (adminFilter !== 'all' && s.status !== adminFilter) return false;
    return adminShopMatches(s, q);
  });
  $('allStudiosHead').textContent = adminFilter === 'all' ? 'All shops' :
    (ADMIN_FILTERS.find(([k]) => k === adminFilter) || ['', 'Shops'])[1] + ' shops';
  $('allStudios').innerHTML = list.length
    ? list.map(adminShopCard).join('')
    : `<div class="empty"><div class="empty-ico">🔍</div><h3>No shops found</h3><p>${q ? 'Try a different search.' : 'No shops in this group yet.'}</p></div>`;
  bindAdminButtons($('allStudios'));
}
function renderAdminChips() {
  const wrap = $('adminChips');
  if (!adminData) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = ADMIN_FILTERS.map(([key, label]) => {
    const count = key === 'all'
      ? adminData.studios.length
      : adminData.studios.filter(s => s.status === key).length;
    return `<button class="filter-chip${adminFilter === key ? ' is-active' : ''}" data-admin-filter="${key}">${label}<span class="chip-count">${count}</span></button>`;
  }).join('');
  wrap.querySelectorAll('[data-admin-filter]').forEach(btn =>
    btn.addEventListener('click', () => {
      adminFilter = btn.dataset.adminFilter;
      renderAdminShopsTab();
    }));
}
/* ----- Bookings tab (BookMyShow ticket style) ----- */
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
    b.studios ? b.studios.name : '', b.studios ? b.studios.area : '',
    bookingServiceNames(b)]
    .some(v => String(v || '').toLowerCase().includes(q));
}
function adminBookingCard(b) {
  const st = adminBookingStatus(b);
  const today = adminToday();
  const d = new Date(b.booking_date + 'T00:00:00');
  const dayLabel = b.booking_date === today ? 'Today'
    : b.booking_date === adminDatePlus(1) ? 'Tomorrow'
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
        <strong class="admin-ticket-shop">${esc(b.studios ? b.studios.name : 'Studio')}${b.studios && b.studios.area ? ' · ' + esc(b.studios.area) : ''}</strong>
        <span class="status ${st.cls}">${st.label}</span>
      </div>
      <p class="booking-meta">✂ ${esc(bookingServiceNames(b))} · ${esc(bookingTimeRange(b))}</p>
      ${bookingServicesDetailHtml(b)}
      <p class="booking-meta">👤 ${esc(b.customer_name)} · 📞 ${esc(b.customer_mobile)}${b.customer_is_new ? ' <span class="new-customer-badge">🆕 New customer</span>' : ''}
        ${phoneDigits ? `<a class="admin-contact-btn" href="tel:+91${phoneDigits}">Call</a> <a class="admin-contact-btn" href="https://wa.me/91${phoneDigits}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</p>
      <p class="booking-meta">💈 Barber: ${esc(b.barbers ? b.barbers.name : 'Any barber')} · 🎟 ${esc(b.booking_code)} · <strong class="admin-ticket-amount">${inr(b.price)}</strong> <span>(pay at shop)</span></p>
      ${b.customer_note ? `<p class="booking-note">📝 Customer note: ${esc(b.customer_note)}</p>` : ''}
      ${b.partner_message ? `<p class="booking-note">💬 Studio message: ${esc(b.partner_message)}</p>` : ''}
      ${b.status === 'cancelled' && cancelReasonLabel(b) ? `<p class="booking-meta cancel-reason">${esc(cancelReasonLabel(b))}</p>` : ''}
      ${cancellable ? `<div class="booking-actions"><button class="btn btn-danger btn-sm" data-admin-cancel="${b.id}">Cancel booking</button></div>` : ''}
    </div>
  </article>`;
}
function renderAdminBookingChips() {
  const wrap = $('adminBookingChips');
  if (!adminData) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = ADMIN_BOOKING_FILTERS.map(([key, label]) => {
    const count = adminData.bookings.filter(b => adminBookingInFilter(b, key)).length;
    return `<button class="filter-chip${adminBookingFilter === key ? ' is-active' : ''}" data-admin-booking-filter="${key}">${label}<span class="chip-count">${count}</span></button>`;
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
  if (search.value !== adminBookingSearch) search.value = adminBookingSearch;
  renderAdminBookingChips();
  const q = adminBookingSearch.trim().toLowerCase();
  const asc = adminBookingFilter === 'today' || adminBookingFilter === 'upcoming';
  const list = adminData.bookings
    .filter(b => adminBookingInFilter(b, adminBookingFilter) && adminBookingMatches(b, q))
    .sort((a, b) => {
      const ka = `${a.booking_date} ${a.slot_time}`;
      const kb = `${b.booking_date} ${b.slot_time}`;
      return asc ? ka.localeCompare(kb) : kb.localeCompare(ka);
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
      `<div class="empty"><div class="empty-ico">🎟</div><h3>${q ? 'No bookings found' : emptyText[0]}</h3><p>${q ? 'Try a different search.' : emptyText[1]}</p></div>`;
  } else if (asc) {
    /* Group by day: Today / Tomorrow / date (BookMyShow style). */
    const groups = [];
    list.forEach(b => {
      const last = groups[groups.length - 1];
      if (last && last.date === b.booking_date) last.items.push(b);
      else groups.push({ date: b.booking_date, items: [b] });
    });
    $('adminBookings').innerHTML = groups.map(g => {
      const label = g.date === adminToday() ? 'Today'
        : g.date === adminDatePlus(1) ? 'Tomorrow'
        : fmtDate(g.date);
      return `<h3 class="admin-day-head">${esc(label)} <span>· ${g.items.length} booking${g.items.length === 1 ? '' : 's'}</span></h3>` +
        g.items.map(adminBookingCard).join('');
    }).join('');
  } else {
    $('adminBookings').innerHTML = list.map(adminBookingCard).join('');
  }
  $('adminBookingsNote').textContent = adminData.bookings.length >= 500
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
      <p>${esc(b.studios ? b.studios.name : 'Studio')} · ${esc(bookingServiceNames(b))} · ${fmtDate(b.booking_date)} ${esc(bookingTimeRange(b))} · ${esc(b.customer_name)}</p></div>
      <button class="sheet-close" data-close-modal aria-label="Close">✕</button>
    </div>
    <div class="warn-box">⚠ The customer will see this booking as cancelled and the slot will open again.</div>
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
  ['all', 'All'], ['new', '🆕 New'], ['seen', '👀 Seen'], ['resolved', '✓ Resolved']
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
    const count = key === 'all' ? all.length
      : all.filter(f => f.status === key).length;
    return `<button class="filter-chip${adminFeedbackFilter === key ? ' is-active' : ''}" data-admin-feedback-filter="${key}">${label}<span class="chip-count">${count}</span></button>`;
  }).join('');
  wrap.querySelectorAll('[data-admin-feedback-filter]').forEach(btn =>
    btn.addEventListener('click', () => {
      adminFeedbackFilter = btn.dataset.adminFeedbackFilter;
      renderAdminFeedbackTab();
    }));
}
function adminFeedbackCard(f) {
  const phoneDigits = digits10(f.customer_mobile);
  const statusLabel = f.status === 'resolved' ? '✓ Resolved'
    : f.status === 'seen' ? '👀 Seen' : '🆕 New';
  const statusCls = f.status === 'resolved' ? 'completed' : 'confirmed';
  const when = f.created_at
    ? new Date(f.created_at).toLocaleString('en-IN',
        { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : '';
  return `<article class="booking-card feedback-admin-card" data-feedback-card="${esc(f.id)}">
    <div class="booking-head">
      <strong>${esc(FEEDBACK_CATEGORY_LABELS[f.category] || 'Other')}${f.app_rating ? ' · ' + esc(String(f.app_rating)) + '★ app' : ''}</strong>
      <span class="status ${statusCls}">${statusLabel}</span>
    </div>
    <p class="feedback-message">${esc(f.message)}</p>
    <p class="booking-meta">👤 ${esc(f.customer_name || 'Guest')}${f.customer_mobile ? ' · 📞 ' + esc(f.customer_mobile) : ' · no mobile given'}${f.customer_id ? '' : ' · guest'}
      ${phoneDigits ? `<a class="admin-contact-btn" href="tel:+91${phoneDigits}">Call</a> <a class="admin-contact-btn" href="https://wa.me/91${phoneDigits}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</p>
    <p class="booking-meta">${f.booking_code ? '🎟 Booking ID ' + esc(f.booking_code) + ' · ' : ''}${esc(when)}</p>
    ${f.admin_reply ? `<p class="booking-note">💬 Your reply: ${esc(f.admin_reply)}</p>` : ''}
    <label class="feedback-reply-label">Reply to customer ${f.customer_id ? '(shows in their My Bookings)' : '(guest — reply is saved, call/WhatsApp to reach them)'}
      <textarea data-feedback-reply maxlength="1000" rows="2" placeholder="Write a helpful reply…">${esc(f.admin_reply || '')}</textarea>
    </label>
    <small class="err" data-feedback-err></small>
    <div class="booking-actions">
      ${f.status === 'new' ? `<button class="btn btn-ghost btn-sm" data-feedback-status="seen" data-feedback-id="${esc(f.id)}">👀 Mark seen</button>` : ''}
      <button class="btn btn-gold btn-sm" data-feedback-status="resolved" data-feedback-id="${esc(f.id)}">✓ Reply &amp; resolve</button>
      ${f.status !== 'resolved' ? `<button class="btn btn-ghost btn-sm" data-feedback-status="resolved" data-feedback-noreply="1" data-feedback-id="${esc(f.id)}">Resolve without reply</button>` : ''}
    </div>
  </article>`;
}
function renderAdminFeedbackTab() {
  if (!adminData) return;
  renderAdminFeedbackChips();
  const all = adminData.feedback || [];
  if (adminData.feedbackMissing) {
    $('adminFeedback').innerHTML = `<div class="empty"><div class="empty-ico">💬</div>
      <h3>Feedback is not live yet</h3>
      <p>Run the feedback upgrade (supabase/feedback.sql), then customer feedback will appear here.</p></div>`;
    return;
  }
  const list = adminFeedbackFilter === 'all' ? all
    : all.filter(f => f.status === adminFeedbackFilter);
  $('adminFeedback').innerHTML = list.length
    ? list.map(adminFeedbackCard).join('')
    : `<div class="empty"><div class="empty-ico">💬</div>
        <h3>${adminFeedbackFilter === 'new' ? 'No new feedback' : 'No feedback here yet'}</h3>
        <p>When a customer taps "Tell us anything", their message will appear here.</p></div>`;
  $('adminFeedback').querySelectorAll('[data-feedback-status]').forEach(btn =>
    btn.addEventListener('click', () => setFeedbackStatus(btn)));
}
async function setFeedbackStatus(btn) {
  const card = btn.closest('[data-feedback-card]');
  const replyEl = card ? card.querySelector('[data-feedback-reply]') : null;
  const err = card ? card.querySelector('[data-feedback-err]') : null;
  const status = btn.dataset.feedbackStatus;
  const reply = btn.dataset.feedbackNoreply ? null
    : (replyEl ? replyEl.value.trim().slice(0, 1000) : '');
  if (status === 'resolved' && !btn.dataset.feedbackNoreply && !reply) {
    if (err) err.textContent = 'Write a reply first, or use "Resolve without reply".';
    if (replyEl) replyEl.focus();
    return;
  }
  if (reply && hasContactInfo(reply)) {
    if (err) err.textContent = CONTACT_MSG;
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
    toast(status === 'resolved' ? 'Feedback resolved ✓' : 'Marked as seen 👀');
    await refreshAdmin();
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (err) err.textContent = msg.includes('contact_info_not_allowed') ? CONTACT_MSG
      : isMissingBackend(e) ? MIGRATION_MSG
      : 'Could not save — please try again.';
  } finally { done(); }
}
/* ----- Blocked tab ----- */
function renderAdminBlockedTab() {
  if (!adminData) return;
  const blockedList = adminData.blockedCustomers || [];
  $('blockedCustomers').innerHTML = blockedList.length ? blockedList.map(c => `
    <article class="booking-card cancelled">
      <div class="booking-head"><strong>${esc(c.name || 'Customer')} · 📞 ${esc(c.mobile || '—')}</strong>
      <span class="status cancelled">Blocked</span></div>
      <p class="booking-meta">${esc(String(c.no_show_count || 0))} no-show(s) · blocked until ${esc(fmtDate(String(c.blocked_until).slice(0, 10)))}</p>
      <div class="booking-actions">
        <button class="btn btn-gold btn-sm" data-unblock="${esc(c.profile_id || '')}" data-unblock-mobile="${esc(c.mobile || '')}">Unblock customer</button>
      </div>
    </article>`).join('')
    : `<div class="empty"><div class="empty-ico">✓</div><h3>No blocked customers</h3><p>2 no-shows will block a customer automatically for 30 days.</p></div>`;
  $('blockedCustomers').querySelectorAll('[data-unblock]').forEach(btn =>
    btn.addEventListener('click', async () => {
      if (!window.confirm('Unblock this customer? They can book again immediately.')) return;
      const done = busy(btn, 'Unblocking…');
      try {
        const { error } = await sb.rpc('admin_unblock_customer', {
          p_profile_id: btn.dataset.unblock || null,
          p_mobile: btn.dataset.unblockMobile || null
        });
        if (error) throw error;
        toast('Customer unblocked ✓');
        await refreshAdmin();
      } catch (e) {
        if (isMissingBackend(e)) toast(MIGRATION_MSG);
        else toast('Could not unblock — please try again.');
      } finally { done(); }
    }));
}
async function renderAdmin() {
  if (!isAdmin()) {
    $('adminStats').innerHTML = '';
    setAdminTab('shops');
    $('pendingSection').hidden = false;
    $('pendingList').innerHTML = `
      <div class="empty"><div class="empty-ico">🔒</div>
      <h3>Admin access only</h3><p>This section is only for the platform admin.</p></div>`;
    $('adminChips').innerHTML = '';
    $('allStudios').innerHTML = '';
    $('adminBookings').innerHTML = '';
    $('adminBookingChips').innerHTML = '';
    $('adminFeedback').innerHTML = '';
    $('adminFeedbackChips').innerHTML = '';
    $('blockedCustomers').innerHTML = '';
    return;
  }
  if (!adminData) {
    $('adminStats').innerHTML = skeletonPanels(1);
    $('pendingList').innerHTML = skeletonPanels(2);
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
  renderAdminBlockedTab();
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
    if (adminRefreshing || !isAdmin() || !adminData) return;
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
            !document.activeElement.closest('#adminPanelFeedback')) {
          renderAdminFeedbackTab();
        }
        renderAdminBlockedTab();
        refreshChrome();
      }
    } catch (e) { /* next poll retries */ }
    finally { adminRefreshing = false; }
  }, 45000);
}

async function setStatus(studioId, status, btn) {
  const labels = { approved: 'Approving…', rejected: 'Rejecting…', suspended: 'Suspending…' };
  const done = busy(btn, labels[status] || 'Updating…');
  const { error } = await sb.rpc('set_studio_status', { p_studio_id: studioId, p_status: status });
  done();
  if (error) {
    const msg = String(error.message || '');
    if (/admin_only/.test(msg)) toast('Admin access only — your account is not admin yet.');
    else if (status === 'suspended' && (isMissingBackend(error) || /check|violates/i.test(msg))) toast(MIGRATION_MSG);
    else if (isMissingBackend(error)) toast(MIGRATION_MSG);
    else toast('Could not update — please try again.');
    return;
  }
  closeModal();
  await refreshAdmin();
  toast(status === 'approved' ? 'Studio is now live on the customer site 🎉'
    : status === 'suspended' ? 'Studio suspended — customers cannot book it now'
    : 'Application rejected');
}

/* Admin studio detail modal (view + edit + remove). */
function openAdminStudio(studioId) {
  const s = adminData && adminData.studios.find(x => x.id === studioId);
  if (!s) return;
  const st = studioStatus(s);
  const gallery = studioGallery(s);
  const photos = gallery.length ? gallery : [s.image_url || DEFAULT_PHOTO];
  const services = (adminData.services[s.id] || []).filter(x => x.is_active);
  const barbers = (adminData.barbers[s.id] || []).filter(x => x.is_active);
  const bookings = adminStudioBookings(s.id);
  const phoneDigits = digits10(s.phone);
  const waDigits = digits10(s.whatsapp || s.phone);
  const maps = safeHttps(s.maps_url);
  openModal(`
    <div class="modal-head">
      <div><h3>${esc(s.name)} <span class="status ${st.cls}">${st.label}</span></h3>
      <p>${esc(s.area)}${s.city ? ', ' + esc(s.city) : ''} · ${Number(s.rating || 0).toFixed(1)} ★ · ${(s.review_count || 0).toLocaleString('en-IN')} reviews · From ${inr(s.starting_price)}</p></div>
      <button class="sheet-close" data-close-modal aria-label="Close">✕</button>
    </div>
    <div class="detail-gallery">${photos.map((u, i) =>
      `<img src="${esc(safeImg(u, DEFAULT_PHOTO))}" alt="${esc(s.name)} photo ${i + 1}">`).join('')}</div>
    <div class="detail-rows">
      <p>👤 Owner: <strong>${esc(s.owner_name || '—')}</strong></p>
      <p>📞 Phone: ${phoneDigits ? `<a href="tel:+91${phoneDigits}">${esc(s.phone)}</a>` : esc(s.phone || '—')}
        ${waDigits ? ` · 💬 <a href="https://wa.me/91${waDigits}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</p>
      <p>📍 Address: <strong>${esc(s.address)}</strong>${s.pincode ? ' – ' + esc(s.pincode) : ''}</p>
      ${maps ? `<p>🗺 <a href="${esc(maps)}" target="_blank" rel="noopener">Open in Google Maps</a></p>` : ''}
      ${(s.latitude != null && s.longitude != null) ? `<p>📌 Location: ${esc(s.latitude)}, ${esc(s.longitude)}</p>` : ''}
      <p>🕐 Hours: <strong>${esc(s.hours_label || (fmtTime(s.open_time) + ' – ' + fmtTime(s.close_time)))}</strong>${s.weekly_off ? ` · ${esc(cap(s.weekly_off))} off` : ''} · ${s.is_open ? 'Open now (toggle on)' : 'Closed (toggle off)'}</p>
      ${s.offer_text ? `<p>🎁 Offer: <strong>${esc(s.offer_text)}</strong></p>` : ''}
      ${s.about ? `<p>ℹ️ ${esc(s.about)}</p>` : ''}
      <p>🗓 Applied: ${fmtDate(String(s.created_at).slice(0, 10))} · Status: <strong>${esc(s.status)}</strong></p>
    </div>
    <h4 class="form-section">Services (${services.length})</h4>
    ${services.length ? `<ul class="mini-list">${services.map(x =>
      `<li><strong>${esc(x.name)}</strong><span>${inr(x.price)} · ${x.duration_min} mins</span></li>`).join('')}</ul>`
      : '<p style="color:var(--muted)">No services yet.</p>'}
    <h4 class="form-section">Barbers (${barbers.length})</h4>
    ${barbers.length ? `<ul class="mini-list">${barbers.map(x =>
      `<li><strong>${esc(x.name)}</strong><span>${esc(x.role || 'Barber')}</span></li>`).join('')}</ul>`
      : '<p style="color:var(--muted)">No barbers yet.</p>'}
    <h4 class="form-section">Bookings (${bookings.length}${adminData.bookings.length >= 500 ? ' in latest 500' : ''})</h4>
    ${bookings.length ? bookings.slice(0, 5).map(b => `
      <article class="booking-card ${esc(b.status)}">
        <div class="booking-head"><strong>${esc(bookingServiceNames(b))} · ${esc(bookingTimeRange(b))}</strong>
        <span class="status ${esc(b.status)}">${esc(b.status)}</span></div>
        <p class="booking-meta">${fmtDate(b.booking_date)} · ${esc(b.customer_name)} (${esc(b.customer_mobile)}) · ${inr(b.price)} · ${esc(b.booking_code)}</p>
        ${b.status === 'cancelled' && cancelReasonLabel(b) ? `<p class="booking-meta cancel-reason">${esc(cancelReasonLabel(b))}</p>` : ''}
      </article>`).join('')
      : '<p style="color:var(--muted)">No bookings yet.</p>'}
    <div class="modal-actions">
      ${adminActionButtons(s, false).replace(`data-admin-view="${s.id}"`, 'data-close-modal')}
      <button class="btn btn-ghost" id="adminEditBtn">✏️ Edit studio</button>
    </div>
    <h4 class="form-section" style="color:var(--red)">Remove studio</h4>
    <p style="color:var(--muted);margin-bottom:12px">Permanently removes this studio, its services and barbers. Type the studio name or DELETE to confirm.</p>
    <label>Type "${esc(s.name)}" or DELETE<input type="text" id="adminDeleteInput" autocomplete="off" placeholder="DELETE"></label>
    <button class="btn btn-danger-solid btn-block" id="adminDeleteBtn" disabled>Remove studio permanently</button>
  `, true);
  bindAdminButtons($('modalRoot'));
  $('adminEditBtn').addEventListener('click', () => openAdminEdit(s.id));
  const delInput = $('adminDeleteInput');
  const delBtn = $('adminDeleteBtn');
  delInput.addEventListener('input', () => {
    const v = delInput.value.trim();
    delBtn.disabled = !(v === 'DELETE' || v === s.name);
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
      if (isMissingBackend(e)) toast(MIGRATION_MSG);
      else toast('Could not remove studio — please try again.');
    } finally { done(); }
  });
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
      <label>Latitude<input type="text" inputmode="decimal" ${f('latitude')} value="${esc(s.latitude ?? '')}"></label>
      <label>Longitude<input type="text" inputmode="decimal" ${f('longitude')} value="${esc(s.longitude ?? '')}"></label>
    </div>
    <label class="check-row"><input type="checkbox" id="adminEditOpen"${s.is_open ? ' checked' : ''}> Studio open (customers can book)</label>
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
    if (Object.keys(errors).length) {
      $('adminEditErr').textContent = Object.values(errors)[0];
      toast('Please fix: ' + Object.values(errors)[0]);
      return;
    }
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
  $('year').textContent = new Date().getFullYear();
  bindNav();
  bindRegistration();
  watchHeaderShadow();
  watchReveal(document);
  refreshChrome();

  $('hamburger').addEventListener('click', () => {
    const nav = $('mobileNav');
    nav.hidden = !nav.hidden;
    $('hamburger').setAttribute('aria-expanded', String(!nav.hidden));
  });
  $('tabLogin').addEventListener('click', () => showAuth('login'));
  $('tabRegister').addEventListener('click', () => showAuth('register'));
  $('loginForm').addEventListener('submit', submitLogin);
  $('googleLoginBtn').addEventListener('click', loginWithGoogle);
  $('partnerForm').addEventListener('submit', submitPartnerForm);
  $('successLogin').addEventListener('click', () => showView('dashboard'));
  $('successRegisterAnother').addEventListener('click', () => showAuth('register'));
  $('logoutBtn').addEventListener('click', logout);
  $('logoutBtnMobile').addEventListener('click', logout);
  $('adminSearch').addEventListener('input', (ev) => {
    adminSearch = ev.target.value;
    if (adminData) renderAdminShopsTab();   /* list only — search box keeps focus */
  });
  $('adminBookingSearch').addEventListener('input', (ev) => {
    adminBookingSearch = ev.target.value;
    if (adminData) renderAdminBookingsTab();
  });
  document.querySelectorAll('[data-admin-tab]').forEach(btn =>
    btn.addEventListener('click', () => setAdminTab(btn.dataset.adminTab)));
  $('adminRefreshBtn').addEventListener('click', async (ev) => {
    if (!isAdmin() || adminRefreshing) return;
    adminRefreshing = true;
    const done = busy(ev.target, 'Refreshing…');
    try { await refreshAdmin(); toast('Admin data refreshed'); }
    catch (e) { toast('Could not refresh — please try again.'); }
    finally { adminRefreshing = false; done(); }
  });
  startAdminPoll();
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
    history.replaceState(null, '', url.pathname + url.search);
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
    showView(isAdmin() ? 'admin' : 'dashboard');
  }
  sb.auth.onAuthStateChange(async (event, session) => {
    if (event === 'SIGNED_OUT') {
      currentUser = null; currentProfile = null; adminData = null;
      refreshChrome();
    } else if (session && (!currentUser || currentUser.id !== session.user.id)) {
      currentUser = session.user;
      await afterLogin();
      if (event === 'SIGNED_IN') {
        cleanAuthUrl();
        showView(isAdmin() ? 'admin' : 'dashboard');
      }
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
