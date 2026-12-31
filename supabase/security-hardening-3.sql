-- ============================================================
-- HARI GROOMING STUDIO — security hardening round 3
-- (contact privacy: no direct contact outside the app)
-- Run AFTER schema.sql, partner-admin-upgrade.sql,
-- customer-verification.sql, security-hardening-2.sql,
-- slot-availability.sql, reviews-rating.sql and
-- multi-service-booking.sql, once, in the Supabase SQL Editor,
-- BEFORE pushing the matching frontend. Safe to re-run
-- (idempotent).
--
-- Hari's rule: partners see the booker's NAME only — never the
-- customer mobile number. Customers never see the studio
-- phone/WhatsApp — nobody connects directly outside the app.
-- Admin (Hari) keeps full details. Communication happens
-- in-app: customer note at booking, partner cancel reason /
-- completion message shown in My Bookings.
--
-- Why RPCs: Postgres column privileges are per database role,
-- and partner/customer/admin all share the "authenticated"
-- role — so hiding a column from partners only is impossible
-- with grants alone. Booking/studio reads therefore move to
-- security-definer RPCs that return exactly what each role may
-- see, and the sensitive columns are then revoked from direct
-- table reads for everyone:
--   * partner_my_bookings()  — own studios, NO mobile/customer_id
--   * admin_all_bookings()   — admin only, full details
--   * customer_my_bookings() — own bookings incl. own mobile
--   * partner_my_studios()   — own studios incl. own phone
--   * admin_all_studios()    — admin only, full details
--   * my_reviews()           — own reviews
-- Direct selects of bookings.customer_mobile / customer_id,
-- studios.phone / whatsapp / owner_id / owner_name and
-- reviews.customer_id are revoked from anon + authenticated.
--
-- Leaks also closed here (found in this round's audit):
--   * partner_cancel_booking() returned the FULL booking row
--     (incl. customer_mobile) to the partner — now returns a
--     small jsonb without any contact fields;
--   * mark_booking_outcome() returned to_jsonb(booking) incl.
--     customer_mobile/customer_id — now stripped;
--   * submit_review() returned customer_id — now stripped;
--   * anon/authenticated could read studios.phone/whatsapp/
--     owner_name (only owner_id was revoked before);
--   * reviews.customer_id was readable by anyone;
--   * free-text fields (booking note, cancel note, completion
--     message, review text, studio name/about/offer/address,
--     service/barber names) could carry a phone number /
--     WhatsApp link / email to bypass the app — now blocked
--     server-side with 'contact_info_not_allowed'.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. IN-APP MESSAGE COLUMNS
-- ------------------------------------------------------------
alter table public.bookings
  add column if not exists customer_note text,
  add column if not exists partner_message text;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'bookings_customer_note_len'
                   and conrelid = 'public.bookings'::regclass) then
    alter table public.bookings
      add constraint bookings_customer_note_len
      check (customer_note is null
             or char_length(customer_note) <= 200) not valid;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'bookings_partner_message_len'
                   and conrelid = 'public.bookings'::regclass) then
    alter table public.bookings
      add constraint bookings_partner_message_len
      check (partner_message is null
             or char_length(partner_message) <= 200) not valid;
  end if;
end $$;

-- ------------------------------------------------------------
-- 2. CONTACT-INFO DETECTOR (anti-bypass for free text)
-- Indian mobile (with/without +91, spaces/dashes/dots between
-- digits), WhatsApp/Telegram/social links, tel: links, emails.
-- Pure function; only security-definer code below calls it.
-- ------------------------------------------------------------
create or replace function public.contains_contact_info(p_text text)
returns boolean
language sql immutable set search_path = public as $$
  select p_text is not null and (
    lower(p_text) ~ '(wa\.me|whatsapp\.com|api\.whatsapp|tel:|t\.me/|instagram\.com|facebook\.com|fb\.com/)'
    or p_text ~ '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
    or p_text ~ '(^|[^0-9])(\+?91[\s.\-]?)?[6-9]([\s.\-]?[0-9]){9}([^0-9]|$)'
  );
$$;
revoke execute on function public.contains_contact_info(text)
  from public, anon, authenticated;

-- Studio / service / barber free text is shown to customers, so
-- it must never carry a phone number or contact link. Admin and
-- SQL-editor writes (auth.uid() null) are untouched. The phone /
-- whatsapp COLUMNS themselves stay — they are admin-only data
-- now (section 8 revokes them from public reads).
create or replace function public.guard_studio_contact_text()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin()
     and (tg_op = 'INSERT'
          or new.name is distinct from old.name
          or new.about is distinct from old.about
          or new.offer_text is distinct from old.offer_text
          or new.address is distinct from old.address) then
    if public.contains_contact_info(
         coalesce(new.name, '') || ' ' || coalesce(new.about, '')
         || ' ' || coalesce(new.offer_text, '')
         || ' ' || coalesce(new.address, '')) then
      raise exception 'contact_info_not_allowed';
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists studios_guard_contact_text on public.studios;
create trigger studios_guard_contact_text
  before insert or update on public.studios
  for each row execute function public.guard_studio_contact_text();
revoke execute on function public.guard_studio_contact_text()
  from public, anon, authenticated;

create or replace function public.guard_catalog_contact_text()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin()
     and (tg_op = 'INSERT'
          or new.name is distinct from old.name
          or new.description is distinct from old.description) then
    if public.contains_contact_info(
         coalesce(new.name, '') || ' '
         || coalesce(new.description, '')) then
      raise exception 'contact_info_not_allowed';
    end if;
  end if;
  return new;
end; $$;
-- services has description; barbers uses the same function via a
-- separate trigger below only if the column exists there — it
-- does not, so barbers get their own small guard.
drop trigger if exists services_guard_contact_text on public.services;
create trigger services_guard_contact_text
  before insert or update on public.services
  for each row execute function public.guard_catalog_contact_text();
revoke execute on function public.guard_catalog_contact_text()
  from public, anon, authenticated;

create or replace function public.guard_barber_contact_text()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin()
     and (tg_op = 'INSERT'
          or new.name is distinct from old.name
          or new.role is distinct from old.role) then
    if public.contains_contact_info(
         coalesce(new.name, '') || ' ' || coalesce(new.role, '')) then
      raise exception 'contact_info_not_allowed';
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists barbers_guard_contact_text on public.barbers;
create trigger barbers_guard_contact_text
  before insert or update on public.barbers
  for each row execute function public.guard_barber_contact_text();
revoke execute on function public.guard_barber_contact_text()
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 3. ROLE-SCOPED BOOKING READS (the privacy core)
-- ------------------------------------------------------------
-- Partner: bookings at own studios, booker NAME only.
-- No customer_mobile, no customer_id, no email — the columns
-- simply do not exist in this result.
create or replace function public.partner_my_bookings()
returns table (
  id uuid, studio_id uuid, service_id uuid, barber_id uuid,
  booking_code text, customer_name text,
  booking_date date, slot_time time, price integer, status text,
  total_duration_min integer, service_names text,
  customer_is_new boolean, customer_note text,
  partner_message text, cancel_reason text, cancel_note text,
  cancelled_by text, cancelled_at timestamptz,
  outcome_marked_at timestamptz, created_at timestamptz,
  studio_name text, studio_area text,
  service_name text, barber_name text)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select b.id, b.studio_id, b.service_id, b.barber_id,
         b.booking_code, b.customer_name,
         b.booking_date, b.slot_time, b.price, b.status,
         b.total_duration_min, b.service_names,
         b.customer_is_new, b.customer_note,
         b.partner_message, b.cancel_reason, b.cancel_note,
         b.cancelled_by, b.cancelled_at,
         b.outcome_marked_at, b.created_at,
         s.name, s.area, sv.name, br.name
  from public.bookings b
  join public.studios s on s.id = b.studio_id
  left join public.services sv on sv.id = b.service_id
  left join public.barbers br on br.id = b.barber_id
  where s.owner_id = auth.uid()
    and b.booking_date >= (now() at time zone 'Asia/Kolkata')::date - 180
  order by b.booking_date desc, b.slot_time desc
  limit 1000;
end; $$;
revoke execute on function public.partner_my_bookings()
  from public, anon;
grant execute on function public.partner_my_bookings()
  to authenticated;

-- Admin: full details incl. customer mobile (Hari only).
create or replace function public.admin_all_bookings()
returns table (
  id uuid, studio_id uuid, service_id uuid, barber_id uuid,
  booking_code text, customer_id uuid, customer_name text,
  customer_mobile text,
  booking_date date, slot_time time, price integer, status text,
  total_duration_min integer, service_names text,
  customer_is_new boolean, customer_note text,
  partner_message text, cancel_reason text, cancel_note text,
  cancelled_by text, cancelled_at timestamptz,
  outcome_marked_at timestamptz, created_at timestamptz,
  studio_name text, studio_area text,
  service_name text, barber_name text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select b.id, b.studio_id, b.service_id, b.barber_id,
         b.booking_code, b.customer_id, b.customer_name,
         b.customer_mobile,
         b.booking_date, b.slot_time, b.price, b.status,
         b.total_duration_min, b.service_names,
         b.customer_is_new, b.customer_note,
         b.partner_message, b.cancel_reason, b.cancel_note,
         b.cancelled_by, b.cancelled_at,
         b.outcome_marked_at, b.created_at,
         s.name, s.area, sv.name, br.name
  from public.bookings b
  left join public.studios s on s.id = b.studio_id
  left join public.services sv on sv.id = b.service_id
  left join public.barbers br on br.id = b.barber_id
  order by b.created_at desc
  limit 500;
end; $$;
revoke execute on function public.admin_all_bookings()
  from public, anon;
grant execute on function public.admin_all_bookings()
  to authenticated;

-- Customer: own bookings only, incl. own mobile + in-app
-- messages from the studio. No studio phone/whatsapp here.
create or replace function public.customer_my_bookings()
returns table (
  id uuid, studio_id uuid, service_id uuid, barber_id uuid,
  booking_code text, customer_name text, customer_mobile text,
  booking_date date, slot_time time, price integer, status text,
  total_duration_min integer, service_names text,
  customer_note text, partner_message text,
  cancel_reason text, cancel_note text,
  cancelled_by text, cancelled_at timestamptz,
  created_at timestamptz,
  studio_name text, studio_area text, studio_slug text,
  service_name text, service_slug text,
  barber_name text, barber_slug text)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select b.id, b.studio_id, b.service_id, b.barber_id,
         b.booking_code, b.customer_name, b.customer_mobile,
         b.booking_date, b.slot_time, b.price, b.status,
         b.total_duration_min, b.service_names,
         b.customer_note, b.partner_message,
         b.cancel_reason, b.cancel_note,
         b.cancelled_by, b.cancelled_at,
         b.created_at,
         s.name, s.area, s.slug,
         sv.name, sv.slug,
         br.name, br.slug
  from public.bookings b
  left join public.studios s on s.id = b.studio_id
  left join public.services sv on sv.id = b.service_id
  left join public.barbers br on br.id = b.barber_id
  where b.customer_id = auth.uid()
  order by b.booking_date desc, b.slot_time desc
  limit 50;
end; $$;
revoke execute on function public.customer_my_bookings()
  from public, anon;
grant execute on function public.customer_my_bookings()
  to authenticated;

-- ------------------------------------------------------------
-- 4. ROLE-SCOPED STUDIO / REVIEW READS
-- ------------------------------------------------------------
-- Partner: own studios with full fields (own phone/whatsapp
-- included — it is their own data, for admin contact).
create or replace function public.partner_my_studios()
returns setof public.studios
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select * from public.studios
  where owner_id = auth.uid()
  order by created_at;
end; $$;
revoke execute on function public.partner_my_studios()
  from public, anon;
grant execute on function public.partner_my_studios()
  to authenticated;

-- Admin: every studio, full fields incl. owner phone/whatsapp.
create or replace function public.admin_all_studios()
returns setof public.studios
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select * from public.studios
  order by created_at desc;
end; $$;
revoke execute on function public.admin_all_studios()
  from public, anon;
grant execute on function public.admin_all_studios()
  to authenticated;

-- Customer: own reviews (reviews.customer_id is revoked from
-- direct reads in section 8).
create or replace function public.my_reviews()
returns table (
  id uuid, studio_id uuid, rating integer,
  review_text text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select r.id, r.studio_id, r.rating, r.review_text, r.created_at
  from public.reviews r
  where r.customer_id = auth.uid()
  order by r.created_at desc;
end; $$;
revoke execute on function public.my_reviews()
  from public, anon;
grant execute on function public.my_reviews()
  to authenticated;

-- booking_services RLS used to subquery bookings directly,
-- which needed column privileges we are about to revoke.
-- Route it through a security-definer helper instead.
create or replace function public.can_access_booking(p_booking_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.bookings b
    where b.id = p_booking_id
      and (b.customer_id = auth.uid()
           or public.owns_studio(b.studio_id)
           or public.is_admin()));
$$;
revoke execute on function public.can_access_booking(uuid)
  from public, anon;
grant execute on function public.can_access_booking(uuid)
  to authenticated;

drop policy if exists booking_services_select_own
  on public.booking_services;
create policy booking_services_select_own
  on public.booking_services
  for select to authenticated
  using (public.can_access_booking(booking_id));


-- ------------------------------------------------------------
-- 5. CREATE BOOKING WITH IN-APP NOTE (customer -> studio)
-- Same rules as multi-service-booking.sql, plus optional
-- p_note (max 200 chars, control chars stripped, contact
-- info blocked). The 7-argument call still works via the
-- default, and create_booking() delegates as before.
-- ------------------------------------------------------------
drop function if exists public.create_booking_multi(
  uuid, uuid[], uuid, date, time, text, text) cascade;

create or replace function public.create_booking_multi(
  p_studio_id uuid, p_service_ids uuid[], p_barber_id uuid,
  p_date date, p_slot time, p_name text, p_mobile text,
  p_note text default null)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_name text;
  v_studio public.studios;
  v_barber uuid := p_barber_id;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_now time := (now() at time zone 'Asia/Kolkata')::time;
  v_booking public.bookings;
  v_count integer;
  v_total_price integer;
  v_total_duration integer;
  v_service_names text;
  v_note text := nullif(trim(left(regexp_replace(
    coalesce(p_note, ''), '[[:cntrl:]]', '', 'g'), 200)), '');
begin
  -- Verification: no guest bookings (same as customer-verification).
  if v_uid is null then
    raise exception 'login_required'; end if;
  select * into v_profile from public.profiles where id = v_uid;
  if not found or v_profile.mobile is null then
    raise exception 'mobile_required'; end if;
  if coalesce(p_mobile, '') <> v_profile.mobile then
    raise exception 'mobile_mismatch'; end if;
  if not exists (
    select 1 from auth.users u
    where u.id = v_uid
      and (u.email_confirmed_at is not null
           or coalesce((u.raw_user_meta_data ->> 'email_verified')::boolean, false))
  ) then
    raise exception 'email_not_verified'; end if;
  if v_profile.booking_blocked_until is not null
     and v_profile.booking_blocked_until > now() then
    raise exception 'booking_blocked'; end if;
  if exists (select 1 from public.blocked_mobiles
             where mobile = v_profile.mobile
               and blocked_until > now()) then
    raise exception 'booking_blocked'; end if;
  if v_note is not null and public.contains_contact_info(v_note) then
    raise exception 'contact_info_not_allowed'; end if;
  v_name := coalesce(nullif(trim(coalesce(v_profile.name, '')), ''),
                     nullif(trim(coalesce(p_name, '')), ''));
  if char_length(coalesce(v_name, '')) not between 2 and 60 then
    raise exception 'invalid_name'; end if;
  if p_date < v_today or (p_date = v_today and p_slot <= v_now) then
    raise exception 'slot_in_past'; end if;
  if p_date > v_today + 30 then
    raise exception 'date_too_far'; end if;
  if extract(minute from p_slot) not in (0, 30)
     or extract(second from p_slot) <> 0 then
    raise exception 'invalid_slot'; end if;

  -- Service list shape: 1..5, no nulls, no duplicates.
  if p_service_ids is null or cardinality(p_service_ids) = 0 then
    raise exception 'invalid_services'; end if;
  if cardinality(p_service_ids) > 5 then
    raise exception 'too_many_services'; end if;
  if exists (select 1 from unnest(p_service_ids) as x(id) where x.id is null) then
    raise exception 'invalid_services'; end if;
  if (select count(distinct x.id) from unnest(p_service_ids) as x(id))
       <> cardinality(p_service_ids) then
    raise exception 'duplicate_service'; end if;

  -- Anti-fake limits, per account AND per mobile.
  if (select count(*) from public.bookings
      where (customer_id = v_uid or customer_mobile = v_profile.mobile)
        and status = 'confirmed' and booking_date >= v_today) >= 2 then
    raise exception 'too_many_bookings'; end if;
  if (select count(*) from public.bookings
      where (customer_id = v_uid or customer_mobile = v_profile.mobile)
        and (created_at at time zone 'Asia/Kolkata')::date = v_today) >= 3 then
    raise exception 'daily_booking_limit'; end if;

  -- Serialize booking creation per studio+day (race guard).
  perform pg_advisory_xact_lock(
    hashtextextended('booking:' || p_studio_id::text || ':' || p_date::text, 0));

  select * into v_studio from public.studios where id = p_studio_id;
  if not found or v_studio.status <> 'approved' or not v_studio.is_open then
    raise exception 'studio_not_bookable'; end if;
  if v_studio.weekly_off is not null
     and v_studio.weekly_off = (case extract(isodow from p_date)::int
           when 1 then 'monday'    when 2 then 'tuesday'
           when 3 then 'wednesday' when 4 then 'thursday'
           when 5 then 'friday'    when 6 then 'saturday'
           when 7 then 'sunday' end) then
    raise exception 'studio_closed_day'; end if;

  -- Price + duration summed from the DB, in the customer's
  -- chosen order. Every id must be an ACTIVE service of THIS
  -- studio — another shop's service id fails the count check.
  select count(*), coalesce(sum(sv.price), 0),
         coalesce(sum(sv.duration_min), 0),
         string_agg(sv.name, ' + ' order by x.ord)
    into v_count, v_total_price, v_total_duration, v_service_names
  from unnest(p_service_ids) with ordinality as x(id, ord)
  join public.services sv
    on sv.id = x.id and sv.studio_id = p_studio_id and sv.is_active;
  if v_count <> cardinality(p_service_ids) then
    raise exception 'service_not_found'; end if;

  -- The WHOLE visit must fit inside opening hours:
  -- start + total duration must finish by closing time.
  if p_slot < v_studio.open_time
     or p_slot + make_interval(mins => v_total_duration)
          > v_studio.close_time then
    raise exception 'slot_outside_hours'; end if;

  -- Overlap uses each existing booking's TOTAL duration, so a
  -- 75-min visit at 10:00 blocks 10:30 and 11:00 starts for
  -- that barber; the next free start is 11:30 (30-min grid).
  if v_barber is null then
    select b.id into v_barber from public.barbers b
    where b.studio_id = p_studio_id and b.is_active
      and not exists (
        select 1 from public.bookings bk
        left join public.services sv on sv.id = bk.service_id
        where bk.barber_id = b.id and bk.booking_date = p_date
          and bk.status = 'confirmed'
          and bk.slot_time < p_slot + make_interval(mins => v_total_duration)
          and p_slot < bk.slot_time + make_interval(
                mins => coalesce(bk.total_duration_min, sv.duration_min, 30)))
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
      left join public.services sv on sv.id = bk.service_id
      where bk.barber_id = v_barber and bk.booking_date = p_date
        and bk.status = 'confirmed'
        and bk.slot_time < p_slot + make_interval(mins => v_total_duration)
        and p_slot < bk.slot_time + make_interval(
              mins => coalesce(bk.total_duration_min, sv.duration_min, 30))) then
      raise exception 'slot_full'; end if;
  end if;

  insert into public.bookings (
    booking_code, studio_id, service_id, barber_id, customer_id,
    customer_name, customer_mobile, booking_date, slot_time, price,
    total_duration_min, service_names, customer_is_new, customer_note)
  values (
    'HGS-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    p_studio_id, p_service_ids[1], v_barber, v_uid,
    v_name, v_profile.mobile, p_date, p_slot, v_total_price,
    v_total_duration, left(v_service_names, 400),
    exists (select 1 from auth.users u
            where u.id = v_uid
              and u.created_at > now() - interval '24 hours')
    and not exists (select 1 from public.bookings b
                    where b.customer_id = v_uid), v_note)
  returning * into v_booking;

  insert into public.booking_services
    (booking_id, service_id, service_name, price, duration_min, sort_order)
  select v_booking.id, sv.id, sv.name, sv.price, sv.duration_min,
         (x.ord - 1)::integer
  from unnest(p_service_ids) with ordinality as x(id, ord)
  join public.services sv on sv.id = x.id;

  return v_booking;
exception when unique_violation then
  raise exception 'slot_full';
end; $$;

revoke execute on function public.create_booking_multi(
  uuid, uuid[], uuid, date, time, text, text, text)
  from public, anon;
grant execute on function public.create_booking_multi(
  uuid, uuid[], uuid, date, time, text, text, text)
  to authenticated;

create or replace function public.create_booking(
  p_studio_id uuid, p_service_id uuid, p_barber_id uuid,
  p_date date, p_slot time, p_name text, p_mobile text)
returns public.bookings
language sql security definer set search_path = public as $$
  select public.create_booking_multi(
    p_studio_id, array[p_service_id], p_barber_id,
    p_date, p_slot, p_name, p_mobile);
$$;
revoke execute on function public.create_booking(
  uuid, uuid, uuid, date, time, text, text)
  from public, anon;
grant execute on function public.create_booking(
  uuid, uuid, uuid, date, time, text, text)
  to authenticated;

-- ------------------------------------------------------------
-- 6. PARTNER ACTIONS: NO CONTACT FIELDS IN RETURN VALUES
-- ------------------------------------------------------------
-- Return type changes (bookings -> jsonb), so drop first.
drop function if exists public.partner_cancel_booking(
  uuid, text, text);

create or replace function public.partner_cancel_booking(
  p_booking_id uuid, p_reason text, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_booking  public.bookings;
  v_is_admin boolean;
  v_note     text := nullif(left(regexp_replace(trim(coalesce(p_note, '')),
                       '[[:cntrl:]]', '', 'g'), 200), '');
  v_count    integer;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  if p_reason is null or p_reason not in
       ('shop_closed','barber_unavailable','customer_request','other') then
    raise exception 'invalid_reason'; end if;
  if v_note is not null and public.contains_contact_info(v_note) then
    raise exception 'contact_info_not_allowed'; end if;

  select * into v_booking from public.bookings
  where id = p_booking_id for update;
  if not found then
    raise exception 'booking_not_cancellable'; end if;

  v_is_admin := public.is_admin();
  if not v_is_admin and not public.owns_studio(v_booking.studio_id) then
    raise exception 'not_your_booking'; end if;
  if v_booking.status <> 'confirmed'
     or (v_booking.booking_date + v_booking.slot_time)
        <= (now() at time zone 'Asia/Kolkata') then
    raise exception 'booking_not_cancellable'; end if;

  if not v_is_admin then
    perform pg_advisory_xact_lock(
      hashtextextended('partner-cancel:' || auth.uid()::text, 0));
    select count(*) into v_count
    from public.bookings b
    join public.studios s on s.id = b.studio_id
    where s.owner_id = auth.uid()
      and b.cancelled_by = 'partner'
      and b.cancelled_at is not null
      and (b.cancelled_at at time zone 'Asia/Kolkata')::date
          = (now() at time zone 'Asia/Kolkata')::date;
    if v_count >= 3 then
      raise exception 'cancel_limit_reached'; end if;
  end if;

  perform set_config('app.booking_cancel_rpc', '1', true);
  update public.bookings
  set status = 'cancelled',
      cancel_reason = p_reason,
      cancel_note = v_note,
      cancelled_by = case when v_is_admin then 'admin' else 'partner' end,
      cancelled_at = now()
  where id = p_booking_id and status = 'confirmed'
  returning * into v_booking;
  if not found then
    raise exception 'booking_not_cancellable'; end if;
  -- Never return the full row: it contains customer_mobile,
  -- which partners must not see (admin uses admin_all_bookings).
  return jsonb_build_object('id', v_booking.id,
    'status', v_booking.status,
    'cancel_reason', v_booking.cancel_reason,
    'cancelled_by', v_booking.cancelled_by);
end;
$$;

revoke execute on function public.partner_cancel_booking(
  uuid, text, text)
  from public, anon;
grant execute on function public.partner_cancel_booking(
  uuid, text, text)
  to authenticated;

-- Complete / no-show with optional in-app message to the
-- customer (shown in My Bookings). Old 2-argument calls keep
-- working via the default.
drop function if exists public.mark_booking_outcome(uuid, text);

create or replace function public.mark_booking_outcome(
  p_booking_id uuid, p_outcome text,
  p_message text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_booking public.bookings;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_now time := (now() at time zone 'Asia/Kolkata')::time;
  v_no_shows integer := 0;
  v_blocked_until timestamptz := null;
  v_cleared timestamptz;
  v_message text := nullif(left(regexp_replace(
    trim(coalesce(p_message, '')), '[[:cntrl:]]', '', 'g'), 200), '');
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  if p_outcome not in ('completed', 'no_show') then
    raise exception 'invalid_outcome'; end if;
  if v_message is not null
     and public.contains_contact_info(v_message) then
    raise exception 'contact_info_not_allowed'; end if;
  select * into v_booking from public.bookings
  where id = p_booking_id for update;
  if not found then
    raise exception 'booking_not_found'; end if;
  if not (public.is_admin() or public.owns_studio(v_booking.studio_id)) then
    raise exception 'not_your_studio'; end if;
  if v_booking.status <> 'confirmed' then
    raise exception 'booking_not_confirmed'; end if;
  if v_booking.booking_date > v_today
     or (v_booking.booking_date = v_today and v_booking.slot_time > v_now) then
    raise exception 'booking_not_started'; end if;

  perform set_config('app.booking_outcome_rpc', '1', true);
  update public.bookings
  set status = p_outcome,
      outcome_marked_at = now(),
      outcome_marked_by = v_uid,
      partner_message = coalesce(v_message, partner_message)
  where id = p_booking_id
  returning * into v_booking;

  if p_outcome = 'no_show' then
    select no_show_cleared_at into v_cleared
    from public.profiles where id = v_booking.customer_id;
    select count(*) into v_no_shows
    from public.bookings
    where status = 'no_show'
      and (customer_id = v_booking.customer_id
           or customer_mobile = v_booking.customer_mobile)
      and (v_cleared is null or outcome_marked_at > v_cleared);
    if v_no_shows >= 2 then
      v_blocked_until := now() + interval '30 days';
      if v_booking.customer_id is not null then
        update public.profiles
        set booking_blocked_until = v_blocked_until
        where id = v_booking.customer_id;
      end if;
      insert into public.blocked_mobiles (mobile, blocked_until, reason)
      values (v_booking.customer_mobile, v_blocked_until, 'no_show')
      on conflict (mobile) do update
        set blocked_until = excluded.blocked_until,
            reason = excluded.reason;
    end if;
  end if;

  return jsonb_build_object(
    'booking', to_jsonb(v_booking)
               - 'customer_mobile' - 'customer_id',
    'no_show_count', v_no_shows,
    'blocked_until', v_blocked_until);
end;
$$;

revoke execute on function public.mark_booking_outcome(
  uuid, text, text)
  from public, anon;
grant execute on function public.mark_booking_outcome(
  uuid, text, text)
  to authenticated;

-- ------------------------------------------------------------
-- 7. REVIEW: contact info blocked, customer_id not returned
-- ------------------------------------------------------------
create or replace function public.submit_review(
  p_studio_id uuid, p_rating integer, p_text text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_text text := nullif(left(regexp_replace(
    coalesce(p_text, ''), '[[:cntrl:]]', '', 'g'), 500), '');
  v_review public.reviews;
  v_rating numeric; v_count integer;
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  if p_rating is null or p_rating not between 1 and 5 then
    raise exception 'invalid_rating'; end if;
  if v_text is not null and public.contains_contact_info(v_text) then
    raise exception 'contact_info_not_allowed'; end if;
  if not exists (select 1 from public.studios
                 where id = p_studio_id and status = 'approved') then
    raise exception 'review_not_allowed'; end if;
  -- Fake-review block: only a customer whose booking the studio
  -- marked Completed can review that studio.
  if not exists (select 1 from public.bookings
                 where studio_id = p_studio_id
                   and customer_id = v_uid
                   and status = 'completed') then
    raise exception 'review_not_allowed'; end if;
  if exists (select 1 from public.reviews
             where studio_id = p_studio_id and customer_id = v_uid) then
    raise exception 'already_reviewed'; end if;

  select left(regexp_replace(coalesce(name, 'Customer'),
           '[[:cntrl:]]', '', 'g'), 60)
    into v_name
  from public.profiles where id = v_uid;
  v_name := coalesce(nullif(trim(v_name), ''), 'Customer');

  insert into public.reviews
    (studio_id, customer_id, customer_name, rating, review_text)
  values (p_studio_id, v_uid, v_name, p_rating, v_text)
  returning * into v_review;

  select rating, review_count into v_rating, v_count
  from public.studios where id = p_studio_id;

  return jsonb_build_object(
    'review', to_jsonb(v_review) - 'customer_id',
    'studio_rating', v_rating,
    'studio_review_count', v_count);
exception when unique_violation then
  raise exception 'already_reviewed';
end;
$$;

revoke execute on function public.submit_review(
  uuid, integer, text)
  from public, anon;
grant execute on function public.submit_review(
  uuid, integer, text)
  to authenticated;

-- ------------------------------------------------------------
-- 8. REVOKE SENSITIVE COLUMNS FROM DIRECT TABLE READS
-- Column grants are the last lock: even a hand-written API
-- query cannot select these columns any more. Role-scoped
-- RPCs above are the only way to read them.
-- ------------------------------------------------------------
-- Studios: phone/whatsapp/owner_id/owner_name/rating_base are
-- NOT public. Customers get name/area/address/maps/hours etc.
revoke select on public.studios from anon, authenticated;
grant select (id, slug, name, area, city, address, pincode,
              maps_url, latitude, longitude, image_url,
              gallery_urls, about, tags, rating, review_count,
              distance_km, offer_text, open_time, close_time,
              hours_label, weekly_off, is_open, status,
              starting_price, created_at, updated_at)
  on public.studios to anon, authenticated;

-- Bookings: customer_mobile/customer_id/outcome_marked_by are
-- never directly readable. Safe columns stay selectable (RLS
-- still limits rows to own/own-studio/admin).
revoke select on public.bookings from anon, authenticated;
grant select (id, studio_id, service_id, barber_id,
              booking_code, customer_name, booking_date,
              slot_time, price, status, total_duration_min,
              service_names, customer_is_new, customer_note,
              partner_message, cancel_reason, cancel_note,
              cancelled_by, cancelled_at, outcome_marked_at,
              created_at, updated_at)
  on public.bookings to authenticated;

-- Reviews: customer_id is not public.
revoke select on public.reviews from anon, authenticated;
grant select (id, studio_id, customer_name, rating,
              review_text, created_at)
  on public.reviews to anon, authenticated;

-- Services/barbers: explicit public columns only (no future
-- column leaks by default).
revoke select on public.services from anon, authenticated;
grant select (id, studio_id, slug, name, description, price,
              duration_min, is_active, created_at)
  on public.services to anon, authenticated;
revoke select on public.barbers from anon, authenticated;
grant select (id, studio_id, slug, name, role,
              experience_label, rating, image_url, is_active,
              created_at)
  on public.barbers to anon, authenticated;

commit;

-- Verify (optional, run separately):
--   -- as a partner, this must FAIL with permission denied:
--   select customer_mobile from public.bookings limit 1;
--   select phone, whatsapp from public.studios limit 1;
--   -- partner_my_bookings() must have no mobile column;
--   -- admin_all_bookings() (as Hari) shows customer_mobile.
