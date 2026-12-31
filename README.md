# Hari Grooming Studio — Multi-Shop Booking Platform (Phase 1)

Hari's grooming platform, split into **two separate sites** like Zomato and
Zomato Partner:

| Site | Folder | Who it's for |
|---|---|---|
| **Customer** | `customer/` | Customers only — discover studios, book slots, My Bookings |
| **Partner** | `partner/` | Studio owners + Hari (admin) — login, dashboard, approvals |

Each folder is a complete static site: `index.html`, `style.css`, `script.js`,
`logo.svg`. Open either `index.html` in a browser — no build step. Hosted on
one domain as `/customer/` and `/partner/`, the two sites share data through
the same-origin `localStorage` keys below, so the full loop works:
partner registers → admin approves → studio appears on the customer site →
customer books → booking shows in the partner dashboard.

The customer site's only mention of partners is one discreet footer link
("Are you a studio owner? Partner site →" → `../partner/`). The partner site
has no customer booking flow; its footer links back to `../customer/`.

## Customer site (`customer/`)
- Header: logo + HARI GROOMING STUDIO; nav = **Studios, My Bookings** only
- Hero search + area chips; studio listing with rating/price/open-now
  filters and sorting (updates in place, page never jumps)
- Studio detail: services, barbers, reviews, address, hours, WhatsApp/Directions
- Animated booking sheet (fixed overlay, steps slide in place):
  service → barber → date/time → **name + mobile only** → confirmed with
  booking ID. Name/mobile remembered for one-tap repeat booking
- My Bookings with cancel (frees the slot) and book again

## Partner site (`partner/`)
- Branding: same logo + "HARI GROOMING STUDIO — PARTNER", gold header accent
- Landing with tabs: **Partner login** (demo — any 10-digit mobile opens the
  demo partner dashboard) and **Register your studio** (owner, mobile,
  studio, area, address, starting price → pending admin approval)
- **Partner dashboard**: studio card with Live status, open/closed toggle
  (customer site immediately shows Closed/Open), today's + upcoming
  bookings (seeded demo bookings + real customer bookings), stats
  (today's bookings, total upcoming, earnings estimate), service price
  editing (new prices go live on the customer site)
- **Admin** (separate tab): pending applications approve/reject (approved
  studios appear on the customer site), all-studios list, recent bookings,
  counts. Two demo applications are seeded (PK Hair Lounge, Rizwan Royal
  Salon) so approval can be tried right away
- Logout returns to the partner landing; views switch in place with animation

## Shared data (localStorage, same origin)
| Key | Written by | Read by | Contents |
|---|---|---|---|
| `hgp_bookings` | Customer (book/cancel), Partner (demo seeds) | Both | All bookings; partner demo seeds are flagged `demo:true` and hidden from customer My Bookings |
| `hgp_approved_studios` | Partner admin (approve) | Both | Studios approved by admin, shown in customer listing |
| `hgp_studio_overrides` | Partner dashboard | Both | Per-studio service price edits + manual open/closed |
| `hgp_applications` | Partner (register) | Partner admin | Studio applications (pending/approved/rejected) |
| `hgp_customer` | Customer | Customer | Remembered name + mobile for one-tap booking |
| `hgp_partner_session` | Partner | Partner | Demo login session |
| `hgp_seeded_v1`, `hgp_partner_seeded_v1` | Partner | Partner | One-time demo seeding flags |

The 8 demo studios (Coimbatore areas) are duplicated in both `script.js`
files with **identical IDs/names** so shared bookings and approvals line up.
Demo phone `+91 98765 43210` and Unsplash photos are placeholders; Hari will
provide real details.

## Design rules (Hari's feedback — keep these)
- Simple and neat; only needed data from customers (name + mobile)
- Booking steps animate **in the same place** — page never jumps up/down
- Correct colours: charcoal header/hero/footer, warm off-white page, white
  cards, gold only for primary actions/highlights, green open/available,
  red closed/booked/errors. `prefers-reduced-motion` respected
- `[hidden]{display:none !important}` in both stylesheets (the big QA bug —
  without it, overlays/menus show on page load)

## QA
Both sites tested end-to-end with jsdom (real clicks/typing, shared storage
passed between sites): customer search/filter, full booking, cancel;
partner login, dashboard, price edit + close toggle reflected on customer
site; register → admin approve → studio in customer listing; reject;
logout/session. **60 checks, all passing, zero JS errors.**

## Phase 2 — making it real
1. **Backend + database** (e.g. Supabase free tier) replaces localStorage
   and the duplicated demo data: studios, services, barbers, bookings,
   applications tables; store functions in each `script.js` are the seam.
2. **Real login**: customer mobile OTP; partner OTP (own studio only);
   admin login for Hari.
3. **Server slot locking** so two customers can't book the same chair.
4. **Notifications**: WhatsApp/SMS confirmations and reminders.
5. **Payments**: optional UPI advance + partner commission/earnings.
6. **Publishing**: GitHub repo update + hosting (GitHub Pages/Vercel) with
   `/customer/` and `/partner/` paths (or subdomains later) + custom domain.

## Installable apps (PWA)

Customer and Partner are separate installable PWAs (own manifest, icons,
service worker per folder).

- **Android (Chrome):** open the customer or partner link → tap
  **Install app** banner, or browser menu (⋮) → **Install app / Add to
  Home screen**. Each installs as its own app icon.
- **iPhone (Safari):** open the link → **Share** → **Add to Home
  Screen** → Add.
- Installed apps open full-screen (standalone), shell is cached for fast
  offline open; live booking/dashboard data always comes from the network.
