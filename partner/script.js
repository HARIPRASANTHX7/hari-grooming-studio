'use strict';
/* =========================================================
   HARI GROOMING STUDIO — PARTNER site (live Supabase backend)
   Studio owners + Hari admin only. Login = Google (primary) or email magic link via
   Supabase Auth (free plan sends a link, not a code; mobile OTP
   later — SMS costs money).
   Dashboard/admin read & write the real database; RLS in
   supabase/schema.sql decides who can see/change what.
   Admin tab appears only when profiles.role = 'admin'.
========================================================= */

const IMG = (id, w = 900) => `https://images.unsplash.com/photo-${id}?q=80&w=${w}&auto=format&fit=crop`;
const DEFAULT_PHOTO = IMG('1585747860715-2ba37e788b70');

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
let adminData = null;        // {pending, studios, bookings} when admin
let dataLoaded = false;      // true once loadMyData finished (skeleton until then)

/* ---------- Utils ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeImg = (u, fb) => { try { const x = new URL(String(u || '')); return x.protocol === 'https:' ? x.href : fb; } catch (e) { return fb; } };
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isAdmin = () => !!(currentProfile && currentProfile.role === 'admin');
function fmtTime(t) {
  if (!t) return '';
  const [h, m] = String(t).split(':').map(Number);
  const d = new Date(); d.setHours(h, m || 0);
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
}
function fmtDate(ds) {
  return new Date(ds + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
function localToday() {
  const d = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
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
  const { data } = await sb.from('profiles').select('*').eq('id', currentUser.id).maybeSingle();
  currentProfile = data || { id: currentUser.id, role: 'customer' };
  await loadMyData();
  if (isAdmin()) await loadAdminData();
  refreshChrome();
}

async function logout() {
  if (sb) await sb.auth.signOut();
  currentUser = null;
  currentProfile = null;
  myStudios = []; myServices = {}; myBarbers = {}; myBookings = []; adminData = null; dataLoaded = false;
  showLoginStep('email');
  toast('Logged out');
  showView('landing');
}

/* ---------- Data loading ---------- */
async function loadMyData() {
  myStudios = []; myServices = {}; myBarbers = {}; myBookings = [];
  dataLoaded = false;
  if (!sb || !currentUser) { dataLoaded = true; return; }
  const { data: studios, error } = await sb.from('studios')
    .select('*').eq('owner_id', currentUser.id).order('created_at');
  if (error || !studios) { dataLoaded = true; return; }
  myStudios = studios;
  if (!studios.length) { dataLoaded = true; return; }
  const ids = studios.map(s => s.id);
  const [services, barbers, bookings] = await Promise.all([
    sb.from('services').select('*').in('studio_id', ids).eq('is_active', true).order('price'),
    sb.from('barbers').select('*').in('studio_id', ids).eq('is_active', true).order('name'),
    sb.from('bookings').select('*, services(name), barbers(name), studios(name, area)')
      .in('studio_id', ids).order('booking_date').order('slot_time')
  ]);
  (services.data || []).forEach(s => {
    (myServices[s.studio_id] = myServices[s.studio_id] || []).push(s);
  });
  (barbers.data || []).forEach(b => {
    (myBarbers[b.studio_id] = myBarbers[b.studio_id] || []).push(b);
  });
  myBookings = bookings.data || [];
  dataLoaded = true;
}

async function loadAdminData() {
  adminData = null;
  if (!sb || !isAdmin()) return;
  const [studios, bookings] = await Promise.all([
    sb.from('studios').select('*').order('created_at', { ascending: false }),
    sb.from('bookings').select('*, services(name), studios(name, area)')
      .order('created_at', { ascending: false }).limit(20)
  ]);
  const all = studios.data || [];
  adminData = {
    studios: all,
    pending: all.filter(s => s.status === 'pending'),
    bookings: bookings.data || []
  };
}

/* ---------- Partner registration (essentials only, login required) ---------- */
async function submitPartnerForm(ev) {
  ev.preventDefault();
  if (!currentUser) {
    toast('Please login first, then register your studio');
    showAuth('login');
    return;
  }
  const fields = {
    pOwner: v => (v.length >= 2 && v.length <= 60) || 'Enter owner name (max 60 letters)',
    pPhone: v => /^[6-9]\d{9}$/.test(v) || 'Enter a valid 10-digit mobile',
    pStudio: v => (v.length >= 3 && v.length <= 80) || 'Enter studio name (max 80 letters)',
    pArea: v => (v.length >= 3 && v.length <= 60) || 'Enter area (max 60 letters)',
    pAddress: v => (v.length >= 10 && v.length <= 200) || 'Enter the address (max 200 letters)',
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

  const btn = ev.target.querySelector('button[type="submit"]');
  const done = busy(btn, 'Submitting…');
  try {
    const { data: studio, error } = await sb.from('studios').insert({
      owner_id: currentUser.id,
      owner_name: values.pOwner,
      name: values.pStudio,
      area: values.pArea.split(',')[0].trim(),
      address: values.pAddress,
      phone: '+91 ' + values.pPhone,
      whatsapp: '+91 ' + values.pPhone,
      image_url: DEFAULT_PHOTO,
      status: 'pending',
      rating: 0,
      review_count: 0,
      starting_price: Number(values.pPrice)
    }).select().single();
    if (error) throw error;
    /* Starting service so the studio is bookable once approved;
       partner can edit prices/add more from the dashboard later. */
    /* RLS (services_write_own / barbers_write_own) lets the owner
       insert these. Non-fatal: the studio row already exists, so a
       failure here must not look like a failed application (retry
       would duplicate it) — owner can add services in dashboard. */
    const { error: svcError } = await sb.from('services').insert({
      studio_id: studio.id, slug: 'classic', name: 'Classic Haircut',
      price: Number(values.pPrice), duration_min: 30, is_active: true
    });
    const { error: barberError } = await sb.from('barbers').insert({
      studio_id: studio.id, slug: 'owner', name: values.pOwner,
      role: 'Owner & Barber', rating: 0, is_active: true
    });
    $('partnerForm').reset();
    document.querySelectorAll('#partnerForm .err').forEach(e => { e.textContent = ''; });
    $('partnerForm').hidden = true;
    $('partnerSuccess').hidden = false;
    $('partnerSuccessText').textContent =
      `Thanks ${values.pOwner}! "${values.pStudio}" (${values.pArea}) has been submitted. Hari will review and approve it — then customers can book your studio.` +
      ((svcError || barberError)
        ? ' Please add your services from the dashboard so online booking can open.'
        : '');
    toast('Studio application submitted');
    await loadMyData();
  } catch (e) {
    toast('Could not submit — please try again.');
  } finally { done(); }
}

/* ---------- Partner dashboard ---------- */
function bookingCard(b) {
  const service = b.services ? b.services.name : 'Service';
  const barber = b.barbers ? b.barbers.name : 'Any barber';
  return `
    <article class="booking-card ${esc(b.status)}">
      <div class="booking-head">
        <strong>${esc(service)} · ${fmtTime(b.slot_time)}</strong>
        <span class="status ${esc(b.status)}">${esc(b.status)}</span>
      </div>
      <p class="booking-meta">${fmtDate(b.booking_date)} · with ${esc(barber)} · ${inr(b.price)} · ${esc(b.booking_code)}
      <br>👤 ${esc(b.customer_name)} · 📞 ${esc(b.customer_mobile)}</p>
    </article>`;
}

const skeletonPanels = (n = 3) => Array.from({ length: n }, () => `
  <div class="skeleton-panel" aria-hidden="true">
    <div class="skel skel-line w45"></div>
    <div class="skel skel-line w70"></div>
    <div class="skel skel-line w30"></div>
  </div>`).join('');

function renderDashboard() {
  const body = $('dashboardBody');
  if (currentUser && !dataLoaded) { body.innerHTML = skeletonPanels(); return; }
  $('dashboardSub').textContent = currentUser
    ? `Logged in as ${currentUser.email}` : 'Your bookings and services.';

  if (!myStudios.length) {
    body.innerHTML = `
      <div class="empty"><div class="empty-ico">✂</div>
      <h3>No studio yet</h3>
      <p>Register your studio and Hari will approve it before customers can book.</p>
      <button class="btn btn-gold" id="dashRegister">Register your studio</button></div>`;
    $('dashRegister').addEventListener('click', () => { showView('landing'); showAuth('register'); });
    watchReveal(body);
    return;
  }

  const today = localToday();
  body.innerHTML = myStudios.map(studio => {
    const services = myServices[studio.id] || [];
    const mine = myBookings.filter(b => b.studio_id === studio.id && b.status === 'confirmed');
    const todays = mine.filter(b => b.booking_date === today);
    const upcoming = mine.filter(b => b.booking_date > today);
    const earnings = mine.reduce((sum, b) => sum + b.price, 0);
    const live = studio.status === 'approved';
    const statusLabel = live ? 'Live' : studio.status === 'pending' ? 'Pending approval' : 'Rejected';
    const statusClass = live ? 'live' : studio.status === 'pending' ? 'pending' : 'cancelled';
    return `
    <div class="panel studio-status-card">
      <img src="${esc(safeImg(studio.image_url, DEFAULT_PHOTO))}" alt="${esc(studio.name)}">
      <div>
        <h3>${esc(studio.name)} <span class="status ${statusClass}">${statusLabel}</span></h3>
        <p>📍 ${esc(studio.area)} · ${esc(studio.hours_label || (fmtTime(studio.open_time) + ' – ' + fmtTime(studio.close_time)))}</p>
        <p><span class="rating">${Number(studio.rating || 0).toFixed(1)} ★</span> ${(studio.review_count || 0).toLocaleString('en-IN')} reviews · From ${inr(studio.starting_price)}</p>
        <p class="${studio.is_open ? 'open-now' : 'closed-now'}">${live
          ? (studio.is_open ? 'Open — customers can book' : 'Closed by you — customers see "Closed"')
          : studio.status === 'pending'
            ? 'Waiting for Hari to approve — not visible to customers yet'
            : 'Not approved — contact Hari for details'}</p>
      </div>
      <div class="toggle-row">
        <span class="toggle-label" id="openToggleLabel-${studio.id}">${studio.is_open ? 'Studio open' : 'Studio closed'}</span>
        <button class="switch" data-toggle-open="${studio.id}" role="switch" aria-checked="${String(!!studio.is_open)}" aria-labelledby="openToggleLabel-${studio.id}"></button>
      </div>
    </div>

    <div class="admin-stats">
      <div class="admin-stat"><strong>${todays.length}</strong><span>Today's bookings</span></div>
      <div class="admin-stat"><strong>${mine.length}</strong><span>Total upcoming bookings</span></div>
      <div class="admin-stat"><strong>${inr(earnings)}</strong><span>Earnings estimate (upcoming)</span></div>
      <div class="admin-stat"><strong>${services.length}</strong><span>Services listed</span></div>
    </div>

    <div class="dash-grid">
      <div>
        <h3 class="admin-head">Today's bookings</h3>
        ${todays.length ? todays.map(bookingCard).join('')
          : '<div class="empty"><div class="empty-ico">✂</div><h3>No bookings today</h3><p>New customer bookings will appear here.</p></div>'}
        <h3 class="admin-head">Upcoming bookings</h3>
        ${upcoming.length ? upcoming.map(bookingCard).join('')
          : '<p style="color:var(--muted)">No upcoming bookings yet.</p>'}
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
    <div class="btn-row" style="margin-top:8px">
      <button class="btn btn-ghost" id="dashRegisterAnother">+ Register another studio</button>
    </div>`;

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
  const reg = $('dashRegisterAnother');
  if (reg) reg.addEventListener('click', () => { showView('landing'); showAuth('register'); });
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

/* ---------- Admin (Hari only) ---------- */
async function renderAdmin() {
  if (!isAdmin()) {
    $('adminStats').innerHTML = '';
    $('pendingList').innerHTML = `
      <div class="empty"><div class="empty-ico">🔒</div>
      <h3>Admin access only</h3><p>This section is only for the platform admin.</p></div>`;
    $('allStudios').innerHTML = '';
    $('adminBookings').innerHTML = '';
    return;
  }
  if (!adminData) {
    $('pendingList').innerHTML = skeletonPanels(2);
    await loadAdminData();
  }
  const { studios, pending, bookings } = adminData;
  const live = studios.filter(s => s.status === 'approved');
  const active = bookings.filter(b => b.status === 'confirmed');
  $('adminStats').innerHTML = `
    <div class="admin-stat"><strong>${live.length}</strong><span>Live studios</span></div>
    <div class="admin-stat"><strong>${pending.length}</strong><span>Pending approvals</span></div>
    <div class="admin-stat"><strong>${active.length}</strong><span>Recent active bookings</span></div>
    <div class="admin-stat"><strong>${inr(active.reduce((sum, b) => sum + b.price, 0))}</strong><span>Recent booking value</span></div>`;

  $('pendingList').innerHTML = pending.length ? pending.map(a => `
    <article class="app-card">
      <div class="booking-head"><strong>${esc(a.name)}</strong><span class="status pending">Pending</span></div>
      <div class="app-grid">
        <p>👤 Owner: <strong style="color:var(--ink)">${esc(a.owner_name || '—')}</strong></p>
        <p>📞 Mobile: ${esc(a.phone || '—')}</p>
        <p>📍 Area: ${esc(a.area)}</p>
        <p>💈 From: ${inr(a.starting_price)}</p>
        <p>🗓 Applied: ${fmtDate(String(a.created_at).slice(0, 10))}</p>
      </div>
      <p>${esc(a.address)}</p>
      <div class="booking-actions">
        <button class="btn btn-gold btn-sm" data-approve="${a.id}">✓ Approve &amp; go live</button>
        <button class="btn btn-danger btn-sm" data-reject="${a.id}">Reject</button>
      </div>
    </article>`).join('')
    : `<div class="empty"><div class="empty-ico">✓</div><h3>All caught up</h3><p>No pending studio applications right now.</p></div>`;

  $('pendingList').querySelectorAll('[data-approve]').forEach(btn =>
    btn.addEventListener('click', () => setStatus(btn.dataset.approve, 'approved', btn)));
  $('pendingList').querySelectorAll('[data-reject]').forEach(btn =>
    btn.addEventListener('click', () => setStatus(btn.dataset.reject, 'rejected', btn)));

  $('allStudios').innerHTML = studios.map(s => `
    <article class="booking-card">
      <div class="booking-head"><strong>${esc(s.name)} · ${esc(s.area)}</strong>
      <span class="status ${s.status === 'approved' ? (s.is_open ? 'live' : 'cancelled') : s.status === 'pending' ? 'pending' : 'cancelled'}">${s.status === 'approved' ? (s.is_open ? 'Live' : 'Closed by partner') : esc(s.status)}</span></div>
      <p class="booking-meta">${Number(s.rating || 0).toFixed(1)} ★ · ${(s.review_count || 0).toLocaleString('en-IN')} reviews · From ${inr(s.starting_price)} · ${esc(s.hours_label || '')}</p>
    </article>`).join('');

  $('adminBookings').innerHTML = bookings.length ? bookings.map(b => `
    <article class="booking-card ${esc(b.status)}">
      <div class="booking-head"><strong>${esc(b.studios ? b.studios.name : 'Studio')}</strong><span class="status ${esc(b.status)}">${esc(b.status)}</span></div>
      <p class="booking-meta">${esc(b.customer_name)} (${esc(b.customer_mobile)}) · ${esc(b.services ? b.services.name : 'Service')} · ${fmtDate(b.booking_date)} ${fmtTime(b.slot_time)} · ${inr(b.price)} · ${esc(b.booking_code)}</p>
    </article>`).join('')
    : `<p style="color:var(--muted)">No bookings yet. Book a slot on the customer site to see it here.</p>`;
  watchReveal($('view-admin'));
  refreshChrome();
}

async function setStatus(studioId, status, btn) {
  const done = busy(btn, status === 'approved' ? 'Approving…' : 'Rejecting…');
  const { error } = await sb.rpc('set_studio_status', { p_studio_id: studioId, p_status: status });
  done();
  if (error) {
    toast(/admin_only/.test(error.message || '')
      ? 'Admin access only — your account is not admin yet.'
      : 'Could not update — please try again.');
    return;
  }
  await loadAdminData();
  await loadMyData();
  renderAdmin();          /* updates in place — scroll untouched */
  refreshChrome();
  toast(status === 'approved'
    ? 'Studio is now live on the customer site 🎉'
    : 'Application rejected');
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
async function init() {
  if (inited) return;
  inited = true;
  $('year').textContent = new Date().getFullYear();
  bindNav();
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
