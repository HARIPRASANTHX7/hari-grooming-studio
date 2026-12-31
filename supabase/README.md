# Supabase backend — what happens next

The customer + partner sites are live on GitHub Pages with demo
localStorage data. This folder holds the real backend design.
`schema.sql` is ready; it needs a Supabase project to run in.
No project URL/key exists yet — never invent or hard-code fake ones.

## Step 1 — Create the Supabase project (Hari, ~5 minutes)

1. Go to [supabase.com](https://supabase.com) → sign in (Google login is fine).
2. **New project** → name: `hari-grooming-studio`, set a strong database
   password (save it in a password manager), region: **Mumbai (ap-south-1)**
   for lowest latency in India. Free plan is enough to start.
3. Wait for the project to finish provisioning.

## Step 2 — Run the schema

1. In the Supabase dashboard: **SQL Editor → New query**.
2. Paste the whole of [`schema.sql`](schema.sql) and click **Run**.
3. Check **Table Editor**: you should see `profiles`, `studios` (10 rows:
   8 approved demo + 2 pending), `services`, `barbers`, `bookings`, `reviews`.
4. The script is safe to re-run if something was interrupted.

## Step 3 — Copy the connection details into a shared config

In the dashboard: **Project Settings → API**. Copy:

- **Project URL** (looks like `https://xxxx.supabase.co`)
- **Publishable / anon key** (safe to put in website code — Row Level
  Security in `schema.sql` is what protects the data)

Create `shared/config.js` (loaded by both sites before their scripts):

```js
// shared/config.js — fill in AFTER creating the Supabase project.
window.HGP_SUPABASE = {
  url: 'PASTE_PROJECT_URL_HERE',
  publishableKey: 'PASTE_PUBLISHABLE_KEY_HERE'
};
```

⚠️ Never put the **service_role / secret key** in website code or GitHub.
That key bypasses all security rules. It stays only in the dashboard.

## Step 4 — Replace the localStorage data layer with Supabase queries

Both sites already isolate data access in store functions
(`getAllStudios`, `getBookings`, `saveBookings`, `getApplications`, …),
so the UI barely changes. Plan, in order:

1. Add the Supabase JS client (CDN script tag) + `shared/config.js`
   to `customer/index.html` and `partner/index.html`.
2. **Customer listing/detail:** `select` from `studios` where
   `status='approved'`, joined with `services`, `barbers`, `reviews`.
   Map DB fields back to the UI shape (`open_time` → `openHour`,
   `offer_text` → `offer`, `image_url` → `photo`, …) or update the UI
   to use DB names — decide once, keep it consistent.
3. **Slot grid:** call `booked_slots(studio_id, date)` RPC instead of
   scanning local bookings + the fake `demoBooked()` hash.
4. **Booking:** call `create_booking(...)` RPC. It validates hours,
   picks a real barber for "Any barber", and the unique index makes
   double-booking impossible. Errors come back as `slot_full`,
   `slot_in_past`, `studio_not_bookable`, etc. — show friendly toasts.
5. **My Bookings (guest):** store only booking codes in localStorage,
   fetch each with `get_my_booking(code, mobile)`; cancel with
   `cancel_my_booking(code, mobile)`. Logged-in customers instead
   query `bookings` where `customer_id = auth.uid()`.
6. **Partner register:** insert into `studios` with
   `owner_id = auth.uid()`, `status='pending'` (RLS forces this).
7. **Partner dashboard:** bookings where studio is owned by the
   partner; service price edits update `services.price`;
   open/closed toggle updates `studios.is_open`.
8. **Admin approve/reject:** call `set_studio_status(id, 'approved')`.
   Only `role='admin'` can do it — partners cannot approve themselves.
9. Delete the demo seeding code (`seedIfNeeded`, `seedPartnerBookings`,
   `DEMO_STUDIOS`) once the DB path is verified, then push to GitHub.

## Step 5 — Auth plan

- **First (free):** email + password and/or Google login via Supabase Auth.
  A trigger auto-creates a `profiles` row with `role='customer'`.
- **Partner role:** when a user registers a studio, set their profile
  `role='partner'` (admin action or a small RPC — decide in Step 4).
- **Admin (Hari):** sign up once, then in SQL Editor run:
  ```sql
  update public.profiles set role = 'admin'
  where id = (select id from auth.users
              where email = 'hariprasanthx7@gmail.com');
  ```
- **Mobile OTP later:** Supabase phone auth needs an SMS provider
  (Twilio etc.) and every OTP costs money, so it comes after launch,
  when there is revenue/commission to cover it. Until then customers
  can book as guests with name + mobile only, as today.
- **Guest vs login booking:** schema supports both. Guests use the
  RPCs with booking code + mobile as proof; logged-in customers get
  `customer_id` linked automatically inside `create_booking`.

## localStorage → database mapping

| Today (localStorage key) | Tomorrow (Supabase) |
|---|---|
| `hgp_bookings` | `bookings` table (+ `create_booking` / `booked_slots` RPCs) |
| `hgp_approved_studios` | `studios` where `status='approved'` |
| `hgp_applications` | `studios` where `status='pending'` (+ `owner_name`) |
| `hgp_studio_overrides` | `services.price` edits + `studios.is_open` directly |
| `hgp_customer` | stays local (name+mobile prefill) or `profiles` when logged in |
| `hgp_partner_session` | Supabase Auth session |
| `hgp_seeded_v1`, `hgp_partner_seeded_v1` | gone — seed data lives in `schema.sql` |
| `DEMO_STUDIOS` in both scripts | `studios` + `services` + `barbers` + `reviews` seed rows |

## Design decisions worth knowing

- **Double-booking:** partial unique index on
  `(studio_id, barber_id, booking_date, slot_time)` for confirmed
  bookings. "Any barber" is resolved to a real free barber inside
  `create_booking`, so the index always applies.
- **Privacy:** guests cannot read the `bookings` table at all (mobile
  numbers). They only get their own booking via code + mobile check.
- **Approval safety:** partners can insert a studio only as
  `pending` with rating 0, and column grants stop them editing
  `status`/`rating` later. Only admin approves, via RPC.
- **Price snapshot:** booking stores the price at booking time.
- **Starting price:** stored on `studios`, auto-refreshed by trigger
  when service prices change (fast listing, no join needed).
- **Times:** slot date/time stored as local `date` + `time`;
  "past slot" checks use `Asia/Kolkata` explicitly.

## Open questions for Hari

1. **Guest booking or login compulsory?** Schema supports both;
   guest (name+mobile) is simpler and matches the current site.
2. **Commission:** does the platform take a cut per booking later?
   If yes, add `commission_percent` on studios + amount on bookings
   before payments go live.
3. **Cancellation window:** free cancel any time before the slot
   (current), or e.g. up to 2 hours before? One line in
   `cancel_my_booking` once decided.
4. **Advance payment:** pay-at-studio now; UPI advance later needs a
   payment account + KYC (Razorpay) and a `payments` table.
5. **Real launch city/shops:** demo data is Coimbatore; replace seed
   studios with real ones (or delete them) before public launch.
