-- ============================================================
-- MUDIZO — features batch 1
-- Run AFTER feedback.sql (migration 10), once, in the Supabase
-- SQL Editor, BEFORE pushing the matching frontend.
-- Safe to run again (idempotent).
--
-- Adds: favourite studios, book-for-family name, studio
-- holidays, partner review replies, admin daily report +
-- top studios. Privacy unchanged: partners never see customer
-- mobile; new tables are locked (RPC-only); free text passes
-- the contains_contact_info guard.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. NEW COLUMNS
-- ------------------------------------------------------------
alter table public.bookings
  add column if not exists booked_for_name text;
alter table public.reviews
  add column if not exists partner_reply text,
  add column if not exists partner_replied_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'bookings_booked_for_len'
                   and conrelid = 'public.bookings'::regclass) then
    alter table public.bookings
      add constraint bookings_booked_for_len
      check (booked_for_name is null
             or char_length(booked_for_name) between 2 and 60)
      not valid;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'reviews_partner_reply_len'
                   and conrelid = 'public.reviews'::regclass) then
    alter table public.reviews
      add constraint reviews_partner_reply_len
      check (partner_reply is null
             or char_length(partner_reply) <= 500) not valid;
  end if;
end $$;

grant select (booked_for_name) on public.bookings to authenticated;
grant select (partner_reply, partner_replied_at)
  on public.reviews to anon, authenticated;

-- ------------------------------------------------------------
-- 2. FAVOURITE STUDIOS (locked table, RPC only)
-- ------------------------------------------------------------
create table if not exists public.favourite_studios (
  customer_id uuid not null references public.profiles (id)
              on delete cascade,
  studio_id   uuid not null references public.studios (id)
              on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (customer_id, studio_id)
);
alter table public.favourite_studios enable row level security;
revoke all on public.favourite_studios
  from public, anon, authenticated;

create or replace function public.my_favourites()
returns table (studio_id uuid, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select f.studio_id, f.created_at
  from public.favourite_studios f
  where f.customer_id = auth.uid()
  order by f.created_at desc;
end; $$;
revoke execute on function public.my_favourites() from public, anon;
grant execute on function public.my_favourites() to authenticated;

create or replace function public.toggle_favourite(p_studio_id uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare v_exists boolean;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  if not exists (select 1 from public.studios
                 where id = p_studio_id and status = 'approved') then
    raise exception 'studio_not_found'; end if;
  select exists (select 1 from public.favourite_studios
                 where customer_id = auth.uid()
                   and studio_id = p_studio_id) into v_exists;
  if v_exists then
    delete from public.favourite_studios
    where customer_id = auth.uid() and studio_id = p_studio_id;
    return false;
  end if;
  insert into public.favourite_studios (customer_id, studio_id)
  values (auth.uid(), p_studio_id)
  on conflict do nothing;
  return true;
end; $$;
revoke execute on function public.toggle_favourite(uuid)
  from public, anon;
grant execute on function public.toggle_favourite(uuid)
  to authenticated;

-- ------------------------------------------------------------
-- 3. STUDIO HOLIDAYS (locked table, RPC only)
-- ------------------------------------------------------------
create table if not exists public.studio_holidays (
  studio_id    uuid not null references public.studios (id)
               on delete cascade,
  holiday_date date not null,
  reason       text check (reason is null
                           or char_length(reason) <= 120),
  created_by   uuid references public.profiles (id)
               on delete set null,
  created_at   timestamptz not null default now(),
  primary key (studio_id, holiday_date)
);
create index if not exists studio_holidays_date_idx
  on public.studio_holidays (holiday_date);
alter table public.studio_holidays enable row level security;
revoke all on public.studio_holidays
  from public, anon, authenticated;

-- Public read for approved studios only (customer slot picker).
create or replace function public.studio_holidays_range(
  p_from date, p_to date)
returns table (studio_id uuid, holiday_date date, reason text)
language sql stable security definer set search_path = public as $$
  select h.studio_id, h.holiday_date, h.reason
  from public.studio_holidays h
  join public.studios s on s.id = h.studio_id
  where s.status = 'approved'
    and h.holiday_date between
        coalesce(p_from, (now() at time zone 'Asia/Kolkata')::date)
        and coalesce(p_to,
          (now() at time zone 'Asia/Kolkata')::date + 60)
    and coalesce(p_to, p_from + 60) <= coalesce(p_from,
          (now() at time zone 'Asia/Kolkata')::date) + 92;
$$;
revoke execute on function public.studio_holidays_range(date, date)
  from public;
grant execute on function public.studio_holidays_range(date, date)
  to anon, authenticated;

create or replace function public.my_studio_holidays()
returns table (studio_id uuid, holiday_date date, reason text)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select h.studio_id, h.holiday_date, h.reason
  from public.studio_holidays h
  join public.studios s on s.id = h.studio_id
  where s.owner_id = auth.uid() or public.is_admin()
  order by h.holiday_date;
end; $$;
revoke execute on function public.my_studio_holidays()
  from public, anon;
grant execute on function public.my_studio_holidays()
  to authenticated;

create or replace function public.set_studio_holiday(
  p_studio_id uuid, p_date date, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_reason text := nullif(left(trim(regexp_replace(
    coalesce(p_reason, ''), '[[:cntrl:]]', '', 'g')), 120), '');
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  if not (public.is_admin() or public.owns_studio(p_studio_id)) then
    raise exception 'not_your_studio'; end if;
  if p_date is null or p_date < v_today - 1
     or p_date > v_today + 366 then
    raise exception 'invalid_holiday_date'; end if;
  if v_reason is not null
     and public.contains_contact_info(v_reason) then
    raise exception 'contact_info_not_allowed'; end if;
  insert into public.studio_holidays
    (studio_id, holiday_date, reason, created_by)
  values (p_studio_id, p_date, v_reason, auth.uid())
  on conflict (studio_id, holiday_date)
  do update set reason = excluded.reason,
                created_by = excluded.created_by;
  return jsonb_build_object('studio_id', p_studio_id,
    'holiday_date', p_date, 'reason', v_reason);
end; $$;
revoke execute on function public.set_studio_holiday(uuid, date, text)
  from public, anon;
grant execute on function public.set_studio_holiday(uuid, date, text)
  to authenticated;

create or replace function public.remove_studio_holiday(
  p_studio_id uuid, p_date date)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  if not (public.is_admin() or public.owns_studio(p_studio_id)) then
    raise exception 'not_your_studio'; end if;
  delete from public.studio_holidays
  where studio_id = p_studio_id and holiday_date = p_date;
  return found;
end; $$;
revoke execute on function public.remove_studio_holiday(uuid, date)
  from public, anon;
grant execute on function public.remove_studio_holiday(uuid, date)
  to authenticated;

-- ------------------------------------------------------------
-- 4. CREATE BOOKING: booked-for name + holiday block.
-- Same verified logic as security-hardening-3 (MDZ- prefix),
-- plus optional p_booked_for_name and studio_holiday check.
-- 8-argument calls keep working via the default.
-- ------------------------------------------------------------
drop function if exists public.create_booking_multi(
  uuid, uuid[], uuid, date, time, text, text, text) cascade;

create or replace function public.create_booking_multi(
  p_studio_id uuid, p_service_ids uuid[], p_barber_id uuid,
  p_date date, p_slot time, p_name text, p_mobile text,
  p_note text default null,
  p_booked_for_name text default null)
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
  v_booked_for text := nullif(trim(left(regexp_replace(
    coalesce(p_booked_for_name, ''), '[[:cntrl:]]', '', 'g'), 60)), '');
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
  if v_booked_for is not null and (char_length(v_booked_for) < 2
     or public.contains_contact_info(v_booked_for)) then
    raise exception 'invalid_booked_for_name'; end if;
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

  if exists (select 1 from public.studio_holidays hh
             where hh.studio_id = p_studio_id
               and hh.holiday_date = p_date) then
    raise exception 'studio_holiday'; end if;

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
    total_duration_min, service_names, customer_is_new, customer_note,
    booked_for_name)
  values (
    'MDZ-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    p_studio_id, p_service_ids[1], v_barber, v_uid,
    v_name, v_profile.mobile, p_date, p_slot, v_total_price,
    v_total_duration, left(v_service_names, 400),
    exists (select 1 from auth.users u
            where u.id = v_uid
              and u.created_at > now() - interval '24 hours')
    and not exists (select 1 from public.bookings b
                    where b.customer_id = v_uid), v_note, v_booked_for)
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
  uuid, uuid[], uuid, date, time, text, text, text, text)
  from public, anon;
grant execute on function public.create_booking_multi(
  uuid, uuid[], uuid, date, time, text, text, text, text)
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
-- 5. BOOKING READS: + booked_for_name (+ service_ids for
-- customer "Book again"). Privacy shape unchanged.
-- ------------------------------------------------------------
drop function if exists public.partner_my_bookings();
create function public.partner_my_bookings()
returns table (
  id uuid, studio_id uuid, service_id uuid, barber_id uuid,
  booking_code text, customer_name text, booked_for_name text,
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
         b.booking_code, b.customer_name, b.booked_for_name,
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

drop function if exists public.admin_all_bookings();
create function public.admin_all_bookings()
returns table (
  id uuid, studio_id uuid, service_id uuid, barber_id uuid,
  booking_code text, customer_id uuid, customer_name text,
  booked_for_name text, customer_mobile text,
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
         b.booked_for_name, b.customer_mobile,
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

drop function if exists public.customer_my_bookings();
create function public.customer_my_bookings()
returns table (
  id uuid, studio_id uuid, service_id uuid, barber_id uuid,
  booking_code text, customer_name text, booked_for_name text,
  customer_mobile text,
  booking_date date, slot_time time, price integer, status text,
  total_duration_min integer, service_names text,
  service_ids uuid[],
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
         b.booking_code, b.customer_name, b.booked_for_name,
         b.customer_mobile,
         b.booking_date, b.slot_time, b.price, b.status,
         b.total_duration_min, b.service_names,
         coalesce((select array_agg(bs.service_id
                       order by bs.sort_order)
                   from public.booking_services bs
                   where bs.booking_id = b.id),
                  array[b.service_id]),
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
-- 6. REVIEW REPLIES (partner replies on own studio reviews)
-- ------------------------------------------------------------
drop function if exists public.my_reviews();
create function public.my_reviews()
returns table (
  id uuid, studio_id uuid, rating integer,
  review_text text, partner_reply text,
  partner_replied_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select r.id, r.studio_id, r.rating, r.review_text,
         r.partner_reply, r.partner_replied_at, r.created_at
  from public.reviews r
  where r.customer_id = auth.uid()
  order by r.created_at desc;
end; $$;
revoke execute on function public.my_reviews() from public, anon;
grant execute on function public.my_reviews() to authenticated;

create or replace function public.partner_my_reviews()
returns table (
  id uuid, studio_id uuid, studio_name text,
  customer_name text, rating integer, review_text text,
  partner_reply text, partner_replied_at timestamptz,
  created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select r.id, r.studio_id, s.name, r.customer_name,
         r.rating, r.review_text, r.partner_reply,
         r.partner_replied_at, r.created_at
  from public.reviews r
  join public.studios s on s.id = r.studio_id
  where s.owner_id = auth.uid() or public.is_admin()
  order by r.created_at desc
  limit 200;
end; $$;
revoke execute on function public.partner_my_reviews()
  from public, anon;
grant execute on function public.partner_my_reviews()
  to authenticated;

create or replace function public.reply_to_review(
  p_review_id uuid, p_reply text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_reply text := nullif(left(trim(regexp_replace(
    coalesce(p_reply, ''), '[[:cntrl:]]', '', 'g')), 500), '');
  v_review public.reviews;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  if v_reply is not null
     and public.contains_contact_info(v_reply) then
    raise exception 'contact_info_not_allowed'; end if;
  select * into v_review from public.reviews
  where id = p_review_id for update;
  if not found then
    raise exception 'review_not_found'; end if;
  if not (public.is_admin()
          or public.owns_studio(v_review.studio_id)) then
    raise exception 'not_your_studio'; end if;
  update public.reviews
  set partner_reply = v_reply,
      partner_replied_at = case when v_reply is null
                                then null else now() end
  where id = p_review_id
  returning * into v_review;
  return jsonb_build_object('id', v_review.id,
    'partner_reply', v_review.partner_reply,
    'partner_replied_at', v_review.partner_replied_at);
end; $$;
revoke execute on function public.reply_to_review(uuid, text)
  from public, anon;
grant execute on function public.reply_to_review(uuid, text)
  to authenticated;

-- ------------------------------------------------------------
-- 7. ADMIN DAILY REPORT + TOP STUDIOS (admin only)
-- Income = pay-at-shop value of confirmed + completed
-- bookings on that booking_date (IST).
-- ------------------------------------------------------------
create or replace function public.admin_daily_report(
  p_date date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_date date := coalesce(p_date,
    (now() at time zone 'Asia/Kolkata')::date);
  v_top jsonb;
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  select jsonb_build_object(
           'studio_id', s.id, 'name', s.name, 'area', s.area,
           'bookings', count(b.id),
           'revenue', coalesce(sum(b.price), 0),
           'rating', s.rating)
    into v_top
  from public.bookings b
  join public.studios s on s.id = b.studio_id
  where b.booking_date = v_date and b.status <> 'cancelled'
  group by s.id, s.name, s.area, s.rating
  order by count(b.id) desc, sum(b.price) desc
  limit 1;
  return jsonb_build_object(
    'date', v_date,
    'bookings', (select count(*) from public.bookings
                 where booking_date = v_date
                   and status <> 'cancelled'),
    'confirmed', (select count(*) from public.bookings
                  where booking_date = v_date
                    and status = 'confirmed'),
    'completed', (select count(*) from public.bookings
                  where booking_date = v_date
                    and status = 'completed'),
    'cancelled', (select count(*) from public.bookings
                  where booking_date = v_date
                    and status = 'cancelled'),
    'no_show', (select count(*) from public.bookings
                where booking_date = v_date
                  and status = 'no_show'),
    'income', (select coalesce(sum(price), 0)
               from public.bookings
               where booking_date = v_date
                 and status in ('confirmed', 'completed')),
    'completed_income', (select coalesce(sum(price), 0)
               from public.bookings
               where booking_date = v_date
                 and status = 'completed'),
    'new_shops', (select count(*) from public.studios
                  where (created_at at time zone
                         'Asia/Kolkata')::date = v_date),
    'pending_shops', (select count(*) from public.studios
                      where status = 'pending'),
    'live_shops', (select count(*) from public.studios
                   where status = 'approved'),
    'feedback', (select count(*) from public.feedback
                 where (created_at at time zone
                        'Asia/Kolkata')::date = v_date),
    'new_feedback', (select count(*) from public.feedback
                     where status = 'new'),
    'reviews', (select count(*) from public.reviews
                where (created_at at time zone
                       'Asia/Kolkata')::date = v_date),
    'top_studio', v_top);
end; $$;
revoke execute on function public.admin_daily_report(date)
  from public, anon;
grant execute on function public.admin_daily_report(date)
  to authenticated;

create or replace function public.admin_top_studios(
  p_days integer default 30)
returns table (
  studio_id uuid, name text, area text, status text,
  rating numeric, review_count integer,
  bookings bigint, completed bigint, revenue bigint)
language plpgsql stable security definer set search_path = public as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 30), 1), 365);
  v_from date := (now() at time zone 'Asia/Kolkata')::date
                 - (v_days - 1);
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select s.id, s.name, s.area, s.status, s.rating,
         s.review_count,
         count(b.id) filter (where b.status <> 'cancelled'),
         count(b.id) filter (where b.status = 'completed'),
         coalesce(sum(b.price) filter
           (where b.status in ('confirmed', 'completed')), 0)
  from public.studios s
  left join public.bookings b
    on b.studio_id = s.id and b.booking_date >= v_from
  where s.status = 'approved'
  group by s.id, s.name, s.area, s.status, s.rating,
           s.review_count
  order by count(b.id) filter (where b.status <> 'cancelled') desc,
           coalesce(sum(b.price) filter
             (where b.status in ('confirmed', 'completed')), 0) desc,
           s.rating desc
  limit 10;
end; $$;
revoke execute on function public.admin_top_studios(integer)
  from public, anon;
grant execute on function public.admin_top_studios(integer)
  to authenticated;

commit;

-- Verify (optional, run separately):
--   select proname from pg_proc
--   where pronamespace = 'public'::regnamespace
--     and proname in ('toggle_favourite','my_favourites',
--       'set_studio_holiday','studio_holidays_range',
--       'reply_to_review','partner_my_reviews',
--       'admin_daily_report','admin_top_studios');
--   -- as anon these must FAIL with permission denied:
--   select * from public.favourite_studios limit 1;
--   select * from public.studio_holidays limit 1;
