-- ============================================================
-- HARI GROOMING STUDIO — multi-service booking
-- ============================================================
-- Run AFTER schema.sql, partner-admin-upgrade.sql,
-- customer-verification.sql, security-hardening-2.sql,
-- slot-availability.sql and reviews-rating.sql, once, in the
-- Supabase SQL Editor. Safe to run again (idempotent).
--
-- Why: one customer must be able to book several services in a
-- single visit (e.g. Haircut 30m + Beard Trim 20m + Head
-- Massage 25m = 75 mins). The barber is blocked for the FULL
-- total duration, so the next customer only gets slots after
-- the end time (10:00 start -> next free start 11:30 on the
-- 30-minute grid).
--
-- What this file adds:
--   * bookings.total_duration_min + bookings.service_names
--     (snapshot, backfilled for old single-service bookings);
--   * booking_services junction with a price/duration/name
--     snapshot per service (later price edits never change an
--     old booking). Readable only by the customer who booked,
--     the studio owner, or admin (RLS). No direct writes.
--   * create_booking_multi(... p_service_ids uuid[] ...) —
--     1..5 distinct active services of the SAME studio; price
--     and duration are summed server-side from the services
--     table (client can never tamper), overlap + closing-time
--     checks use the total duration. Every verification /
--     anti-fake / weekly-off / suspended / limit rule from
--     customer-verification.sql is kept exactly.
--   * The old create_booking(...) signature now delegates to
--     the multi version with a one-element array, so old
--     clients / single-service booking keep working.
--   * booked_slots() / slot_availability() return the TOTAL
--     duration, so SOLD calculation blocks the whole visit.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. BOOKING SNAPSHOT COLUMNS + BACKFILL
-- ------------------------------------------------------------
alter table public.bookings
  add column if not exists total_duration_min integer,
  add column if not exists service_names text;

update public.bookings b
set total_duration_min = coalesce(b.total_duration_min, sv.duration_min, 30),
    service_names = coalesce(b.service_names, sv.name)
from public.services sv
where sv.id = b.service_id
  and (b.total_duration_min is null or b.service_names is null);

update public.bookings
set total_duration_min = coalesce(total_duration_min, 30),
    service_names = coalesce(service_names, 'Service')
where total_duration_min is null or service_names is null;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'bookings_total_duration_range'
                   and conrelid = 'public.bookings'::regclass) then
    alter table public.bookings
      add constraint bookings_total_duration_range
      check (total_duration_min between 5 and 1200) not valid;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'bookings_service_names_len'
                   and conrelid = 'public.bookings'::regclass) then
    alter table public.bookings
      add constraint bookings_service_names_len
      check (service_names is null
             or char_length(service_names) between 1 and 400) not valid;
  end if;
end $$;

-- ------------------------------------------------------------
-- 2. BOOKING_SERVICES JUNCTION (snapshot per service)
-- ------------------------------------------------------------
create table if not exists public.booking_services (
  booking_id   uuid not null
               references public.bookings (id) on delete cascade,
  service_id   uuid references public.services (id) on delete set null,
  service_name text not null
               check (char_length(service_name) between 1 and 60),
  price        integer not null check (price between 0 and 10000),
  duration_min integer not null check (duration_min between 5 and 240),
  sort_order   integer not null default 0,
  primary key (booking_id, sort_order)
);
create index if not exists booking_services_booking_idx
  on public.booking_services (booking_id);

-- Backfill old single-service bookings (snapshot preserved on
-- re-runs: existing rows are never overwritten).
insert into public.booking_services
  (booking_id, service_id, service_name, price, duration_min, sort_order)
select b.id, b.service_id, sv.name, b.price,
       coalesce(sv.duration_min, 30), 0
from public.bookings b
join public.services sv on sv.id = b.service_id
where not exists (select 1 from public.booking_services bs
                  where bs.booking_id = b.id)
on conflict (booking_id, sort_order) do nothing;

alter table public.booking_services enable row level security;
revoke all on public.booking_services from public, anon, authenticated;
grant select on public.booking_services to authenticated;
drop policy if exists booking_services_select_own on public.booking_services;
create policy booking_services_select_own on public.booking_services
  for select to authenticated
  using (exists (
    select 1 from public.bookings b
    where b.id = booking_id
      and (b.customer_id = auth.uid()
           or public.owns_studio(b.studio_id)
           or public.is_admin())
  ));

-- ------------------------------------------------------------
-- 3. CREATE_BOOKING_MULTI (1..5 services, total time blocked)
-- ------------------------------------------------------------
create or replace function public.create_booking_multi(
  p_studio_id uuid, p_service_ids uuid[], p_barber_id uuid,
  p_date date, p_slot time, p_name text, p_mobile text)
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
    total_duration_min, service_names, customer_is_new)
  values (
    'HGS-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    p_studio_id, p_service_ids[1], v_barber, v_uid,
    v_name, v_profile.mobile, p_date, p_slot, v_total_price,
    v_total_duration, left(v_service_names, 400),
    exists (select 1 from auth.users u
            where u.id = v_uid
              and u.created_at > now() - interval '24 hours')
    and not exists (select 1 from public.bookings b
                    where b.customer_id = v_uid))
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
revoke execute on function public.create_booking_multi(uuid, uuid[], uuid, date, time, text, text)
  from public, anon;
grant execute on function public.create_booking_multi(uuid, uuid[], uuid, date, time, text, text)
  to authenticated;

-- Old single-service RPC delegates to the multi version, so
-- existing clients keep working with identical rules.
create or replace function public.create_booking(
  p_studio_id uuid, p_service_id uuid, p_barber_id uuid,
  p_date date, p_slot time, p_name text, p_mobile text)
returns public.bookings
language sql security definer set search_path = public as $$
  select public.create_booking_multi(
    p_studio_id, array[p_service_id], p_barber_id,
    p_date, p_slot, p_name, p_mobile);
$$;
revoke execute on function public.create_booking(uuid, uuid, uuid, date, time, text, text)
  from public, anon;
grant execute on function public.create_booking(uuid, uuid, uuid, date, time, text, text)
  to authenticated;

-- ------------------------------------------------------------
-- 4. AVAILABILITY RETURNS TOTAL DURATION (SOLD = whole visit)
-- ------------------------------------------------------------
drop function if exists public.booked_slots(uuid, date);
create function public.booked_slots(p_studio_id uuid, p_date date)
returns table (slot_time time, barber_id uuid, duration_min integer)
language sql stable security definer set search_path = public as $$
  select b.slot_time, b.barber_id,
         coalesce(b.total_duration_min, sv.duration_min, 30)
  from public.bookings b
  join public.studios s on s.id = b.studio_id and s.status = 'approved'
  left join public.services sv on sv.id = b.service_id
  where b.studio_id = p_studio_id
    and b.booking_date = p_date
    and p_date between (now() at time zone 'Asia/Kolkata')::date
                   and (now() at time zone 'Asia/Kolkata')::date + 30
    and b.status = 'confirmed';
$$;
revoke execute on function public.booked_slots(uuid, date) from public;
grant execute on function public.booked_slots(uuid, date)
  to anon, authenticated;

create or replace function public.slot_availability(p_date date)
returns table (studio_id uuid, slot_time time, barber_id uuid,
               duration_min integer)
language sql stable security definer set search_path = public as $$
  select b.studio_id, b.slot_time, b.barber_id,
         coalesce(b.total_duration_min, sv.duration_min, 30)
  from public.bookings b
  join public.studios s on s.id = b.studio_id and s.status = 'approved'
  left join public.services sv on sv.id = b.service_id
  where b.booking_date = p_date
    and p_date between (now() at time zone 'Asia/Kolkata')::date
                   and (now() at time zone 'Asia/Kolkata')::date + 30
    and b.status = 'confirmed';
$$;
revoke execute on function public.slot_availability(date) from public;
grant execute on function public.slot_availability(date)
  to anon, authenticated;

commit;

-- Verify (optional, run separately):
--   select column_name from information_schema.columns
--   where table_schema='public' and table_name='bookings'
--     and column_name in ('total_duration_min','service_names');
--   select count(*) from public.booking_services;
-- After a Cut+Trim+Massage booking, bookings.price /
-- total_duration_min must equal the sum of its
-- booking_services rows, and booked_slots must return the
-- total duration for that slot.
