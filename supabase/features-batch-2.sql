-- ============================================================
-- MUDIZO — features batch 2
-- Run AFTER features-batch-1.sql (migration 11), once, in the
-- Supabase SQL Editor, BEFORE pushing the matching frontend.
-- Safe to run again (idempotent).
--
-- Adds: slot waitlist (join a sold slot; first in queue is
-- flagged "notified" in-app for 30 minutes when a cancellation
-- frees the slot — no push server, so the customer sees it in
-- My Bookings), partner walk-in entry (blocks the slot like a
-- normal booking, no customer mobile needed or shown), and a
-- partner customer list (names + visit history, never mobile).
-- Privacy unchanged: new table is locked (RPC-only); free text
-- passes the contains_contact_info guard.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. WALK-IN FLAG ON BOOKINGS
-- Walk-ins have no account and no mobile, so customer_mobile
-- becomes nullable — but ONLY for walk-ins. Every normal
-- booking still requires a valid mobile (check below), and
-- create_booking_multi still enforces the verified profile
-- mobile server-side.
-- ------------------------------------------------------------
alter table public.bookings
  add column if not exists is_walk_in boolean not null default false;

alter table public.bookings
  alter column customer_mobile drop not null;

do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.bookings'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%customer_mobile%'
  loop
    execute format('alter table public.bookings drop constraint %I',
                   r.conname);
  end loop;
  alter table public.bookings
    add constraint bookings_customer_mobile_check
    check (customer_mobile is null
           or customer_mobile ~ '^[6-9][0-9]{9}$');
  alter table public.bookings
    add constraint bookings_mobile_required_check
    check (is_walk_in or customer_mobile is not null);
end $$;

grant select (is_walk_in, booked_for_name)
  on public.bookings to authenticated;

-- ------------------------------------------------------------
-- 2. SLOT WAITLIST (locked table, RPC only)
-- ------------------------------------------------------------
create table if not exists public.slot_waitlist (
  id                 uuid primary key default gen_random_uuid(),
  customer_id        uuid not null references public.profiles (id)
                     on delete cascade,
  studio_id          uuid not null references public.studios (id)
                     on delete cascade,
  barber_id          uuid references public.barbers (id)
                     on delete set null,
  service_ids        uuid[] not null,
  service_names      text,
  total_duration_min integer not null check (total_duration_min > 0),
  total_price        integer not null check (total_price >= 0),
  booking_date       date not null,
  slot_time          time not null,
  status             text not null default 'waiting'
                     check (status in ('waiting', 'notified',
                                       'claimed', 'cancelled',
                                       'expired')),
  notified_at        timestamptz,
  claim_deadline     timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists slot_waitlist_queue_idx
  on public.slot_waitlist (studio_id, booking_date, status, created_at);
create index if not exists slot_waitlist_customer_idx
  on public.slot_waitlist (customer_id, status);
alter table public.slot_waitlist enable row level security;
revoke all on public.slot_waitlist from public, anon, authenticated;

-- Is there capacity for a waitlist entry right now? Specific
-- barber must be free for the whole duration; "any barber"
-- needs at least one active barber free for the whole duration.
create or replace function public.waitlist_slot_free(
  p_studio_id uuid, p_barber_id uuid, p_date date,
  p_slot time, p_duration integer)
returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when p_barber_id is not null then not exists (
      select 1 from public.bookings bk
      left join public.services sv on sv.id = bk.service_id
      where bk.barber_id = p_barber_id
        and bk.booking_date = p_date
        and bk.status = 'confirmed'
        and bk.slot_time < p_slot + make_interval(mins => p_duration)
        and p_slot < bk.slot_time + make_interval(
              mins => coalesce(bk.total_duration_min,
                               sv.duration_min, 30)))
    else exists (
      select 1 from public.barbers b
      where b.studio_id = p_studio_id and b.is_active
        and not exists (
          select 1 from public.bookings bk
          left join public.services sv on sv.id = bk.service_id
          where bk.barber_id = b.id
            and bk.booking_date = p_date
            and bk.status = 'confirmed'
            and bk.slot_time < p_slot + make_interval(mins => p_duration)
            and p_slot < bk.slot_time + make_interval(
                  mins => coalesce(bk.total_duration_min,
                                   sv.duration_min, 30))))
  end;
$$;
revoke execute on function public.waitlist_slot_free(
  uuid, uuid, date, time, integer) from public, anon, authenticated;

-- Promote the queue for one studio+date: expire stale entries,
-- mark entries the customer already booked as claimed, then
-- flag the earliest waiting entries whose slot is now free as
-- "notified" with a 30-minute claim window (never past the
-- slot time). A notified entry holds its place: later entries
-- overlapping the same time are not promoted until it expires
-- or is claimed/cancelled. Called after every cancellation
-- and whenever a customer reads their waitlist.
create or replace function public.promote_waitlist(
  p_studio_id uuid, p_date date)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_now_ist timestamp := (now() at time zone 'Asia/Kolkata');
  w record;
begin
  perform pg_advisory_xact_lock(
    hashtextextended('waitlist:' || p_studio_id::text
                     || ':' || p_date::text, 0));

  -- Slot time passed, or claim window over: expire.
  update public.slot_waitlist
  set status = 'expired', updated_at = now()
  where studio_id = p_studio_id and booking_date = p_date
    and status in ('waiting', 'notified')
    and ((booking_date + slot_time) <= v_now_ist
         or (status = 'notified' and claim_deadline is not null
             and claim_deadline <= now()));

  -- Customer already booked this studio/date/slot: claimed.
  update public.slot_waitlist wl
  set status = 'claimed', updated_at = now()
  where wl.studio_id = p_studio_id and wl.booking_date = p_date
    and wl.status in ('waiting', 'notified')
    and exists (select 1 from public.bookings b
                where b.customer_id = wl.customer_id
                  and b.studio_id = wl.studio_id
                  and b.booking_date = wl.booking_date
                  and b.slot_time = wl.slot_time
                  and b.status = 'confirmed');

  for w in
    select * from public.slot_waitlist
    where studio_id = p_studio_id and booking_date = p_date
      and status = 'waiting'
    order by created_at, id
  loop
    -- Someone ahead is already notified for an overlapping
    -- time: first-come holds the slot until their window ends.
    if exists (
      select 1 from public.slot_waitlist n
      where n.studio_id = p_studio_id and n.booking_date = p_date
        and n.status = 'notified' and n.id <> w.id
        and n.slot_time < w.slot_time
              + make_interval(mins => w.total_duration_min)
        and w.slot_time < n.slot_time
              + make_interval(mins => n.total_duration_min)
    ) then
      continue;
    end if;
    if public.waitlist_slot_free(w.studio_id, w.barber_id,
         w.booking_date, w.slot_time, w.total_duration_min) then
      update public.slot_waitlist
      set status = 'notified', notified_at = now(),
          claim_deadline = least(
            now() + interval '30 minutes',
            ((w.booking_date + w.slot_time)
              at time zone 'Asia/Kolkata')),
          updated_at = now()
      where id = w.id;
    end if;
  end loop;
end; $$;
revoke execute on function public.promote_waitlist(uuid, date)
  from public, anon, authenticated;

create or replace function public.join_waitlist(
  p_studio_id uuid, p_service_ids uuid[], p_barber_id uuid,
  p_date date, p_slot time)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_studio public.studios;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_now time := (now() at time zone 'Asia/Kolkata')::time;
  v_count integer;
  v_total_price integer;
  v_total_duration integer;
  v_service_names text;
  v_entry public.slot_waitlist;
  v_position integer;
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  select * into v_profile from public.profiles where id = v_uid;
  if not found or v_profile.mobile is null then
    raise exception 'mobile_required'; end if;
  if v_profile.booking_blocked_until is not null
     and v_profile.booking_blocked_until > now() then
    raise exception 'booking_blocked'; end if;
  if p_date < v_today or (p_date = v_today and p_slot <= v_now) then
    raise exception 'slot_in_past'; end if;
  if p_date > v_today + 30 then
    raise exception 'date_too_far'; end if;
  if extract(minute from p_slot) not in (0, 30)
     or extract(second from p_slot) <> 0 then
    raise exception 'invalid_slot'; end if;
  if p_service_ids is null or cardinality(p_service_ids) = 0 then
    raise exception 'invalid_services'; end if;
  if cardinality(p_service_ids) > 5 then
    raise exception 'too_many_services'; end if;
  if exists (select 1 from unnest(p_service_ids) as x(id)
             where x.id is null) then
    raise exception 'invalid_services'; end if;
  if (select count(distinct x.id) from unnest(p_service_ids) as x(id))
       <> cardinality(p_service_ids) then
    raise exception 'duplicate_service'; end if;

  -- Rate limits: max 3 active waitlist entries, 5 joins/day.
  if (select count(*) from public.slot_waitlist
      where customer_id = v_uid
        and status in ('waiting', 'notified')) >= 3 then
    raise exception 'waitlist_limit'; end if;
  if (select count(*) from public.slot_waitlist
      where customer_id = v_uid
        and (created_at at time zone 'Asia/Kolkata')::date
            = v_today) >= 5 then
    raise exception 'waitlist_daily_limit'; end if;

  perform pg_advisory_xact_lock(
    hashtextextended('booking:' || p_studio_id::text
                     || ':' || p_date::text, 0));

  select * into v_studio from public.studios where id = p_studio_id;
  if not found or v_studio.status <> 'approved'
     or not v_studio.is_open then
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
  if p_barber_id is not null and not exists (
    select 1 from public.barbers
    where id = p_barber_id and studio_id = p_studio_id
      and is_active) then
    raise exception 'barber_not_found'; end if;

  select count(*), coalesce(sum(sv.price), 0),
         coalesce(sum(sv.duration_min), 0),
         string_agg(sv.name, ' + ' order by x.ord)
    into v_count, v_total_price, v_total_duration, v_service_names
  from unnest(p_service_ids) with ordinality as x(id, ord)
  join public.services sv
    on sv.id = x.id and sv.studio_id = p_studio_id and sv.is_active;
  if v_count <> cardinality(p_service_ids) then
    raise exception 'service_not_found'; end if;
  if p_slot < v_studio.open_time
     or p_slot + make_interval(mins => v_total_duration)
          > v_studio.close_time then
    raise exception 'slot_outside_hours'; end if;

  -- Already in this queue: return the existing entry.
  select * into v_entry from public.slot_waitlist
  where customer_id = v_uid and studio_id = p_studio_id
    and booking_date = p_date and slot_time = p_slot
    and status in ('waiting', 'notified')
  order by created_at limit 1;
  if found then
    select count(*) + 1 into v_position
    from public.slot_waitlist
    where studio_id = p_studio_id and booking_date = p_date
      and slot_time = p_slot
      and status in ('waiting', 'notified')
      and created_at < v_entry.created_at;
    return jsonb_build_object('id', v_entry.id,
      'status', v_entry.status, 'position', v_position,
      'already_waitlisted', true);
  end if;

  -- Waitlist is only for sold slots. If it is free, book it.
  if public.waitlist_slot_free(p_studio_id, p_barber_id,
       p_date, p_slot, v_total_duration) then
    raise exception 'slot_available'; end if;

  insert into public.slot_waitlist (
    customer_id, studio_id, barber_id, service_ids,
    service_names, total_duration_min, total_price,
    booking_date, slot_time)
  values (
    v_uid, p_studio_id, p_barber_id, p_service_ids,
    left(v_service_names, 400), v_total_duration, v_total_price,
    p_date, p_slot)
  returning * into v_entry;

  select count(*) into v_position
  from public.slot_waitlist
  where studio_id = p_studio_id and booking_date = p_date
    and slot_time = p_slot
    and status in ('waiting', 'notified')
    and created_at <= v_entry.created_at;
  return jsonb_build_object('id', v_entry.id,
    'status', v_entry.status, 'position', v_position,
    'already_waitlisted', false);
end; $$;
revoke execute on function public.join_waitlist(
  uuid, uuid[], uuid, date, time) from public, anon;
grant execute on function public.join_waitlist(
  uuid, uuid[], uuid, date, time) to authenticated;

create or replace function public.my_waitlist()
returns table (
  id uuid, studio_id uuid, studio_name text, studio_area text,
  studio_slug text, barber_id uuid, barber_name text,
  service_ids uuid[], service_names text,
  total_duration_min integer, total_price integer,
  booking_date date, slot_time time, status text,
  "position" integer, notified_at timestamptz,
  claim_deadline timestamptz, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  -- Lazy promotion: reading the waitlist also expires stale
  -- entries and flags newly-free slots for the queue.
  for r in
    select distinct wl.studio_id, wl.booking_date
    from public.slot_waitlist wl
    where wl.customer_id = auth.uid()
      and wl.status in ('waiting', 'notified')
  loop
    perform public.promote_waitlist(r.studio_id, r.booking_date);
  end loop;
  return query
  select w.id, w.studio_id, s.name, s.area, s.slug,
         w.barber_id, br.name, w.service_ids, w.service_names,
         w.total_duration_min, w.total_price,
         w.booking_date, w.slot_time, w.status,
         (select count(*)::integer from public.slot_waitlist q
          where q.studio_id = w.studio_id
            and q.booking_date = w.booking_date
            and q.slot_time = w.slot_time
            and q.status in ('waiting', 'notified')
            and q.created_at <= w.created_at),
         w.notified_at, w.claim_deadline, w.created_at
  from public.slot_waitlist w
  join public.studios s on s.id = w.studio_id
  left join public.barbers br on br.id = w.barber_id
  where w.customer_id = auth.uid()
    and (w.status in ('waiting', 'notified')
         or w.created_at > now() - interval '7 days')
  order by case w.status when 'notified' then 0
                         when 'waiting' then 1 else 2 end,
           w.booking_date, w.slot_time, w.created_at
  limit 20;
end; $$;
revoke execute on function public.my_waitlist() from public, anon;
grant execute on function public.my_waitlist() to authenticated;

create or replace function public.cancel_waitlist(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_entry public.slot_waitlist;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  update public.slot_waitlist
  set status = 'cancelled', updated_at = now()
  where id = p_id and customer_id = auth.uid()
    and status in ('waiting', 'notified')
  returning * into v_entry;
  if not found then
    raise exception 'waitlist_not_found'; end if;
  -- Next person in queue may now be promoted.
  perform public.promote_waitlist(v_entry.studio_id,
                                  v_entry.booking_date);
  return jsonb_build_object('id', v_entry.id,
                            'status', 'cancelled');
end; $$;
revoke execute on function public.cancel_waitlist(uuid)
  from public, anon;
grant execute on function public.cancel_waitlist(uuid)
  to authenticated;

-- Called by the customer app right after a successful booking
-- made from a notified waitlist entry.
create or replace function public.claim_waitlist(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_entry public.slot_waitlist;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  update public.slot_waitlist
  set status = 'claimed', updated_at = now()
  where id = p_id and customer_id = auth.uid()
    and status in ('waiting', 'notified')
  returning * into v_entry;
  if not found then
    raise exception 'waitlist_not_found'; end if;
  return jsonb_build_object('id', v_entry.id,
                            'status', 'claimed');
end; $$;
revoke execute on function public.claim_waitlist(uuid)
  from public, anon;
grant execute on function public.claim_waitlist(uuid)
  to authenticated;

-- ------------------------------------------------------------
-- 3. CANCELLATIONS PROMOTE THE WAITLIST
-- Same bodies as before, plus promote_waitlist() after the
-- slot is freed. Partner cancel also: walk-ins can be
-- cancelled any time today and do not count towards the
-- partner's 3-per-day cancel limit.
-- ------------------------------------------------------------
drop function if exists public.cancel_own_booking(uuid);
create function public.cancel_own_booking(
  p_booking_id uuid)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_booking public.bookings;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_now time := (now() at time zone 'Asia/Kolkata')::time;
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  perform set_config('app.booking_cancel_rpc', '1', true);
  update public.bookings
  set status = 'cancelled',
      cancelled_by = 'customer',
      cancelled_at = now()
  where id = p_booking_id
    and customer_id = v_uid
    and status = 'confirmed'
    and (booking_date > v_today
         or (booking_date = v_today and slot_time > v_now))
  returning * into v_booking;
  if not found then
    raise exception 'booking_not_cancellable'; end if;
  perform public.promote_waitlist(v_booking.studio_id,
                                  v_booking.booking_date);
  return v_booking;
end; $$;
revoke execute on function public.cancel_own_booking(uuid)
  from public, anon;
grant execute on function public.cancel_own_booking(uuid)
  to authenticated;

drop function if exists public.cancel_my_booking(text, text);
create function public.cancel_my_booking(
  p_code text, p_mobile text)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare
  v_booking public.bookings;
begin
  perform set_config('app.booking_cancel_rpc', '1', true);
  update public.bookings
  set status = 'cancelled',
      cancelled_by = 'customer',
      cancelled_at = now()
  where booking_code = upper(trim(p_code))
    and customer_mobile = p_mobile
    and status = 'confirmed'
    and (booking_date + slot_time)
        > (now() at time zone 'Asia/Kolkata')
  returning * into v_booking;
  if not found then
    raise exception 'booking_not_cancellable'; end if;
  perform public.promote_waitlist(v_booking.studio_id,
                                  v_booking.booking_date);
  return v_booking;
end; $$;
revoke execute on function public.cancel_my_booking(text, text)
  from public;
grant execute on function public.cancel_my_booking(text, text)
  to anon, authenticated;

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
  -- Walk-ins can be cancelled any time on the day (the customer
  -- is in the shop); normal bookings only before slot time.
  if v_booking.status <> 'confirmed'
     or (not v_booking.is_walk_in
         and (v_booking.booking_date + v_booking.slot_time)
             <= (now() at time zone 'Asia/Kolkata'))
     or (v_booking.is_walk_in
         and v_booking.booking_date
             < (now() at time zone 'Asia/Kolkata')::date) then
    raise exception 'booking_not_cancellable'; end if;

  if not v_is_admin and not v_booking.is_walk_in then
    perform pg_advisory_xact_lock(
      hashtextextended('partner-cancel:' || auth.uid()::text, 0));
    select count(*) into v_count
    from public.bookings b
    join public.studios s on s.id = b.studio_id
    where s.owner_id = auth.uid()
      and b.cancelled_by = 'partner'
      and not b.is_walk_in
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
  perform public.promote_waitlist(v_booking.studio_id,
                                  v_booking.booking_date);
  -- Never return the full row: it contains customer_mobile,
  -- which partners must not see (admin uses admin_all_bookings).
  return jsonb_build_object('id', v_booking.id,
    'status', v_booking.status,
    'cancel_reason', v_booking.cancel_reason,
    'cancelled_by', v_booking.cancelled_by);
end; $$;
revoke execute on function public.partner_cancel_booking(
  uuid, text, text) from public, anon;
grant execute on function public.partner_cancel_booking(
  uuid, text, text) to authenticated;

-- ------------------------------------------------------------
-- 4. PARTNER WALK-IN ENTRY
-- Creates a confirmed booking for today that blocks the slot
-- exactly like an online booking. No account, no mobile.
-- Overlap rules are the same as create_booking_multi.
-- ------------------------------------------------------------
create or replace function public.partner_add_walk_in(
  p_studio_id uuid, p_service_ids uuid[],
  p_barber_id uuid default null, p_slot time default null,
  p_name text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_studio public.studios;
  v_barber uuid := p_barber_id;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_slot time := coalesce(p_slot,
    date_trunc('minute',
      (now() at time zone 'Asia/Kolkata'))::time);
  v_name text := coalesce(
    nullif(trim(left(regexp_replace(coalesce(p_name, ''),
      '[[:cntrl:]]', '', 'g'), 60)), ''), 'Walk-in customer');
  v_count integer;
  v_total_price integer;
  v_total_duration integer;
  v_service_names text;
  v_booking public.bookings;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  if not (public.is_admin() or public.owns_studio(p_studio_id)) then
    raise exception 'not_your_studio'; end if;
  if char_length(v_name) < 2
     or public.contains_contact_info(v_name) then
    raise exception 'invalid_name'; end if;
  if p_service_ids is null or cardinality(p_service_ids) = 0 then
    raise exception 'invalid_services'; end if;
  if cardinality(p_service_ids) > 5 then
    raise exception 'too_many_services'; end if;
  if exists (select 1 from unnest(p_service_ids) as x(id)
             where x.id is null) then
    raise exception 'invalid_services'; end if;
  if (select count(distinct x.id) from unnest(p_service_ids) as x(id))
       <> cardinality(p_service_ids) then
    raise exception 'duplicate_service'; end if;

  perform pg_advisory_xact_lock(
    hashtextextended('booking:' || p_studio_id::text
                     || ':' || v_today::text, 0));

  select * into v_studio from public.studios where id = p_studio_id;
  if not found then
    raise exception 'studio_not_found'; end if;

  select count(*), coalesce(sum(sv.price), 0),
         coalesce(sum(sv.duration_min), 0),
         string_agg(sv.name, ' + ' order by x.ord)
    into v_count, v_total_price, v_total_duration, v_service_names
  from unnest(p_service_ids) with ordinality as x(id, ord)
  join public.services sv
    on sv.id = x.id and sv.studio_id = p_studio_id and sv.is_active;
  if v_count <> cardinality(p_service_ids) then
    raise exception 'service_not_found'; end if;

  if v_barber is null then
    select b.id into v_barber from public.barbers b
    where b.studio_id = p_studio_id and b.is_active
      and not exists (
        select 1 from public.bookings bk
        left join public.services sv on sv.id = bk.service_id
        where bk.barber_id = b.id and bk.booking_date = v_today
          and bk.status = 'confirmed'
          and bk.slot_time < v_slot
                + make_interval(mins => v_total_duration)
          and v_slot < bk.slot_time + make_interval(
                mins => coalesce(bk.total_duration_min,
                                 sv.duration_min, 30)))
    order by (select count(*) from public.bookings bk2
              where bk2.barber_id = b.id
                and bk2.booking_date = v_today
                and bk2.status = 'confirmed'), b.created_at
    limit 1;
    if v_barber is null then raise exception 'slot_full'; end if;
  else
    if not exists (select 1 from public.barbers
      where id = v_barber and studio_id = p_studio_id
        and is_active) then
      raise exception 'barber_not_found'; end if;
    if exists (
      select 1 from public.bookings bk
      left join public.services sv on sv.id = bk.service_id
      where bk.barber_id = v_barber and bk.booking_date = v_today
        and bk.status = 'confirmed'
        and bk.slot_time < v_slot
              + make_interval(mins => v_total_duration)
        and v_slot < bk.slot_time + make_interval(
              mins => coalesce(bk.total_duration_min,
                               sv.duration_min, 30))) then
      raise exception 'slot_full'; end if;
  end if;

  insert into public.bookings (
    booking_code, studio_id, service_id, barber_id, customer_id,
    customer_name, customer_mobile, booking_date, slot_time,
    price, total_duration_min, service_names, is_walk_in)
  values (
    'MDZ-' || upper(substr(replace(gen_random_uuid()::text,
                                   '-', ''), 1, 12)),
    p_studio_id, p_service_ids[1], v_barber, null,
    v_name, null, v_today, v_slot,
    v_total_price, v_total_duration, left(v_service_names, 400),
    true)
  returning * into v_booking;

  insert into public.booking_services
    (booking_id, service_id, service_name, price, duration_min,
     sort_order)
  select v_booking.id, sv.id, sv.name, sv.price, sv.duration_min,
         (x.ord - 1)::integer
  from unnest(p_service_ids) with ordinality as x(id, ord)
  join public.services sv on sv.id = x.id;

  return jsonb_build_object(
    'id', v_booking.id, 'booking_code', v_booking.booking_code,
    'studio_id', v_booking.studio_id,
    'barber_id', v_booking.barber_id,
    'customer_name', v_booking.customer_name,
    'booking_date', v_booking.booking_date,
    'slot_time', v_booking.slot_time, 'price', v_booking.price,
    'status', v_booking.status, 'is_walk_in', true,
    'total_duration_min', v_booking.total_duration_min,
    'service_names', v_booking.service_names);
exception when unique_violation then
  raise exception 'slot_full';
end; $$;
revoke execute on function public.partner_add_walk_in(
  uuid, uuid[], uuid, time, text) from public, anon;
grant execute on function public.partner_add_walk_in(
  uuid, uuid[], uuid, time, text) to authenticated;

-- Complete / no-show: same as security-hardening-3, except
-- walk-ins can be completed any time today (service may finish
-- before the entered end time) and can never be no-show
-- (no account/mobile to block).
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
  if not (public.is_admin()
          or public.owns_studio(v_booking.studio_id)) then
    raise exception 'not_your_studio'; end if;
  if v_booking.status <> 'confirmed' then
    raise exception 'booking_not_confirmed'; end if;
  if v_booking.is_walk_in and p_outcome = 'no_show' then
    raise exception 'invalid_outcome'; end if;
  if not v_booking.is_walk_in
     and (v_booking.booking_date > v_today
          or (v_booking.booking_date = v_today
              and v_booking.slot_time > v_now)) then
    raise exception 'booking_not_started'; end if;
  if v_booking.is_walk_in and v_booking.booking_date > v_today then
    raise exception 'booking_not_started'; end if;

  perform set_config('app.booking_outcome_rpc', '1', true);
  update public.bookings
  set status = p_outcome,
      outcome_marked_at = now(),
      outcome_marked_by = v_uid,
      partner_message = coalesce(v_message, partner_message)
  where id = p_booking_id
  returning * into v_booking;

  if p_outcome = 'no_show'
     and v_booking.customer_mobile is not null then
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
end; $$;
revoke execute on function public.mark_booking_outcome(
  uuid, text, text) from public, anon;
grant execute on function public.mark_booking_outcome(
  uuid, text, text) to authenticated;

-- ------------------------------------------------------------
-- 5. PARTNER CUSTOMER LIST (name + history, never mobile)
-- ------------------------------------------------------------
create or replace function public.partner_customer_list(
  p_studio_id uuid)
returns table (
  customer_name text, is_walk_in boolean,
  total_bookings bigint, completed_visits bigint,
  last_visit date, first_visit date,
  total_spent bigint, is_repeat boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  if not (public.is_admin() or public.owns_studio(p_studio_id)) then
    raise exception 'not_your_studio'; end if;
  return query
  select max(b.customer_name),
         bool_and(b.is_walk_in),
         count(*) filter (where b.status <> 'cancelled'),
         count(*) filter (where b.status = 'completed'),
         max(b.booking_date) filter (where b.status = 'completed'),
         min(b.booking_date) filter (where b.status <> 'cancelled'),
         coalesce(sum(b.price)
                  filter (where b.status = 'completed'), 0),
         count(*) filter (where b.status = 'completed') >= 2
  from public.bookings b
  where b.studio_id = p_studio_id
  group by coalesce(b.customer_id::text,
                    'walkin:' || lower(trim(b.customer_name)))
  having count(*) filter (where b.status <> 'cancelled') > 0
  order by max(b.booking_date) desc nulls last,
           count(*) filter (where b.status = 'completed') desc
  limit 500;
end; $$;
revoke execute on function public.partner_customer_list(uuid)
  from public, anon;
grant execute on function public.partner_customer_list(uuid)
  to authenticated;

-- ------------------------------------------------------------
-- 6. BOOKING READS: + is_walk_in (privacy shape unchanged)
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
  is_walk_in boolean,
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
         b.outcome_marked_at, b.created_at, b.is_walk_in,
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
  is_walk_in boolean,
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
         b.outcome_marked_at, b.created_at, b.is_walk_in,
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

commit;

-- Verify (optional, run separately):
--   select * from public.slot_waitlist limit 1;
--     -- as anon/authenticated: permission denied
--   -- partner_my_bookings() shows is_walk_in, no mobile column
--   -- partner_customer_list(<own studio>) has no mobile column
