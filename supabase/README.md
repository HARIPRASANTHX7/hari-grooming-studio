# Supabase backend — live

The customer + partner sites now run on a real Supabase backend
(free plan, Mumbai region). Schema is loaded, demo studios are
seeded, and both sites read/write the database. Project URL and
the **publishable** key live in [`../shared/config.js`](../shared/config.js)
— that key is safe in website code because Row Level Security in
[`schema.sql`](schema.sql) protects the data.

⚠️ Never put the secret key or the database password in website
code or GitHub. They stay only in the Supabase dashboard.

## How it works now

- **Customer site** loads approved studios, services, barbers and
  reviews from Supabase. Booking is guest-only (name + mobile):
  the slot grid uses the `booked_slots` RPC and confirming calls
  `create_booking`, so a slot can never be double-booked. Booking
  codes are kept on the device; My Bookings refreshes status and
  cancels via `get_my_booking` / `cancel_my_booking` (code + mobile
  must both match). If the backend is unreachable, the site falls
  back to embedded demo studios with a small "demo mode" note.
- **Partner site** login is **Google first, email magic link as
  fallback** (Supabase Auth): "Continue with Google" → pick the
  Google account → back on the partner site, logged in →
  dashboard. Or enter email → "Send login link" → click the link
  in the email. Google avoids the free email sender's tight rate
  limit, so it is the primary button.
  Session persists on the device; logout works. Registering a studio needs login and
  inserts it as `pending` with the owner attached, plus a starting
  "Classic Haircut" service and the owner as first barber, so it is
  bookable as soon as it is approved.
- **Dashboard** shows the partner's own studio(s) with status
  (live / pending / rejected), today's + upcoming bookings, stats,
  service price edits, add/remove service, add/remove barber and
  the open/closed toggle — all writing straight to the database,
  so the customer site sees changes. Approved studios show on the
  customer site even with no services yet (call/WhatsApp to book);
  `supabase/backfill-services.sql` (run once, idempotent) adds a
  default service + barber to approved/pending studios missing them.
- **Admin tab** appears only when `profiles.role = 'admin'`.
  Admin sees pending studios, approves/rejects via the
  `set_studio_status` RPC, all studios, recent bookings and counts.

## Make Hari admin (one time)

1. Open the partner site and login once with Hari's Google
   account (`hariprasanthx7@gmail.com`), or the email login link
   for the same address. This creates his auth user + profile row.
2. In the Supabase dashboard → **SQL Editor**, run:

   ```sql
   update public.profiles set role = 'admin'
   where id = (select id from auth.users
               where email = 'hariprasanthx7@gmail.com');
   ```

3. Logout and login again on the partner site — the **Admin** tab
   now appears, with the pending studios waiting for approval.

## Google login setup (one time)

The partner site code already calls
`signInWithOAuth({ provider: 'google', redirectTo: <partner page> })`.
Until the provider is enabled below, the button shows a friendly
"not available yet" message and email login still works.

1. **Google Cloud Console** → create/select a project → APIs &
   Services → OAuth consent screen (External; app name
   "Hari Grooming Studio", support email Hari's) → Credentials →
   Create OAuth client ID → **Web application**:
   - Authorized JavaScript origin:
     `https://hariprasanthx7.github.io`
   - Authorized redirect URI:
     `https://pvoyrdakuakurkhfdbwx.supabase.co/auth/v1/callback`
   Copy the Client ID + Client secret.
2. **Supabase dashboard** → Authentication → Providers → **Google**
   → enable, paste Client ID + Client secret, save.
3. **Supabase** → Authentication → URL Configuration: site URL and
   redirect allow-list already include the partner page
   (`https://hariprasanthx7.github.io/hari-grooming-studio/partner/`);
   add the custom-domain partner URL there too if the site moves.
4. Test: partner site → "Continue with Google" → pick account →
   lands back on the partner site logged in (dashboard, or Admin
   for Hari once promoted). The profile row is created by the
   signup trigger, same as email login.

## Email magic-link notes

- **Why a link, not a code:** Supabase's **Free plan does not
  allow editing email templates**, and the default email contains
  only a magic sign-in **link** — there is no 6-digit code in it.
  So the partner login asks for an email, sends the link
  (`signInWithOtp` with `emailRedirectTo` = the partner page),
  and shows a "Check your email" step. Clicking the link returns
  to the partner site, where supabase-js reads the session from
  the URL (`detectSessionInUrl`) and opens the dashboard/admin.
- **Redirect URLs are configured** in Supabase → Authentication →
  URL Configuration: the site URL and redirect allow-list include
  the partner page
  (`https://hariprasanthx7.github.io/hari-grooming-studio/partner/`),
  which is where `emailRedirectTo` sends users back. If the site
  moves to a custom domain later, add that partner URL there too,
  or login links will land on the wrong page.
- Supabase's built-in email sender is free but **rate-limited**
  (only a few emails per hour on the free plan, and messages can
  land in spam). Fine for launch/testing; the site shows a
  friendly "wait a few minutes" message when the limit hits.
- Links expire and work once; partners can tap "Resend link"
  (also rate-limited — wait a minute between requests). An
  expired/used link returns to the login form with an explanation.
- **Later upgrade:** connecting a custom SMTP sender
  (e.g. Resend/Brevo) in Supabase → Authentication → Emails
  removes the tight rate limit and allows branded templates —
  including a 6-digit code (`{{ .Token }}`) if code login is
  wanted then. **Mobile OTP later:** phone auth needs an SMS
  provider and every message costs money, so it waits until
  there is revenue.

## Phase 3 (not built yet)

- Mobile OTP login (SMS provider + cost per message)
- WhatsApp/SMS booking confirmations
- Online payments (UPI advance via Razorpay + KYC), commission
- Studio photo upload (Supabase Storage) + more services/barbers
  editing in the dashboard
- Reviews submission from customers, offers/coupons
- Replace Coimbatore demo seed studios with real shops, custom
  domain, terms/privacy pages

## localStorage → database mapping (done)

| Before (localStorage key) | Now (Supabase) |
|---|---|
| `hgp_bookings` | `bookings` table + booking RPCs |
| `hgp_approved_studios` | `studios` where `status='approved'` |
| `hgp_applications` | `studios` where `status='pending'` |
| `hgp_studio_overrides` | `services.price` + `studios.is_open` |
| `hgp_customer` | stays local (name+mobile prefill) |
| `hgp_my_bookings` | stays local (booking codes only) |
| `hgp_partner_session` | Supabase Auth session |
| seeding flags / `DEMO_STUDIOS` | seed rows in `schema.sql` (demo fallback copy kept on customer site only) |

## Design decisions worth knowing

- **Double-booking:** partial unique index on
  `(studio_id, barber_id, booking_date, slot_time)` for confirmed
  bookings. "Any barber" is resolved to a real free barber inside
  `create_booking`, so the index always applies.
- **Privacy:** guests cannot read the `bookings` table at all
  (mobile numbers). They only get their own booking via
  code + mobile check.
- **Approval safety:** partners can insert a studio only as
  `pending` with rating 0, and column grants stop them editing
  `status`/`rating` later. Only admin approves, via RPC.
- **Price snapshot:** booking stores the price at booking time.
- **Starting price:** stored on `studios`, auto-refreshed by
  trigger when service prices change.
- **Times:** slot date/time stored as local `date` + `time`;
  "past slot" checks use `Asia/Kolkata` explicitly.

## Open questions for Hari

1. **Commission:** does the platform take a cut per booking later?
2. **Cancellation window:** free cancel any time before the slot
   (current), or e.g. up to 2 hours before?
3. **Advance payment:** pay-at-studio now; UPI advance later.
4. **Real launch city/shops:** demo data is Coimbatore; replace
   seed studios with real ones before public launch.
