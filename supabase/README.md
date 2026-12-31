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
- **Partner site** login is **email OTP** (Supabase Auth): enter
  email → 6-digit code by email → dashboard. Session persists on
  the device; logout works. Registering a studio needs login and
  inserts it as `pending` with the owner attached, plus a starting
  "Classic Haircut" service and the owner as first barber, so it is
  bookable as soon as it is approved.
- **Dashboard** shows the partner's own studio(s) with status
  (live / pending / rejected), today's + upcoming bookings, stats,
  service price edits and the open/closed toggle — all writing
  straight to the database, so the customer site sees changes.
- **Admin tab** appears only when `profiles.role = 'admin'`.
  Admin sees pending studios, approves/rejects via the
  `set_studio_status` RPC, all studios, recent bookings and counts.

## Make Hari admin (one time)

1. Open the partner site and login once with Hari's email
   (`hariprasanthx7@gmail.com`) using the email code. This creates
   his auth user + profile row.
2. In the Supabase dashboard → **SQL Editor**, run:

   ```sql
   update public.profiles set role = 'admin'
   where id = (select id from auth.users
               where email = 'hariprasanthx7@gmail.com');
   ```

3. Logout and login again on the partner site — the **Admin** tab
   now appears, with the pending studios waiting for approval.

## Email OTP notes

- **One-time template check:** the partner login asks for a
  6-digit code, so the email must contain the code. In Supabase →
  Authentication → Email Templates → **Magic Link**, make sure the
  body includes `{{ .Token }}` (e.g. "Your code is {{ .Token }}").
  If the template only has a link, partners get a link instead of
  a code and cannot type it into the site.

- Supabase's built-in email sender is free but **rate-limited**
  (only a few emails per hour on the free plan, and messages can
  land in spam). Fine for launch/testing; before heavy use, connect
  a custom SMTP sender (e.g. Resend/Brevo) in
  Supabase → Authentication → Emails.
- Codes expire quickly; partners can tap "Resend code" (also
  rate-limited — wait a minute between requests).
- **Mobile OTP later:** phone auth needs an SMS provider and every
  message costs money, so it waits until there is revenue.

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
