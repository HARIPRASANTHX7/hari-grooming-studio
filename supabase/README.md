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
  reviews from Supabase. Browsing needs no login; **booking needs
  Google login + verified email** (see "Customer verification"
  below). The mobile number is linked to the account (unique,
  changeable once per 30 days), max 2 upcoming bookings and
  3 bookings/day per account+mobile, and 2 partner-marked
  no-shows block booking for 30 days. My Bookings loads from the
  account; old guest bookings still work via code + mobile
  (`get_my_booking` / `cancel_my_booking`, rate-limited). If the
  backend is unreachable, browsing falls back to demo studios
  and booking stays closed (no guest fallback).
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

## Partner/admin upgrade migration (`partner-admin-upgrade.sql`)

One extra SQL file adds the partner/admin upgrade features:
studio location fields (pincode, Google Maps link, latitude/
longitude, weekly closing day), studio photo uploads, partner
booking cancellation with a reason (max 3 per studio per IST
day; admin unlimited), account deletion, and admin tools
(suspend a studio, edit any studio, delete a studio). The new
frontend shows friendly "not available yet" errors until this
migration has run; everything starts working right after.

### Run order (one time, in the SQL Editor)

1. `schema.sql` — already run on the live project. (Its
   section 7 already includes `security-fix.sql`.)
2. `security-fix.sql` — only if it was never run and the
   `schema.sql` that was run predates section 7. Running it
   again is harmless.
3. `partner-admin-upgrade.sql` — paste the whole file → Run.
   It runs in one transaction and is **safe to run again** if
   unsure whether it went through.

⚠️ After the upgrade, do not re-run `schema.sql` on its own —
it would restore the older booking/studio functions and grants.
If it is ever re-run, run `partner-admin-upgrade.sql` again
immediately after.

### What each feature needs from the migration

| Feature | Migration piece |
|---|---|
| Pincode / Maps link / lat-lng / weekly-off on studio forms | new `studios` columns + checks; `create_booking` rejects the weekly-off day (`studio_closed_day`) |
| Photo upload (cover + gallery) | `studio-photos` storage bucket + policies; partner gallery/cover kept on registration after https validation (max 10) |
| Partner cancels a booking with reason | `partner_cancel_booking` RPC + cancellation columns on `bookings` (customer sees reason/note; slot frees instantly) |
| Customer cancel shows who/when | `cancel_my_booking` now records `cancelled_by='customer'` + `cancelled_at` |
| Delete my account | `delete_my_account` RPC — cancels the partner's future bookings, deletes studios/profile/login; booking history rows are kept. Admin cannot self-delete |
| Admin suspend / re-list a studio | `set_studio_status(..., 'suspended')` — hides the studio and blocks new bookings; existing bookings are **not** auto-cancelled |
| Admin edit any studio | `admin_update_studio` RPC (fixed field whitelist; unknown fields are rejected) |
| Admin delete a studio | `admin_delete_studio` RPC — cancels future bookings first, keeps them as customer history |

Direct `UPDATE`s on `bookings` from the website are now blocked
completely (grant + policy removed, trigger requires a cancel
RPC) — all status changes go through the RPCs above. There is
still no "mark completed" RPC; past confirmed bookings simply
age out in the UI (SQL editor can fix one manually if needed).

### Storage bucket note

`studio-photos` is a **public** bucket (anyone can view a photo
by URL, which the customer site needs), 5 MB per file,
jpeg/png/webp only. A logged-in partner can upload/replace/
delete **only inside their own folder**: paths must start with
`<auth-user-id>/`, e.g. `<user-id>/cover.jpg`. Even the admin
cannot delete another partner's photos through the API — use
Supabase Dashboard → Storage for that. Account deletion does
not remove uploaded photos; the frontend should delete the
user's folder via the Storage API before calling
`delete_my_account`.

### Verify it worked (SQL Editor)

```sql
-- new columns (expect 5 studio + 4 booking rows)
select table_name, column_name from information_schema.columns
where table_schema = 'public'
  and column_name in ('pincode','maps_url','latitude','longitude',
                      'weekly_off','cancel_reason','cancel_note',
                      'cancelled_by','cancelled_at')
order by table_name, column_name;

-- new RPCs (expect 5 rows)
select proname from pg_proc
where pronamespace = 'public'::regnamespace
  and proname in ('partner_cancel_booking','delete_my_account',
                  'admin_delete_studio','admin_update_studio',
                  'studio_gallery_urls_ok');

-- bucket (expect public = true, file_size_limit = 5242880)
select id, public, file_size_limit, allowed_mime_types
from storage.buckets where id = 'studio-photos';

-- direct booking updates blocked (expect 0 rows)
select * from information_schema.column_privileges
where table_schema = 'public' and table_name = 'bookings'
  and privilege_type = 'UPDATE' and grantee = 'authenticated';

-- suspended allowed + booking FKs keep history
select pg_get_constraintdef(oid) from pg_constraint
where conrelid in ('public.studios'::regclass,
                   'public.bookings'::regclass)
  and (conname = 'studios_status_check' or contype = 'f');
```

Then smoke-test on the sites: set a studio's weekly-off to
tomorrow's weekday and try booking tomorrow (should refuse),
upload a photo as a partner, cancel a test booking as the
partner (customer side should show the reason), and suspend +
re-approve a demo studio as admin.

### Rollback note

There is no down-migration; prefer fixing forward (the file is
re-runnable). If a rollback is ever truly needed: export the
`studios`/`bookings` tables first, set any `suspended` studios
back to `approved`/`rejected` before restoring the old status
check, and know that dropping the new columns loses location
data and cancellation reasons. The `studio-photos` bucket and
uploaded photos can simply be left in place (or deleted in
Dashboard → Storage). Deleted accounts/studios cannot be
restored from SQL — that part is permanent by design.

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

## Customer verification + anti-fake migrations

Run in this order in the Supabase SQL Editor (each file is
idempotent; re-running an older file means re-running every
later file after it, in order):

1. `schema.sql`
2. `partner-admin-upgrade.sql`
3. `customer-verification.sql` — Google-login booking, verified
   email, unique + 30-day-locked mobile, 2 upcoming / 3 per day
   limits, no-show marking + 30-day block, admin unblock,
   "New customer" flag on first booking from a <24h account.
4. `security-hardening-2.sql` — full loophole audit fixes:
   signup mobile-squatting, legacy lookup brute-force throttle,
   max 3 studios/account, partner cancel limit per account,
   reviews need a completed booking, storage listing closed +
   upload cap, tighter grants, field length/format limits.
5. `slot-availability.sql` — "Sold" slots visible before booking:
   `booked_slots()` also returns `duration_min` (long services
   block overlapping times), plus one-call
   `slot_availability(p_date)` for studio cards + detail
   "Today's slots". Returns only studio/slot/barber/duration —
   never customer name/mobile. Run this BEFORE pushing the
   frontend that shows Sold slots (frontend falls back to the
   per-studio RPC if it is missing, so order is not fatal).
6. `reviews-rating.sql` — review after Complete: customers
   review a studio from My Bookings once the partner marks the
   booking completed (1–5 stars + optional text, one review
   per customer per studio, via `submit_review()` RPC; direct
   review inserts revoked). Studio `rating`/`review_count`
   recompute automatically; seeded demo numbers are snapshotted
   once into `rating_base`/`rating_base_count` as a weighted
   base (real partner studios start 0/0 = 100% real reviews).
   Run BEFORE pushing the review frontend (frontend falls back
   to RLS-guarded direct insert if the RPC is missing).
7. `multi-service-booking.sql` — one booking, many services
   (Cut + Trim + Massage): `booking_services` snapshot table,
   `bookings.total_duration_min` / `service_names`, and
   `create_booking_multi()` (1–5 distinct active services of
   the same studio; price + duration summed server-side; the
   barber is blocked for the total duration, so the next slot
   starts only after the end time). The old `create_booking()`
   delegates to it, and `booked_slots()` /
   `slot_availability()` return the total duration. Run BEFORE
   pushing the multi-service frontend (frontend falls back to
   single-service booking with a friendly message if missing).

8. `security-hardening-3.sql` — contact privacy (no direct
   contact outside the app): partners see the booker's name
   only (never the customer mobile), customers never see the
   studio phone/WhatsApp, admin keeps full details. Booking /
   studio reads move to role-scoped RPCs
   (`partner_my_bookings`, `admin_all_bookings`,
   `customer_my_bookings`, `partner_my_studios`,
   `admin_all_studios`, `my_reviews`) and the sensitive
   columns (`bookings.customer_mobile/customer_id`,
   `studios.phone/whatsapp/owner_id/owner_name`,
   `reviews.customer_id`) are revoked from direct table
   reads. Partner cancel / complete RPCs no longer return the
   full booking row. In-app communication instead: customer
   note at booking (`p_note`), partner completion message,
   cancel reason/note in My Bookings; phone numbers / contact
   links in free text are blocked server-side
   (`contact_info_not_allowed`). Run BEFORE pushing the
   matching frontend (frontend falls back to old queries with
   numbers stripped in the browser if missing, but privacy is
   only enforced once this migration has run).
9. `mudizo-rebrand.sql` — Mudizo rebrand: new booking codes
   start `MDZ-` instead of `HGS-` (old codes keep working,
   lookup is by exact code), demo flagship studio renamed to
   "Race Course Grooming Co.", demo text updated to Mudizo.
   Idempotent. Run BEFORE pushing the Mudizo frontend.
10. `feedback.sql` — customer feedback (separate from studio
   reviews): locked `feedback` table (no direct anon/
   authenticated reads or writes), `submit_feedback()` for
   logged-in customers and guests (category, 5–1000 char
   message, optional app stars, optional booking code,
   optional guest name/mobile; contact info blocked; max
   5/day per account/mobile/message), `my_feedback()` (own
   feedback + status + admin reply), admin-only
   `admin_feedback()` list and
   `admin_set_feedback_status(id, new|seen|resolved, reply)`.
   Idempotent. Run BEFORE pushing the
   feedback frontend (the form/admin tab show a friendly
   "not live yet" message until it has run).

11. `features-batch-1.sql` — favourites (`toggle_favourite` /
   `my_favourites`, locked table), book-for-family
   (`bookings.booked_for_name`, optional
   `p_booked_for_name` on `create_booking_multi`), studio
   holidays (locked `studio_holidays`; partner set/remove,
   public range read for approved studios, booking blocked
   with `studio_holiday`), partner review replies
   (`partner_my_reviews` / `reply_to_review`, reply shown to
   customers), admin daily report + top studios
   (`admin_daily_report(date)`, `admin_top_studios(days)`,
   admin only). Booking read RPCs also return
   `booked_for_name` (customer RPC adds `service_ids` for
   Book again). Idempotent. Run BEFORE pushing the matching
   frontend (features show friendly "not live yet" messages
   until it has run).

12. `features-batch-2.sql` — slot waitlist (locked
    `slot_waitlist`; `join_waitlist` / `my_waitlist` /
    `cancel_waitlist` / `claim_waitlist`; cancellations promote
    the first in queue to "notified" with a 30-minute in-app
    claim window — no push server), partner walk-in entry
    (`partner_add_walk_in`, `bookings.is_walk_in`; blocks the
    slot like a normal booking, no customer mobile; walk-ins
    can be completed/cancelled any time today and never count
    towards the partner cancel limit or no-show blocking),
    partner customer list (`partner_customer_list`, names +
    visit history, never mobile). Booking read RPCs also
    return `is_walk_in`. Idempotent. Run BEFORE pushing the
    matching frontend.

13. `data-polish.sql` — safe demo-data fixes from the
   2027-01-01 audit: Gentleman's Den weekly_off='tuesday'
   (label said Tue closed but it was bookable), Classic Cuts
   hours label made consistent with real open/close, pincode
   backfilled from address, area-centroid lat/lng for seeded
   demo studios (Near-me), starting_price = cheapest active
   service, rating_base consistency. Idempotent; does not
   delete/rename/hide any shop. Run BEFORE pushing the polish
   frontend.
14. `audit-improvements.sql` — customer reschedule booking
   (`reschedule_booking`: own confirmed future booking only,
   max 3 changes, same overlap/weekly-off/holiday/hours rules
   as creation, old slot promotes the waiting list, same MDZ
   code) + `bookings.reschedule_count`, and
   `customer_my_bookings()` also returns `reschedule_count`.
   Idempotent. Run BEFORE pushing the audit frontend.

15. `prelaunch-improvements.sql` — report-a-studio
   (`report_studio`, lands in admin Feedback with
   `feedback.studio_id` context), review moderation
   (`reviews.is_hidden`; hidden reviews excluded from public
   reads, partner list and rating recompute;
   `admin_reviews` / `admin_set_review_hidden`), admin
   customer management (`admin_customers` list/search,
   `admin_block_customer`; existing unblock reverses it), and
   a basic admin audit log (locked `admin_audit_log`, filled
   by triggers on admin studio-status/remove, customer
   block/unblock, feedback status and review hide/restore;
   `admin_audit_entries` admin-only). Instant booking is
   unchanged — no partner accept/reject step. Idempotent.
   Run BEFORE pushing the matching frontend.

16. `admin-roles.sql` — super admin + admin access control:
   Hari (hariprasanthx7@gmail.com) becomes `super_admin`;
   `is_admin()` covers admin + super admin so all existing
   admin RPCs keep working for both. Only the super admin can
   give/remove admin access (`admin_set_role` by email; the
   person must already have an account; studio owners cannot
   become admin). Admin/super accounts cannot own a studio
   (studio creation blocked server-side; existing studios are
   NOT deleted). Studio delete: a normal admin creates a
   delete REQUEST (`admin_request_studio_delete`, one pending
   per studio, studio stays live); only the super admin
   approves (studio removed, future bookings cancelled) or
   rejects (`super_admin_decide_delete_request`), or deletes
   directly. All role/delete actions are audit-logged.
   Idempotent. Run BEFORE pushing the matching frontend.
17. `fix-active-booking-limit.sql` — expired earlier-today
   confirmed bookings no longer count toward max 2 upcoming.
18. `launch-quick-block.sql` — partner 1-tap walk-in quick
   block (`partner_quick_block`, 30/60 min, authenticated
   owner/admin only).
19. `fix-booking-limit-race.sql` — per-account advisory lock
   before the active/daily booking-limit counts, so parallel
   booking calls cannot race past the anti-fake limits.
   Idempotent; run after 18.
20. `delete-guard.sql` — a studio with any booking history
   cannot be admin-deleted (`studio_has_bookings`); use
   Suspend instead. Idempotent; run after `admin-roles.sql`.
   (Later feature migrations after 19 are documented in
   their own file headers.)
21. `partner-waitlist-alerts.sql` — partner slot-opened
    prompt; returns no customer name/mobile/id. Idempotent;
    run after `delete-guard.sql`, before matching frontend.

Deploy order: run migrations 3 and 4 first, then push the
frontend. The mobile number itself is **not OTP-verified**
(needs a paid SMS/WhatsApp provider — future); Google identity
+ the limits/no-show block make fake bookings hard, not
impossible. Verify after running: guest booking via API fails,
booking with a different mobile fails, partner dashboard shows
"⏰ Complete panna vendiyadhu" with a big ✓ Complete button
on time-passed bookings, admin shows blocked
customers with Unblock.

## Phase 3 (not built yet)

- Mobile OTP login (SMS provider + cost per message)
- WhatsApp/SMS booking confirmations
- Online payments (UPI advance via Razorpay + KYC), commission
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
