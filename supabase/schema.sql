-- ============================================================
-- HARI GROOMING STUDIO — Supabase backend schema (Phase 2)
-- ============================================================
-- What is this file?
--   The full database design for the grooming platform: tables,
--   security rules (RLS), safe booking functions, and demo seed data
--   matching the live customer/partner sites.
--
-- How to use it:
--   1. Create a free project at supabase.com
--   2. Open SQL Editor -> New query -> paste this whole file -> Run
--   3. It is safe to run again: tables use "if not exists", policies
--      are dropped and recreated, seed rows use "on conflict do nothing".
--
-- Key ideas (simple version):
--   * profiles  = one row per logged-in user, with a role
--                 (customer / partner / admin). Hari = admin.
--   * studios   = every grooming shop. New partner shops start as
--                 status='pending'; only Hari (admin) can approve.
--   * bookings  = one row per appointment. A special unique index
--                 makes double-booking the same barber+slot impossible,
--                 even if two customers tap Confirm at the same second.
--   * RLS       = Row Level Security. Rules in the database itself
--                 decide who can see/change which rows, so the
--                 publishable (anon) key in the website is safe.
-- ============================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- 1. TABLES
-- ------------------------------------------------------------

-- One row per auth user. Created automatically by a trigger below
-- when someone signs up. Role starts as 'customer'; Hari manually
-- promotes himself to 'admin' once (see supabase/README.md).
create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  role       text not null default 'customer'
             check (role in ('customer', 'partner', 'admin')),
  name       text,
  mobile     text check (mobile is null or mobile ~ '^[6-9][0-9]{9}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Every grooming studio. slug keeps the old demo ids from the site
-- ('hari-flagship', 'royal-cuts', ...) so migration stays easy.
-- owner_id is null for seeded demo studios (no real owner yet).
-- owner_name keeps the applicant name for pending applications.
-- is_open is the partner's manual open/closed toggle; opening hours
-- are open_time/close_time. starting_price is stored for fast listing
-- and kept correct by a trigger when service prices change.
create table if not exists public.studios (
  id             uuid primary key default gen_random_uuid(),
  slug           text unique,
  owner_id       uuid references public.profiles (id) on delete set null,
  owner_name     text,
  name           text not null check (char_length(name) >= 3),
  area           text not null,
  city           text not null default 'Coimbatore',
  address        text not null,
  phone          text,
  whatsapp       text,
  image_url      text,
  gallery_urls   text[] not null default '{}',
  about          text,
  tags           text[] not null default '{}',
  rating         numeric(2,1) not null default 0 check (rating between 0 and 5),
  review_count   integer not null default 0 check (review_count >= 0),
  distance_km    numeric(5,1),
  offer_text     text,
  open_time      time not null default '10:00',
  close_time     time not null default '21:00',
  hours_label    text,
  is_open        boolean not null default true,
  status         text not null default 'pending'
                 check (status in ('pending', 'approved', 'rejected')),
  starting_price integer check (starting_price is null or starting_price >= 0),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (close_time > open_time)
);

-- Services are per studio (same haircut, different price per shop),
-- exactly like the current site. slug = old catalog id ('classic'...).
create table if not exists public.services (
  id           uuid primary key default gen_random_uuid(),
  studio_id    uuid not null references public.studios (id) on delete cascade,
  slug         text,
  name         text not null,
  description  text,
  price        integer not null check (price >= 0),
  duration_min integer not null default 30 check (duration_min > 0),
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  unique (studio_id, slug)
);

create table if not exists public.barbers (
  id               uuid primary key default gen_random_uuid(),
  studio_id        uuid not null references public.studios (id) on delete cascade,
  slug             text,
  name             text not null,
  role             text,
  experience_label text,
  rating           numeric(2,1) not null default 0 check (rating between 0 and 5),
  image_url        text,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  unique (studio_id, slug)
);

-- One appointment. customer_id is null for guest bookings
-- (name + mobile only, like Hari wants). barber_id null in the
-- request means "any barber" — create_booking() below picks a real
-- free barber and stores that barber here, so the unique index can
-- protect every slot. Price is copied at booking time so later
-- price edits never change old bookings.
create table if not exists public.bookings (
  id              uuid primary key default gen_random_uuid(),
  booking_code    text not null unique,
  studio_id       uuid not null references public.studios (id) on delete restrict,
  service_id      uuid not null references public.services (id) on delete restrict,
  barber_id       uuid references public.barbers (id) on delete set null,
  customer_id     uuid references public.profiles (id) on delete set null,
  customer_name   text not null check (char_length(customer_name) >= 2),
  customer_mobile text not null check (customer_mobile ~ '^[6-9][0-9]{9}$'),
  booking_date    date not null,
  slot_time       time not null,
  price           integer not null check (price >= 0),
  status          text not null default 'confirmed'
                  check (status in ('confirmed', 'cancelled', 'completed')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- THE double-booking guard: one confirmed booking per barber per slot.
-- Cancelled bookings do not block the slot (partial index).
create unique index if not exists bookings_no_double_booking
  on public.bookings (studio_id, barber_id, booking_date, slot_time)
  where status = 'confirmed' and barber_id is not null;

create index if not exists bookings_studio_date_idx
  on public.bookings (studio_id, booking_date);
create index if not exists bookings_customer_idx
  on public.bookings (customer_id);
create index if not exists studios_status_area_idx
  on public.studios (status, area);

create table if not exists public.reviews (
  id            uuid primary key default gen_random_uuid(),
  studio_id     uuid not null references public.studios (id) on delete cascade,
  customer_id   uuid references public.profiles (id) on delete set null,
  customer_name text not null,
  rating        integer not null check (rating between 1 and 5),
  review_text   text,
  created_at    timestamptz not null default now(),
  unique (studio_id, customer_name, review_text)
);

-- ------------------------------------------------------------
-- 2. SMALL HELPER FUNCTIONS + TRIGGERS
-- ------------------------------------------------------------

-- Keep updated_at fresh on every update.
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
drop trigger if exists studios_touch on public.studios;
create trigger studios_touch before update on public.studios
  for each row execute function public.touch_updated_at();
drop trigger if exists bookings_touch on public.bookings;
create trigger bookings_touch before update on public.bookings
  for each row execute function public.touch_updated_at();

-- When a user signs up in Supabase Auth, create their profile row.
-- security definer = runs with owner rights, so RLS cannot block it.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, name, mobile)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)),
    -- Only keep the mobile if it is a valid Indian number, so a bad
    -- value can never break sign-up itself.
    case when new.raw_user_meta_data ->> 'mobile' ~ '^[6-9][0-9]{9}$'
         then new.raw_user_meta_data ->> 'mobile' end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Role of the currently logged-in user (null when guest).
-- security definer avoids RLS recursion when policies check profiles.
create or replace function public.my_role()
returns text language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid();
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'admin', false);
$$;

-- Does the logged-in partner own this studio?
create or replace function public.owns_studio(p_studio_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.studios
    where id = p_studio_id and owner_id = auth.uid()
  );
$$;

-- Keep studios.starting_price = cheapest active service price.
create or replace function public.refresh_starting_price()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_studio_id uuid := coalesce(new.studio_id, old.studio_id);
begin
  update public.studios s
  set starting_price = (
    select min(price) from public.services
    where studio_id = v_studio_id and is_active
  )
  where s.id = v_studio_id;
  return coalesce(new, old);
end;
$$;

drop trigger if exists services_starting_price on public.services;
create trigger services_starting_price
  after insert or update or delete on public.services
  for each row execute function public.refresh_starting_price();

-- ------------------------------------------------------------
-- 3. BOOKING FUNCTIONS (the safe public entry points)
-- ------------------------------------------------------------
-- Why functions instead of direct inserts from the website?
-- Guests book with only name + mobile (no login). If guests could
-- insert/read bookings directly, anyone could read everyone's mobile
-- numbers. So: guests call these functions; the functions check
-- everything and only ever return the caller's own booking.
-- Logged-in customers can also use the normal table policies below.

-- Which slots are already taken? Returns times + barber only,
-- never customer names/numbers. The site greys these slots out.
create or replace function public.booked_slots(p_studio_id uuid, p_date date)
returns table (slot_time time, barber_id uuid)
language sql stable security definer set search_path = public as $$
  select b.slot_time, b.barber_id
  from public.bookings b
  where b.studio_id = p_studio_id
    and b.booking_date = p_date
    and b.status = 'confirmed';
$$;

-- Create a booking (guest or logged-in).
-- "Any barber": pass p_barber_id = null. We pick the free barber
-- with the fewest bookings that day and store that real barber, so
-- the unique index still prevents double-booking. If every barber
-- is busy at that slot, we raise 'slot_full'.
create or replace function public.create_booking(
  p_studio_id  uuid,
  p_service_id uuid,
  p_barber_id  uuid,
  p_date       date,
  p_slot       time,
  p_name       text,
  p_mobile     text
)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare
  v_studio  public.studios;
  v_service public.services;
  v_barber  uuid := p_barber_id;
  v_today   date := (now() at time zone 'Asia/Kolkata')::date;
  v_now     time := (now() at time zone 'Asia/Kolkata')::time;
  v_booking public.bookings;
begin
  if char_length(coalesce(trim(p_name), '')) < 2 then
    raise exception 'invalid_name';
  end if;
  if coalesce(p_mobile, '') !~ '^[6-9][0-9]{9}$' then
    raise exception 'invalid_mobile';
  end if;
  if p_date < v_today or (p_date = v_today and p_slot <= v_now) then
    raise exception 'slot_in_past';
  end if;

  select * into v_studio from public.studios where id = p_studio_id;
  if not found or v_studio.status <> 'approved' or not v_studio.is_open then
    raise exception 'studio_not_bookable';
  end if;
  if p_slot < v_studio.open_time or p_slot >= v_studio.close_time then
    raise exception 'slot_outside_hours';
  end if;

  select * into v_service from public.services
  where id = p_service_id and studio_id = p_studio_id and is_active;
  if not found then
    raise exception 'service_not_found';
  end if;

  if v_barber is null then
    -- Any barber: choose a free one, least busy that day first.
    select b.id into v_barber
    from public.barbers b
    where b.studio_id = p_studio_id and b.is_active
      and not exists (
        select 1 from public.bookings bk
        where bk.barber_id = b.id and bk.booking_date = p_date
          and bk.slot_time = p_slot and bk.status = 'confirmed'
      )
    order by (
      select count(*) from public.bookings bk2
      where bk2.barber_id = b.id and bk2.booking_date = p_date
        and bk2.status = 'confirmed'
    ), b.created_at
    limit 1;
    if v_barber is null then
      raise exception 'slot_full';
    end if;
  else
    if not exists (
      select 1 from public.barbers
      where id = v_barber and studio_id = p_studio_id and is_active
    ) then
      raise exception 'barber_not_found';
    end if;
  end if;

  insert into public.bookings (
    booking_code, studio_id, service_id, barber_id, customer_id,
    customer_name, customer_mobile, booking_date, slot_time, price
  ) values (
    'HGS-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8)),
    p_studio_id, p_service_id, v_barber, auth.uid(),
    trim(p_name), p_mobile, p_date, p_slot, v_service.price
  )
  returning * into v_booking;

  return v_booking;
exception
  when unique_violation then
    raise exception 'slot_full';
end;
$$;

-- Guest "my booking" lookup: booking code + mobile must both match,
-- so nobody can browse other people's bookings.
create or replace function public.get_my_booking(p_code text, p_mobile text)
returns public.bookings
language sql stable security definer set search_path = public as $$
  select * from public.bookings
  where booking_code = upper(trim(p_code))
    and customer_mobile = p_mobile;
$$;

-- Guest cancel: same code + mobile check. Allowed any time before
-- the slot starts. TODO(Hari): decide a cancellation window later
-- (e.g. free cancel up to 2 hours before) and add it here.
create or replace function public.cancel_my_booking(p_code text, p_mobile text)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare
  v_booking public.bookings;
begin
  update public.bookings
  set status = 'cancelled'
  where booking_code = upper(trim(p_code))
    and customer_mobile = p_mobile
    and status = 'confirmed'
    and (booking_date + slot_time) > (now() at time zone 'Asia/Kolkata')
  returning * into v_booking;
  if not found then
    raise exception 'booking_not_cancellable';
  end if;
  return v_booking;
end;
$$;

-- Admin approval: only Hari (role='admin') can change studio status.
-- A function is used because partners must never update the status
-- column themselves (see column grants in section 4).
create or replace function public.set_studio_status(p_studio_id uuid, p_status text)
returns public.studios
language plpgsql security definer set search_path = public as $$
declare
  v_studio public.studios;
begin
  if not public.is_admin() then
    raise exception 'admin_only';
  end if;
  if p_status not in ('pending', 'approved', 'rejected') then
    raise exception 'invalid_status';
  end if;
  update public.studios set status = p_status
  where id = p_studio_id
  returning * into v_studio;
  if not found then
    raise exception 'studio_not_found';
  end if;
  return v_studio;
end;
$$;

-- ------------------------------------------------------------
-- 4. ROW LEVEL SECURITY (who can see/change what)
-- ------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.studios  enable row level security;
alter table public.services enable row level security;
alter table public.barbers  enable row level security;
alter table public.bookings enable row level security;
alter table public.reviews  enable row level security;

-- Table-level grants first (RLS below then filters the rows).
-- anon = guest visitor, authenticated = logged-in user.
grant select on public.studios, public.services, public.barbers, public.reviews
  to anon, authenticated;
grant select, insert, update, delete
  on public.profiles, public.studios, public.services, public.barbers,
     public.bookings, public.reviews
  to authenticated;
-- Extra safety: users can never edit their own role, and partners
-- can never edit approval status / rating of their studio.
revoke update on public.profiles from authenticated;
grant update (name, mobile) on public.profiles to authenticated;
revoke update on public.studios from authenticated;
grant update (name, area, city, address, phone, whatsapp, image_url,
              gallery_urls, about, tags, offer_text, open_time,
              close_time, hours_label, is_open)
  on public.studios to authenticated;
revoke update on public.bookings from authenticated;
grant update (status) on public.bookings to authenticated;

grant execute on function public.booked_slots(uuid, date) to anon, authenticated;
grant execute on function public.create_booking(uuid, uuid, uuid, date, time, text, text)
  to anon, authenticated;
grant execute on function public.get_my_booking(text, text) to anon, authenticated;
grant execute on function public.cancel_my_booking(text, text) to anon, authenticated;
grant execute on function public.set_studio_status(uuid, text) to authenticated;

-- profiles: see/edit only yourself; admin sees everyone.
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_admin());
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

-- studios: public sees approved only; partner sees own (any status);
-- admin sees all. Partner can apply (insert own studio as pending,
-- with no fake rating). Admin approves/rejects (update status —
-- note the column grant above blocks partners from that column,
-- admin uses the service role / SQL editor, or grant it in README step).
drop policy if exists studios_select_public on public.studios;
create policy studios_select_public on public.studios
  for select to anon, authenticated
  using (status = 'approved' or owner_id = auth.uid() or public.is_admin());
drop policy if exists studios_insert_partner on public.studios;
create policy studios_insert_partner on public.studios
  for insert to authenticated
  with check (
    (owner_id = auth.uid() and status = 'pending'
     and rating = 0 and review_count = 0)
    or public.is_admin()
  );
drop policy if exists studios_update_own on public.studios;
create policy studios_update_own on public.studios
  for update to authenticated
  using (owner_id = auth.uid() or public.is_admin())
  with check (owner_id = auth.uid() or public.is_admin());
drop policy if exists studios_delete_admin on public.studios;
create policy studios_delete_admin on public.studios
  for delete to authenticated
  using (public.is_admin());

-- services / barbers: public reads active rows of approved studios;
-- partner manages rows of own studio; admin manages all.
drop policy if exists services_select_public on public.services;
create policy services_select_public on public.services
  for select to anon, authenticated
  using (
    (is_active and exists (
      select 1 from public.studios s
      where s.id = studio_id and s.status = 'approved'))
    or public.owns_studio(studio_id) or public.is_admin()
  );
drop policy if exists services_write_own on public.services;
create policy services_write_own on public.services
  for all to authenticated
  using (public.owns_studio(studio_id) or public.is_admin())
  with check (public.owns_studio(studio_id) or public.is_admin());

drop policy if exists barbers_select_public on public.barbers;
create policy barbers_select_public on public.barbers
  for select to anon, authenticated
  using (
    (is_active and exists (
      select 1 from public.studios s
      where s.id = studio_id and s.status = 'approved'))
    or public.owns_studio(studio_id) or public.is_admin()
  );
drop policy if exists barbers_write_own on public.barbers;
create policy barbers_write_own on public.barbers
  for all to authenticated
  using (public.owns_studio(studio_id) or public.is_admin())
  with check (public.owns_studio(studio_id) or public.is_admin());

-- bookings: NO public read (mobile numbers are private).
-- Customer reads/cancels own; partner reads/updates own studio's;
-- admin all. Guests use the functions in section 3 instead.
drop policy if exists bookings_select_own on public.bookings;
create policy bookings_select_own on public.bookings
  for select to authenticated
  using (
    customer_id = auth.uid()
    or public.owns_studio(studio_id)
    or public.is_admin()
  );
drop policy if exists bookings_insert_customer on public.bookings;
create policy bookings_insert_customer on public.bookings
  for insert to authenticated
  with check (customer_id = auth.uid() or public.is_admin());
drop policy if exists bookings_update_own on public.bookings;
create policy bookings_update_own on public.bookings
  for update to authenticated
  using (
    customer_id = auth.uid()
    or public.owns_studio(studio_id)
    or public.is_admin()
  )
  with check (
    customer_id = auth.uid()
    or public.owns_studio(studio_id)
    or public.is_admin()
  );

-- reviews: public reads reviews of approved studios;
-- logged-in customers can add their own review.
drop policy if exists reviews_select_public on public.reviews;
create policy reviews_select_public on public.reviews
  for select to anon, authenticated
  using (
    exists (select 1 from public.studios s
            where s.id = studio_id and s.status = 'approved')
    or public.is_admin()
  );
drop policy if exists reviews_insert_customer on public.reviews;
create policy reviews_insert_customer on public.reviews
  for insert to authenticated
  with check (customer_id = auth.uid() or public.is_admin());

-- ------------------------------------------------------------
-- 5. SEED DATA (demo studios from the live site)
-- ------------------------------------------------------------
-- 8 approved demo studios (same names/prices as the live site).
insert into public.studios (slug, name, area, city, address, phone, whatsapp, image_url, gallery_urls, about, tags, rating, review_count, distance_km, offer_text, open_time, close_time, hours_label, is_open, status, starting_price) values
  ('hari-flagship', 'Hari Grooming Studio', 'Race Course', 'Coimbatore', '45, Race Course Road, Near Brookefields Mall, Coimbatore 641018', '+91 98765 43210', '+91 98765 43210', 'https://images.unsplash.com/photo-1622286342621-4bd786c2447c?q=80&w=900&auto=format&fit=crop', array['https://images.unsplash.com/photo-1503951914875-452162b0f3f1?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1599351431202-1e0f0137899a?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=700&auto=format&fit=crop']::text[], 'Our flagship premium grooming lounge — precision cuts, classic hot-towel shaves and modern styling with old-school craftsmanship.', array['Premium','Skin fade','Hot towel shave']::text[], 4.9, 1284, 1.2, '20% OFF first booking', '10:00', '21:00', '10 AM – 9 PM · All days', true, 'approved', 150),
  ('royal-cuts', 'Royal Cuts Studio', 'RS Puram', 'Coimbatore', '12, DB Road, RS Puram, Coimbatore 641002', '+91 98765 43210', '+91 98765 43210', 'https://images.unsplash.com/photo-1585747860715-2ba37e788b70?q=80&w=900&auto=format&fit=crop', array['https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1596728325488-58c87691e9af?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1503951914875-452162b0f3f1?q=80&w=700&auto=format&fit=crop']::text[], 'A neighbourhood favourite in RS Puram for sharp cuts, beard design and hair colour, with a relaxed premium vibe.', array['Hair colour','Beard design','Family friendly']::text[], 4.8, 862, 2.4, 'Flat ₹100 OFF above ₹499', '09:00', '21:00', '9 AM – 9 PM · All days', true, 'approved', 130),
  ('fade-factory', 'The Fade Factory', 'Peelamedu', 'Coimbatore', '88, Avinashi Road, Peelamedu, Coimbatore 641004', '+91 98765 43210', '+91 98765 43210', 'https://images.unsplash.com/photo-1503951914875-452162b0f3f1?q=80&w=900&auto=format&fit=crop', array['https://images.unsplash.com/photo-1622286342621-4bd786c2447c?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1599351431202-1e0f0137899a?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=700&auto=format&fit=crop']::text[], 'Fade specialists loved by students and young professionals. Trendy cuts, quick service, honest prices.', array['Skin fade','Trending styles','Student friendly']::text[], 4.7, 640, 3.8, 'Student offer 15% OFF', '10:00', '22:00', '10 AM – 10 PM · All days', true, 'approved', 120),
  ('gentlemans-den', 'Gentleman''s Den', 'Saibaba Colony', 'Coimbatore', '5, NSR Road, Saibaba Colony, Coimbatore 641011', '+91 98765 43210', '+91 98765 43210', 'https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=900&auto=format&fit=crop', array['https://images.unsplash.com/photo-1585747860715-2ba37e788b70?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1622286342621-4bd786c2447c?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1596728325488-58c87691e9af?q=80&w=700&auto=format&fit=crop']::text[], 'A calm, classic barbershop experience — hot towel rituals, straight-razor shaves and unhurried craftsmanship.', array['Premium','Hot towel shave','Quiet & calm']::text[], 4.9, 431, 4.5, 'Free head massage on Royal', '10:00', '20:00', '10 AM – 8 PM · Tue closed', true, 'approved', 200),
  ('urban-edge', 'Urban Edge Grooming', 'Gandhipuram', 'Coimbatore', '210, Cross Cut Road, Gandhipuram, Coimbatore 641012', '+91 98765 43210', '+91 98765 43210', 'https://images.unsplash.com/photo-1599351431202-1e0f0137899a?q=80&w=900&auto=format&fit=crop', array['https://images.unsplash.com/photo-1503951914875-452162b0f3f1?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1585747860715-2ba37e788b70?q=80&w=700&auto=format&fit=crop']::text[], 'Fast, affordable, reliable grooming in the heart of Gandhipuram. In and out in 30 minutes, looking sharp.', array['Budget friendly','Quick service','Walk-ins']::text[], 4.6, 918, 2.9, 'Combo from ₹299', '09:00', '22:00', '9 AM – 10 PM · All days', true, 'approved', 100),
  ('style-studio-9', 'Style Studio 9', 'Saravanampatti', 'Coimbatore', '14, Sathy Road, Saravanampatti, Coimbatore 641035', '+91 98765 43210', '+91 98765 43210', 'https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=900&auto=format&fit=crop', array['https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1599351431202-1e0f0137899a?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1622286342621-4bd786c2447c?q=80&w=700&auto=format&fit=crop']::text[], 'Modern unisex-style grooming near the IT corridor — hair spa, facials and styling for busy professionals.', array['Facial','Hair spa','IT corridor']::text[], 4.7, 356, 6.1, '20% OFF facial', '10:00', '21:00', '10 AM – 9 PM · All days', true, 'approved', 140),
  ('classic-cuts', 'Classic Cuts', 'Vadavalli', 'Coimbatore', '3, Maruthamalai Road, Vadavalli, Coimbatore 641041', '+91 98765 43210', '+91 98765 43210', 'https://images.unsplash.com/photo-1596728325488-58c87691e9af?q=80&w=900&auto=format&fit=crop', array['https://images.unsplash.com/photo-1585747860715-2ba37e788b70?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1503951914875-452162b0f3f1?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=700&auto=format&fit=crop']::text[], 'A trusted family barbershop in Vadavalli — patient with kids, precise with classic cuts, fair prices always.', array['Family friendly','Kids haircut','Classic cuts']::text[], 4.5, 289, 5.4, 'Kids cut ₹149', '09:00', '20:00', '9 AM – 8 PM · Sun 10 AM – 2 PM', true, 'approved', 110),
  ('sharp-look', 'Sharp Look Studio', 'Singanallur', 'Coimbatore', '67, Trichy Road, Singanallur, Coimbatore 641005', '+91 98765 43210', '+91 98765 43210', 'https://images.unsplash.com/photo-1621605815971-fbc98d665033?q=80&w=900&auto=format&fit=crop', array['https://images.unsplash.com/photo-1599351431202-1e0f0137899a?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=700&auto=format&fit=crop','https://images.unsplash.com/photo-1503951914875-452162b0f3f1?q=80&w=700&auto=format&fit=crop']::text[], 'Beard design and combo specialists on Trichy Road — sharp lines, sharp prices, sharp looks.', array['Beard design','Combo offers','Quick service']::text[], 4.6, 502, 4.9, 'Hair + Beard ₹299', '10:00', '21:00', '10 AM – 9 PM · All days', true, 'approved', 120)
on conflict (slug) do nothing;

-- Services for each demo studio (price is per studio, like the site).
insert into public.services (studio_id, slug, name, description, price, duration_min)
select st.id, v.slug, v.name, v.description, v.price, v.duration_min from (values
  ('hari-flagship', 'classic', 'Classic Haircut', 'Timeless scissor & clipper cut, tailored to your face.', 250, 30),
  ('hari-flagship', 'premium', 'Premium Haircut', 'Precision fade or design cut with wash & styling.', 450, 45),
  ('hari-flagship', 'beard', 'Beard Trim', 'Sharp shaping and line-up with hot towel prep.', 150, 20),
  ('hari-flagship', 'combo', 'Hair + Beard', 'Most popular combo — full haircut and beard grooming.', 350, 45),
  ('hari-flagship', 'styling', 'Hair Styling', 'Wash, blow-dry and styling with premium products.', 200, 25),
  ('hari-flagship', 'massage', 'Head Massage', 'Relaxing scalp massage with warm oils.', 300, 30),
  ('hari-flagship', 'royal', 'Royal Grooming', 'Haircut, beard, hot towel shave, facial & styling.', 799, 75),
  ('royal-cuts', 'classic', 'Classic Haircut', 'Timeless scissor & clipper cut, tailored to your face.', 220, 30),
  ('royal-cuts', 'premium', 'Premium Haircut', 'Precision fade or design cut with wash & styling.', 399, 45),
  ('royal-cuts', 'beard', 'Beard Trim', 'Sharp shaping and line-up with hot towel prep.', 130, 20),
  ('royal-cuts', 'combo', 'Hair + Beard', 'Most popular combo — full haircut and beard grooming.', 320, 45),
  ('royal-cuts', 'colour', 'Hair Colour', 'Global colour or highlights with ammonia-free colour.', 699, 60),
  ('royal-cuts', 'kids', 'Kids Haircut', 'Gentle, patient cuts for ages 12 and under.', 180, 25),
  ('fade-factory', 'classic', 'Classic Haircut', 'Timeless scissor & clipper cut, tailored to your face.', 180, 30),
  ('fade-factory', 'premium', 'Premium Haircut', 'Precision fade or design cut with wash & styling.', 320, 45),
  ('fade-factory', 'beard', 'Beard Trim', 'Sharp shaping and line-up with hot towel prep.', 120, 20),
  ('fade-factory', 'combo', 'Hair + Beard', 'Most popular combo — full haircut and beard grooming.', 280, 45),
  ('fade-factory', 'styling', 'Hair Styling', 'Wash, blow-dry and styling with premium products.', 180, 25),
  ('gentlemans-den', 'classic', 'Classic Haircut', 'Timeless scissor & clipper cut, tailored to your face.', 300, 30),
  ('gentlemans-den', 'premium', 'Premium Haircut', 'Precision fade or design cut with wash & styling.', 500, 45),
  ('gentlemans-den', 'beard', 'Beard Trim', 'Sharp shaping and line-up with hot towel prep.', 200, 20),
  ('gentlemans-den', 'facial', 'Facial & Cleanup', 'Deep cleanse, scrub and glow facial.', 550, 40),
  ('gentlemans-den', 'royal', 'Royal Grooming', 'Haircut, beard, hot towel shave, facial & styling.', 899, 75),
  ('urban-edge', 'classic', 'Classic Haircut', 'Timeless scissor & clipper cut, tailored to your face.', 150, 30),
  ('urban-edge', 'premium', 'Premium Haircut', 'Precision fade or design cut with wash & styling.', 280, 45),
  ('urban-edge', 'beard', 'Beard Trim', 'Sharp shaping and line-up with hot towel prep.', 100, 20),
  ('urban-edge', 'combo', 'Hair + Beard', 'Most popular combo — full haircut and beard grooming.', 230, 45),
  ('urban-edge', 'kids', 'Kids Haircut', 'Gentle, patient cuts for ages 12 and under.', 150, 25),
  ('urban-edge', 'massage', 'Head Massage', 'Relaxing scalp massage with warm oils.', 250, 30),
  ('style-studio-9', 'classic', 'Classic Haircut', 'Timeless scissor & clipper cut, tailored to your face.', 230, 30),
  ('style-studio-9', 'premium', 'Premium Haircut', 'Precision fade or design cut with wash & styling.', 420, 45),
  ('style-studio-9', 'beard', 'Beard Trim', 'Sharp shaping and line-up with hot towel prep.', 140, 20),
  ('style-studio-9', 'facial', 'Facial & Cleanup', 'Deep cleanse, scrub and glow facial.', 499, 40),
  ('style-studio-9', 'colour', 'Hair Colour', 'Global colour or highlights with ammonia-free colour.', 799, 60),
  ('style-studio-9', 'massage', 'Head Massage', 'Relaxing scalp massage with warm oils.', 350, 30),
  ('classic-cuts', 'classic', 'Classic Haircut', 'Timeless scissor & clipper cut, tailored to your face.', 170, 30),
  ('classic-cuts', 'premium', 'Premium Haircut', 'Precision fade or design cut with wash & styling.', 300, 45),
  ('classic-cuts', 'beard', 'Beard Trim', 'Sharp shaping and line-up with hot towel prep.', 110, 20),
  ('classic-cuts', 'combo', 'Hair + Beard', 'Most popular combo — full haircut and beard grooming.', 260, 45),
  ('classic-cuts', 'kids', 'Kids Haircut', 'Gentle, patient cuts for ages 12 and under.', 149, 25),
  ('sharp-look', 'classic', 'Classic Haircut', 'Timeless scissor & clipper cut, tailored to your face.', 190, 30),
  ('sharp-look', 'premium', 'Premium Haircut', 'Precision fade or design cut with wash & styling.', 350, 45),
  ('sharp-look', 'beard', 'Beard Trim', 'Sharp shaping and line-up with hot towel prep.', 120, 20),
  ('sharp-look', 'combo', 'Hair + Beard', 'Most popular combo — full haircut and beard grooming.', 299, 45),
  ('sharp-look', 'styling', 'Hair Styling', 'Wash, blow-dry and styling with premium products.', 170, 25),
  ('sharp-look', 'facial', 'Facial & Cleanup', 'Deep cleanse, scrub and glow facial.', 450, 40)
) as v(studio_slug, slug, name, description, price, duration_min)
join public.studios st on st.slug = v.studio_slug
on conflict (studio_id, slug) do nothing;

-- Barbers for each demo studio.
insert into public.barbers (studio_id, slug, name, role, experience_label, rating, image_url)
select st.id, v.slug, v.name, v.role, v.experience_label, v.rating, v.image_url from (values
  ('hari-flagship', 'hari', 'Hari', 'Founder & Master Barber', '12+ yrs', 5, 'https://randomuser.me/api/portraits/men/32.jpg'),
  ('hari-flagship', 'rohan', 'Rohan', 'Senior Barber', '9+ yrs', 4.9, 'https://randomuser.me/api/portraits/men/45.jpg'),
  ('hari-flagship', 'karan', 'Karan', 'Style Specialist', '7+ yrs', 4.8, 'https://randomuser.me/api/portraits/men/12.jpg'),
  ('royal-cuts', 'deepak', 'Deepak', 'Master Barber', '10+ yrs', 4.9, 'https://randomuser.me/api/portraits/men/22.jpg'),
  ('royal-cuts', 'suresh', 'Suresh', 'Colour Expert', '6+ yrs', 4.7, 'https://randomuser.me/api/portraits/men/67.jpg'),
  ('fade-factory', 'arun', 'Arun', 'Fade Specialist', '8+ yrs', 4.9, 'https://randomuser.me/api/portraits/men/51.jpg'),
  ('fade-factory', 'vijay', 'Vijay', 'Barber', '5+ yrs', 4.6, 'https://randomuser.me/api/portraits/men/78.jpg'),
  ('gentlemans-den', 'mohan', 'Mohan', 'Master Barber', '15+ yrs', 5, 'https://randomuser.me/api/portraits/men/85.jpg'),
  ('gentlemans-den', 'raj', 'Raj', 'Senior Barber', '9+ yrs', 4.8, 'https://randomuser.me/api/portraits/men/41.jpg'),
  ('urban-edge', 'selva', 'Selva', 'Senior Barber', '7+ yrs', 4.7, 'https://randomuser.me/api/portraits/men/18.jpg'),
  ('urban-edge', 'mani', 'Mani', 'Barber', '4+ yrs', 4.5, 'https://randomuser.me/api/portraits/men/29.jpg'),
  ('urban-edge', 'kumar', 'Kumar', 'Barber', '6+ yrs', 4.6, 'https://randomuser.me/api/portraits/men/53.jpg'),
  ('style-studio-9', 'naveen', 'Naveen', 'Style Director', '9+ yrs', 4.8, 'https://randomuser.me/api/portraits/men/36.jpg'),
  ('style-studio-9', 'gokul', 'Gokul', 'Barber', '5+ yrs', 4.6, 'https://randomuser.me/api/portraits/men/62.jpg'),
  ('classic-cuts', 'ramesh', 'Ramesh', 'Owner & Barber', '14+ yrs', 4.7, 'https://randomuser.me/api/portraits/men/71.jpg'),
  ('classic-cuts', 'bala', 'Bala', 'Barber', '6+ yrs', 4.4, 'https://randomuser.me/api/portraits/men/15.jpg'),
  ('sharp-look', 'imran', 'Imran', 'Beard Specialist', '8+ yrs', 4.8, 'https://randomuser.me/api/portraits/men/47.jpg'),
  ('sharp-look', 'dhanush', 'Dhanush', 'Barber', '5+ yrs', 4.5, 'https://randomuser.me/api/portraits/men/59.jpg')
) as v(studio_slug, slug, name, role, experience_label, rating, image_url)
join public.studios st on st.slug = v.studio_slug
on conflict (studio_id, slug) do nothing;

-- Demo reviews shown on studio pages. (review_count on studios is the
-- big demo total, e.g. 1284; these are just the sample review texts.)
insert into public.reviews (studio_id, customer_name, rating, review_text)
select st.id, v.customer_name, v.rating, v.review_text from (values
  ('hari-flagship', 'Vikram S.', 5, 'Best fade in Coimbatore. Booked online, zero waiting.'),
  ('hari-flagship', 'Aman G.', 5, 'Clean, professional, exactly the cut I asked for.'),
  ('royal-cuts', 'Nikhil J.', 5, 'Great colour work and honest pricing.'),
  ('royal-cuts', 'Rahul K.', 4, 'Consistent quality every visit.'),
  ('fade-factory', 'Sameer K.', 5, 'Sharpest skin fade I have had in the city.'),
  ('fade-factory', 'Pranav M.', 4, 'Busy on weekends — book a slot first.'),
  ('gentlemans-den', 'Karthik R.', 5, 'The hot towel shave feels like a five-star spa.'),
  ('gentlemans-den', 'Dinesh P.', 5, 'Worth every rupee. My monthly ritual now.'),
  ('urban-edge', 'Ashwin T.', 5, 'Best value in Gandhipuram, no waiting with booking.'),
  ('urban-edge', 'Farhan A.', 4, 'Good cut, great price.'),
  ('style-studio-9', 'Varun H.', 5, 'Facial + haircut combo is perfect before events.'),
  ('style-studio-9', 'Sanjay L.', 4, 'Clean place, polite staff.'),
  ('classic-cuts', 'Murugan V.', 5, 'My son actually enjoys haircuts here now.'),
  ('classic-cuts', 'Elango S.', 4, 'Simple, honest, good work.'),
  ('sharp-look', 'Yusuf M.', 5, 'Beard line-up is always perfect here.'),
  ('sharp-look', 'Logesh N.', 4, 'Combo offer is great value.')
) as v(studio_slug, customer_name, rating, review_text)
join public.studios st on st.slug = v.studio_slug
on conflict (studio_id, customer_name, review_text) do nothing;

-- The 2 pending partner applications Hari approves in Admin.
-- starting_price is the applicant's quoted starting price.
-- NOTE: these seeded rows have no services/barbers — run
-- supabase/backfill-services.sql once (idempotent) so approved
-- studios are bookable. Partner self-registration already
-- creates a default service + barber, and the customer site
-- shows approved studios even before services exist.
insert into public.studios
  (slug, owner_name, name, area, city, address, phone, whatsapp,
   image_url, about, tags, rating, review_count, distance_km,
   offer_text, open_time, close_time, hours_label, is_open,
   status, starting_price)
values
  ('pk-hair-lounge', 'Prakash Kumar', 'PK Hair Lounge', 'Kuniyamuthur',
   'Coimbatore', '22, Palakkad Road, Kuniyamuthur, Coimbatore 641008',
   '+91 9843000001', '+91 9843000001',
   'https://images.unsplash.com/photo-1585747860715-2ba37e788b70?q=80&w=900&auto=format&fit=crop',
   'PK Hair Lounge in Kuniyamuthur — newly listed on Hari Grooming Studio.',
   array['Newly added']::text[], 0, 0, 3.0, 'New on platform',
   '10:00', '21:00', '10 AM – 9 PM · All days', true, 'pending', 180),
  ('rizwan-royal-salon', 'Mohammed Rizwan', 'Rizwan Royal Salon', 'Ukkadam',
   'Coimbatore', '9, Sungam Bypass Road, Ukkadam, Coimbatore 641001',
   '+91 9843000002', '+91 9843000002',
   'https://images.unsplash.com/photo-1585747860715-2ba37e788b70?q=80&w=900&auto=format&fit=crop',
   'Rizwan Royal Salon in Ukkadam — newly listed on Hari Grooming Studio.',
   array['Newly added']::text[], 0, 0, 3.0, 'New on platform',
   '10:00', '21:00', '10 AM – 9 PM · All days', true, 'pending', 160)
on conflict (slug) do nothing;

-- ------------------------------------------------------------
-- 6. AFTER RUNNING THIS (see supabase/README.md for details)
-- ------------------------------------------------------------
-- 1. Sign up once on the site / in Auth, then make Hari admin:
--      update public.profiles set role = 'admin'
--      where id = (select id from auth.users
--                  where email = 'hariprasanthx7@gmail.com');
-- 2. Admin approval from the partner site calls
--    set_studio_status(studio_id, 'approved' | 'rejected').
--    Only role='admin' can run it successfully.
-- ============================================================

-- ------------------------------------------------------------
-- 7. SECURITY HARDENING (2026-12-31 audit; same as security-fix.sql)
-- ------------------------------------------------------------
-- ============================================================
-- HARI GROOMING STUDIO — security hardening (run once in
-- Supabase Dashboard -> SQL Editor -> New query -> Run).
-- Safe to run again. Fixes found in the 2026-12-31 audit:
-- direct-booking price tampering, fake barber ratings, guest
-- booking spam, far-future bookings, weak booking codes,
-- oversized/malicious text and image URLs, broken studio photo.
-- ============================================================

-- 1. Length / range / URL checks (database rejects bad data even
--    if someone bypasses the website and calls the API directly).
do $$
begin
  alter table public.profiles add constraint profiles_name_len
    check (name is null or char_length(name) between 1 and 60);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.studios add constraint studios_text_len check (
    char_length(name) <= 80 and char_length(area) <= 60
    and char_length(city) <= 60 and char_length(address) <= 200
    and (owner_name is null or char_length(owner_name) <= 60)
    and (about is null or char_length(about) <= 500)
    and (offer_text is null or char_length(offer_text) <= 80)
    and (hours_label is null or char_length(hours_label) <= 60)
    and coalesce(cardinality(tags), 0) <= 10
    and coalesce(cardinality(gallery_urls), 0) <= 10);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.studios add constraint studios_safe_urls check (
    (image_url is null or image_url ~ '^https://')
    and (phone is null or phone ~ '^\+?[0-9 ()-]{10,15}$')
    and (whatsapp is null or whatsapp ~ '^\+?[0-9 ()-]{10,15}$')
    and (distance_km is null or distance_km between 0 and 100)
    and (starting_price is null or starting_price between 0 and 10000));
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.services add constraint services_sane check (
    char_length(name) between 2 and 60
    and (description is null or char_length(description) <= 200)
    and price between 50 and 10000
    and duration_min between 5 and 240);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.barbers add constraint barbers_sane check (
    char_length(name) between 2 and 60
    and (role is null or char_length(role) <= 60)
    and (experience_label is null or char_length(experience_label) <= 30)
    and (image_url is null or image_url ~ '^https://'));
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.bookings add constraint bookings_name_len
    check (char_length(customer_name) <= 60);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.reviews add constraint reviews_len check (
    char_length(customer_name) between 2 and 60
    and (review_text is null or char_length(review_text) <= 500));
exception when duplicate_object then null; end $$;

-- 2. Partners cannot fake trust signals. On insert by a non-admin,
--    rating/review count/distance/slug are forced to safe values;
--    barber ratings start at 0. (Admin/SQL editor unaffected:
--    auth.uid() is null there, is_admin() false, so check role via
--    a flag: only force when a logged-in non-admin is inserting.)
create or replace function public.sanitize_studio_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.rating := 0; new.review_count := 0; new.distance_km := null;
    new.slug := null; new.status := 'pending';
    new.gallery_urls := '{}'; new.tags := '{}';
  end if;
  return new;
end; $$;
drop trigger if exists studios_sanitize_insert on public.studios;
create trigger studios_sanitize_insert before insert on public.studios
  for each row execute function public.sanitize_studio_insert();

create or replace function public.sanitize_barber_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.rating := 0;
  end if;
  return new;
end; $$;
drop trigger if exists barbers_sanitize_insert on public.barbers;
create trigger barbers_sanitize_insert before insert on public.barbers
  for each row execute function public.sanitize_barber_insert();

-- Partners also cannot raise a barber rating later by update:
-- rating column is removed from their update grant.
revoke update on public.barbers from authenticated;
grant update (name, role, experience_label, image_url, is_active)
  on public.barbers to authenticated;

-- 3. Bookings can ONLY be created through create_booking()
--    (which takes the price from the database). Direct table
--    inserts by logged-in users allowed price tampering (₹1),
--    bookings at pending/closed studios and fake booking codes.
drop policy if exists bookings_insert_customer on public.bookings;
create policy bookings_insert_customer on public.bookings
  for insert to authenticated
  with check (public.is_admin());

-- Booking status can only move confirmed -> cancelled/completed.
create or replace function public.guard_booking_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status
     and not (old.status = 'confirmed' and new.status in ('cancelled', 'completed')) then
    raise exception 'invalid_status_change';
  end if;
  return new;
end; $$;
drop trigger if exists bookings_guard_status on public.bookings;
create trigger bookings_guard_status before update on public.bookings
  for each row execute function public.guard_booking_status();

-- 4. Reviews: only for approved studios (still needs a logged-in
--    user; fake-review risk noted for a later phase).
drop policy if exists reviews_insert_customer on public.reviews;
create policy reviews_insert_customer on public.reviews
  for insert to authenticated
  with check (
    (customer_id = auth.uid() and exists (
      select 1 from public.studios s
      where s.id = studio_id and s.status = 'approved'))
    or public.is_admin());

-- 5. Function execute rights: remove Postgres' default
--    "everyone can execute", then grant only what is needed.
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;
revoke execute on function public.refresh_starting_price() from public, anon, authenticated;
revoke execute on function public.sanitize_studio_insert() from public, anon, authenticated;
revoke execute on function public.sanitize_barber_insert() from public, anon, authenticated;
revoke execute on function public.guard_booking_status() from public, anon, authenticated;
revoke execute on function public.my_role() from public, anon;
revoke execute on function public.set_studio_status(uuid, text) from public, anon;
grant execute on function public.set_studio_status(uuid, text) to authenticated;
-- is_admin()/owns_studio() stay callable: RLS policies use them and
-- they only reveal the caller's own role/ownership.

-- 6. Stronger booking functions: 30-day window, slot alignment,
--    anti-spam limits per mobile, longer random booking code,
--    service-duration overlap check, approved-only slot lookup.
create or replace function public.booked_slots(p_studio_id uuid, p_date date)
returns table (slot_time time, barber_id uuid)
language sql stable security definer set search_path = public as $$
  select b.slot_time, b.barber_id
  from public.bookings b
  join public.studios s on s.id = b.studio_id and s.status = 'approved'
  where b.studio_id = p_studio_id
    and b.booking_date = p_date
    and p_date between (now() at time zone 'Asia/Kolkata')::date
                   and (now() at time zone 'Asia/Kolkata')::date + 30
    and b.status = 'confirmed';
$$;

create or replace function public.create_booking(
  p_studio_id uuid, p_service_id uuid, p_barber_id uuid,
  p_date date, p_slot time, p_name text, p_mobile text)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare
  v_studio public.studios; v_service public.services;
  v_barber uuid := p_barber_id;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_now time := (now() at time zone 'Asia/Kolkata')::time;
  v_booking public.bookings;
begin
  if char_length(coalesce(trim(p_name), '')) not between 2 and 60 then
    raise exception 'invalid_name'; end if;
  if coalesce(p_mobile, '') !~ '^[6-9][0-9]{9}$' then
    raise exception 'invalid_mobile'; end if;
  if p_date < v_today or (p_date = v_today and p_slot <= v_now) then
    raise exception 'slot_in_past'; end if;
  if p_date > v_today + 30 then
    raise exception 'date_too_far'; end if;
  if extract(minute from p_slot) not in (0, 30)
     or extract(second from p_slot) <> 0 then
    raise exception 'invalid_slot'; end if;
  -- Anti-spam: one mobile cannot block the whole platform.
  if (select count(*) from public.bookings
      where customer_mobile = p_mobile and status = 'confirmed'
        and booking_date >= v_today) >= 3 then
    raise exception 'too_many_bookings'; end if;
  if (select count(*) from public.bookings
      where customer_mobile = p_mobile
        and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'too_many_bookings'; end if;

  select * into v_studio from public.studios where id = p_studio_id;
  if not found or v_studio.status <> 'approved' or not v_studio.is_open then
    raise exception 'studio_not_bookable'; end if;
  if p_slot < v_studio.open_time or p_slot >= v_studio.close_time then
    raise exception 'slot_outside_hours'; end if;
  select * into v_service from public.services
  where id = p_service_id and studio_id = p_studio_id and is_active;
  if not found then raise exception 'service_not_found'; end if;

  -- A barber is free only if no confirmed booking overlaps the
  -- whole service duration (a 75-min service blocks later slots).
  if v_barber is null then
    select b.id into v_barber from public.barbers b
    where b.studio_id = p_studio_id and b.is_active
      and not exists (
        select 1 from public.bookings bk
        join public.services sv on sv.id = bk.service_id
        where bk.barber_id = b.id and bk.booking_date = p_date
          and bk.status = 'confirmed'
          and bk.slot_time < p_slot + make_interval(mins => v_service.duration_min)
          and p_slot < bk.slot_time + make_interval(mins => sv.duration_min))
    order by (select count(*) from public.bookings bk2
              where bk2.barber_id = b.id and bk2.booking_date = p_date
                and bk2.status = 'confirmed'), b.created_at
    limit 1;
    if v_barber is null then raise exception 'slot_full'; end if;
  else
    if not exists (select 1 from public.barbers
      where id = v_barber and studio_id = p_studio_id and is_active) then
      raise exception 'barber_not_found'; end if;
    if exists (
      select 1 from public.bookings bk
      join public.services sv on sv.id = bk.service_id
      where bk.barber_id = v_barber and bk.booking_date = p_date
        and bk.status = 'confirmed'
        and bk.slot_time < p_slot + make_interval(mins => v_service.duration_min)
        and p_slot < bk.slot_time + make_interval(mins => sv.duration_min)) then
      raise exception 'slot_full'; end if;
  end if;

  insert into public.bookings (
    booking_code, studio_id, service_id, barber_id, customer_id,
    customer_name, customer_mobile, booking_date, slot_time, price)
  values (
    'HGS-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    p_studio_id, p_service_id, v_barber, auth.uid(),
    trim(p_name), p_mobile, p_date, p_slot, v_service.price)
  returning * into v_booking;
  return v_booking;
exception when unique_violation then
  raise exception 'slot_full';
end; $$;

-- 7. Fix Gentleman's Den broken photo (dead Unsplash id).
update public.studios
set image_url = 'https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=900&auto=format&fit=crop'
where slug = 'gentlemans-den'
  and image_url like '%1521490878406-4d6cb6e4ec13%';

-- ------------------------------------------------------------
-- 8. PARTNER/ADMIN UPGRADE (separate file — run after this one)
-- ------------------------------------------------------------
-- supabase/partner-admin-upgrade.sql adds studio location
-- fields (pincode/maps_url/latitude/longitude/weekly_off), the
-- 'suspended' studio status, booking cancellation details,
-- partner/admin cancel + delete + edit RPCs, account deletion,
-- and the 'studio-photos' storage bucket. Run it once in the
-- SQL Editor after this file (safe to re-run). See
-- supabase/README.md, "Partner/admin upgrade migration".
-- NOTE: re-running THIS file after the upgrade restores the
-- older functions/grants above — always re-run, in order:
-- partner-admin-upgrade.sql, customer-verification.sql,
-- security-hardening-2.sql immediately afterwards.
