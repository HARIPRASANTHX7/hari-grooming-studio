/* Mudizo — shared Supabase config.
   The publishable key is public by design: Row Level Security in
   supabase/schema.sql is what protects the data. Never put any
   secret key or database password in website code. */
window.HGP_SUPABASE = {
  url: 'https://pvoyrdakuakurkhfdbwx.supabase.co',
  publishableKey: 'sb_publishable_pprzaIjG-na8mTZ3mQLBDQ_iN_5JdoH'
};

/* Web Push (free VAPID) — PUBLIC key only. This key is meant to be
   visible in the browser; it is what pushManager.subscribe() uses as
   applicationServerKey. The matching PRIVATE key must NEVER be put
   here or anywhere in this repo: it lives only in Supabase Edge
   Function secrets (see supabase/PUSH-SETUP.md). Empty = push not
   set up yet; subscribe code must check for a non-empty value. */
window.MUDIZO_VAPID_PUBLIC_KEY = '';
