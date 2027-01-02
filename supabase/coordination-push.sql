-- ============================================================
-- MUDIZO — booking coordination + push subscriptions (backend)
-- Run once in the Supabase SQL Editor, AFTER
-- fix-overlapping-services.sql (2027-01-02). Safe to run again
-- (idempotent). Backend only: no frontend change is included.
--
-- Adds:
--   * bookings.delay_minutes — partner-announced delay for a
--     booking (0..120, delay_15 adds 15, capped at 60 by RPC).
--     Informational only: slot_time does not move and overlap /
--     double-booking rules are unchanged.
--   * barbers.online_enabled — partner can take a barber
--     offline for new online bookings (default true). Public
--     read like the other barber columns; only
--     partner_set_barber_online() can change it (no direct
--     UPDATE grant). Walk-ins / quick blocks are exempt.
--   * booking_status_messages — locked table (RLS on, no
--     direct anon/authenticated access), RPC-only quick status
--     messages between the customer and the studio:
--       customer kinds: on_the_way, late_10, need_help
--       partner kinds:  chair_ready, delay_15
--     No free text, no names, no mobile numbers anywhere.
--   * push_subscriptions — Web Push endpoints per logged-in
--     user (own-row RLS). This migration only STORES
--     subscriptions; actually sending a push still needs a
--     server with VAPID keys (not part of this file).
--
-- RPCs (authenticated only; execute revoked from public/anon):
--   send_booking_status(p_booking_id uuid, p_kind text)
--     -> jsonb {id, booking_id, kind, sender_role,
--               created_at, delay_minutes}
--   booking_status_feed()
--     -> table (booking_id, kind, sender_role, created_at,
--               delay_minutes)  -- own bookings only, 7 days,
--               latest 100; delay_minutes is the booking's
--               CURRENT delay, repeated on each message row
--   partner_delay_next_slot(p_studio_id uuid,
--                           p_minutes integer default 15)
--     -> jsonb {booking_id, booking_date, slot_time,
--               delay_minutes}
--   partner_set_barber_online(p_barber_id uuid,
--                             p_enabled boolean)
--     -> jsonb {barber_id, studio_id, online_enabled}
--   save_push_subscription(p_endpoint text, p_p256dh text,
--                          p_auth text, p_app_role text)
--     -> jsonb {id, app_role, updated_at}
--   delete_push_subscription(p_endpoint text)
--     -> jsonb {deleted}
--
-- Error codes: login_required, invalid_kind,
--   booking_not_found, not_your_booking, not_your_studio,
--   booking_not_confirmed, status_window_closed,
--   status_rate_limited, no_upcoming_booking,
--   invalid_minutes, barber_not_found, invalid_enabled,
--   barber_offline (booking insert trigger),
--   invalid_push_subscription, invalid_app_role.
--
-- NOTE on create_booking_multi below: it is the full latest
-- definition copied from fix-overlapping-services.sql with ONE
-- change — the "any barber" pick also requires
-- online_enabled (marked inline). Without it, any-barber
-- booking could pick an offline barber (fewest bookings that
-- day) and then fail on the barber_offline trigger even while
-- another barber is free. If create_booking_multi is changed
-- again later, re-apply that one-line change to the new copy;
-- do not re-run this file after a newer booking fix without
-- checking, or it would restore this older function body.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. NEW COLUMNS
-- ------------------------------------------------------------
alter table public.bookings
  add column if not exists delay_minutes integer not null default 0;
-- If the column pre-existed nullable/without the check (partial
-- earlier run), normalise it; a no-op on a fresh column.
update public.bookings set delay_minutes = 0
where delay_minutes is null;
alter table public.bookings
  alter column delay_minutes set default 0,
  alter column delay_minutes set not null;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.bookings'::regclass
      and conname = 'bookings_delay_minutes_check'
  ) then
    alter table public.bookings
      add constraint bookings_delay_minutes_check
      check (delay_minutes between 0 and 120);
  end if;
end $$;

alter table public.barbers
  add column if not exists online_enabled boolean not null default true;
update public.barbers set online_enabled = true
where online_enabled is null;
alter table public.barbers
  alter column online_enabled set default true,
  alter column online_enabled set not null;

-- Column grants follow the existing conventions:
--   * barbers: explicit public columns (security-hardening-3),
--     so online_enabled is selectable by anon/authenticated
--     (RLS still limits rows); partners keep UPDATE only on
--     name/role/experience_label/image_url/is_active, so
--     online_enabled cannot be changed directly — RPC only.
--   * bookings: safe columns selectable by authenticated only
--     (RLS limits rows to own / own-studio / admin); no direct
--     UPDATE on bookings exists, delay_minutes included.
grant select (online_enabled) on public.barbers
  to anon, authenticated;
revoke update (online_enabled) on public.barbers
  from anon, authenticated;
grant select (delay_minutes) on public.bookings
  to authenticated;
revoke update (delay_minutes) on public.bookings
  from anon, authenticated;

-- ------------------------------------------------------------
-- 2. BOOKING STATUS MESSAGES (locked table, RPC only)
-- ------------------------------------------------------------
create table if not exists public.booking_status_messages (
  id          uuid primary key default gen_random_uuid(),
  booking_id  uuid not null references public.bookings (id)
              on delete cascade,
  sender_id   uuid references public.profiles (id)
              on delete set null,
  sender_role text not null
              check (sender_role in ('customer', 'partner')),
  kind        text not null
              check (kind in ('on_the_way', 'late_10', 'need_help',
                              'chair_ready', 'delay_15')),
  created_at  timestamptz not null default now(),
  -- Kind and role must agree, even if a future RPC is careless.
  constraint booking_status_messages_kind_role_check check (
    (sender_role = 'customer'
       and kind in ('on_the_way', 'late_10', 'need_help'))
    or (sender_role = 'partner'
       and kind in ('chair_ready', 'delay_15')))
);
create index if not exists booking_status_messages_booking_idx
  on public.booking_status_messages (booking_id, created_at desc);
create index if not exists booking_status_messages_sender_idx
  on public.booking_status_messages
     (booking_id, sender_id, created_at desc);
alter table public.booking_status_messages
  enable row level security;
revoke all on public.booking_status_messages
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 3. SEND A STATUS MESSAGE
-- Customer kinds: only the booking's own customer, never a
-- walk-in. Partner kinds: only the studio owner or an admin.
-- Booking must be confirmed, dated today/tomorrow (IST), and
-- its slot must not be more than 2 hours in the past.
-- Max 10 messages per hour per booking per sender.
-- delay_15 also adds 15 to bookings.delay_minutes (cap 60).
-- ------------------------------------------------------------
create or replace function public.send_booking_status(
  p_booking_id uuid, p_kind text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid     uuid := auth.uid();
  v_kind    text := lower(trim(coalesce(p_kind, '')));
  v_role    text;
  v_booking public.bookings;
  v_now_ist timestamp := (now() at time zone 'Asia/Kolkata');
  v_today   date := (now() at time zone 'Asia/Kolkata')::date;
  v_msg     public.booking_status_messages;
  v_delay   integer;
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  if v_kind in ('on_the_way', 'late_10', 'need_help') then
    v_role := 'customer';
  elsif v_kind in ('chair_ready', 'delay_15') then
    v_role := 'partner';
  else
    raise exception 'invalid_kind'; end if;
  if p_booking_id is null then
    raise exception 'booking_not_found'; end if;

  -- Serialise per booking+sender so parallel calls cannot race
  -- past the hourly rate limit or double-apply a delay.
  perform pg_advisory_xact_lock(
    hashtextextended('booking-status:' || p_booking_id::text
                     || ':' || v_uid::text, 0));

  select * into v_booking from public.bookings
  where id = p_booking_id for update;
  if not found then
    raise exception 'booking_not_found'; end if;

  if v_role = 'customer' then
    if v_booking.customer_id is distinct from v_uid
       or coalesce(v_booking.is_walk_in, false) then
      raise exception 'not_your_booking'; end if;
  else
    if not (public.is_admin()
            or public.owns_studio(v_booking.studio_id)) then
      raise exception 'not_your_studio'; end if;
  end if;

  if v_booking.status <> 'confirmed' then
    raise exception 'booking_not_confirmed'; end if;
  if v_booking.booking_date < v_today
     or v_booking.booking_date > v_today + 1
     or (v_booking.booking_date + v_booking.slot_time)
          < v_now_ist - interval '2 hours' then
    raise exception 'status_window_closed'; end if;

  if (select count(*) from public.booking_status_messages
      where booking_id = p_booking_id
        and sender_id = v_uid
        and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'status_rate_limited'; end if;

  v_delay := coalesce(v_booking.delay_minutes, 0);
  if v_kind = 'delay_15' then
    update public.bookings
    set delay_minutes = least(60, coalesce(delay_minutes, 0) + 15)
    where id = p_booking_id
    returning delay_minutes into v_delay;
  end if;

  insert into public.booking_status_messages
    (booking_id, sender_id, sender_role, kind)
  values (p_booking_id, v_uid, v_role, v_kind)
  returning * into v_msg;

  return jsonb_build_object(
    'id', v_msg.id,
    'booking_id', v_msg.booking_id,
    'kind', v_msg.kind,
    'sender_role', v_msg.sender_role,
    'created_at', v_msg.created_at,
    'delay_minutes', v_delay);
end; $$;
revoke execute on function public.send_booking_status(uuid, text)
  from public, anon;
grant execute on function public.send_booking_status(uuid, text)
  to authenticated;

-- ------------------------------------------------------------
-- 4. STATUS FEED FOR THE CALLER
-- Messages on the caller's own customer bookings OR bookings
-- of studios the caller owns, last 7 days, latest 100.
-- (Admins get no blanket view here — only their own bookings /
-- own studios, same as any other caller.)
-- ------------------------------------------------------------
create or replace function public.booking_status_feed()
returns table (
  booking_id uuid, kind text, sender_role text,
  created_at timestamptz, delay_minutes integer)
language plpgsql stable security definer
set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select m.booking_id, m.kind, m.sender_role, m.created_at,
         coalesce(b.delay_minutes, 0)
  from public.booking_status_messages m
  join public.bookings b on b.id = m.booking_id
  join public.studios s on s.id = b.studio_id
  where m.created_at >= now() - interval '7 days'
    and (b.customer_id = auth.uid() or s.owner_id = auth.uid())
  order by m.created_at desc, m.id desc
  limit 100;
end; $$;
revoke execute on function public.booking_status_feed()
  from public, anon;
grant execute on function public.booking_status_feed()
  to authenticated;

-- ------------------------------------------------------------
-- 5. PARTNER: DELAY THE NEXT UPCOMING BOOKING BY 15 MINUTES
-- Next confirmed non-walk-in booking today (IST) whose slot
-- started no more than 30 minutes ago. Adds 15 to its
-- delay_minutes (cap 60) and records a delay_15 message.
-- Only 15 is accepted (p_minutes kept for the frontend shape).
-- Same 10/hour/booking/sender cap as send_booking_status, so
-- repeated taps cannot spam the customer's feed.
-- ------------------------------------------------------------
create or replace function public.partner_delay_next_slot(
  p_studio_id uuid, p_minutes integer default 15)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid     uuid := auth.uid();
  v_now_ist timestamp := (now() at time zone 'Asia/Kolkata');
  v_today   date := (now() at time zone 'Asia/Kolkata')::date;
  v_booking public.bookings;
  v_delay   integer;
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  if p_minutes is null or p_minutes <> 15 then
    raise exception 'invalid_minutes'; end if;
  if p_studio_id is null
     or not (public.is_admin()
             or public.owns_studio(p_studio_id)) then
    raise exception 'not_your_studio'; end if;

  -- Same studio+day lock key as create_booking_multi /
  -- partner_quick_block, so a delay cannot interleave with a
  -- booking being created for today.
  perform pg_advisory_xact_lock(
    hashtextextended('booking:' || p_studio_id::text
                     || ':' || v_today::text, 0));

  select * into v_booking from public.bookings b
  where b.studio_id = p_studio_id
    and b.booking_date = v_today
    and b.status = 'confirmed'
    and not coalesce(b.is_walk_in, false)
    and (b.booking_date + b.slot_time)
          >= v_now_ist - interval '30 minutes'
  order by b.slot_time asc, b.created_at asc
  limit 1
  for update;
  if not found then
    raise exception 'no_upcoming_booking'; end if;

  if (select count(*) from public.booking_status_messages
      where booking_id = v_booking.id
        and sender_id = v_uid
        and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'status_rate_limited'; end if;

  update public.bookings
  set delay_minutes = least(60, coalesce(delay_minutes, 0) + 15)
  where id = v_booking.id
  returning delay_minutes into v_delay;

  insert into public.booking_status_messages
    (booking_id, sender_id, sender_role, kind)
  values (v_booking.id, v_uid, 'partner', 'delay_15');

  return jsonb_build_object(
    'booking_id', v_booking.id,
    'booking_date', v_booking.booking_date,
    'slot_time', v_booking.slot_time,
    'delay_minutes', v_delay);
end; $$;
revoke execute on function public.partner_delay_next_slot(
  uuid, integer) from public, anon;
grant execute on function public.partner_delay_next_slot(
  uuid, integer) to authenticated;

-- ------------------------------------------------------------
-- 6. PARTNER: TAKE A BARBER ONLINE / OFFLINE
-- Owner of the barber's studio, or admin. This RPC is the
-- only way to change online_enabled (no direct UPDATE grant).
-- Existing confirmed bookings for that barber are untouched.
-- ------------------------------------------------------------
create or replace function public.partner_set_barber_online(
  p_barber_id uuid, p_enabled boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_barber public.barbers;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  if p_enabled is null then
    raise exception 'invalid_enabled'; end if;
  select * into v_barber from public.barbers
  where id = p_barber_id for update;
  if not found then
    raise exception 'barber_not_found'; end if;
  if not (public.is_admin()
          or public.owns_studio(v_barber.studio_id)) then
    raise exception 'not_your_studio'; end if;

  update public.barbers
  set online_enabled = p_enabled
  where id = p_barber_id
  returning * into v_barber;

  return jsonb_build_object(
    'barber_id', v_barber.id,
    'studio_id', v_barber.studio_id,
    'online_enabled', v_barber.online_enabled);
end; $$;
revoke execute on function public.partner_set_barber_online(
  uuid, boolean) from public, anon;
grant execute on function public.partner_set_barber_online(
  uuid, boolean) to authenticated;

-- ------------------------------------------------------------
-- 7. OFFLINE BARBER CANNOT TAKE NEW ONLINE BOOKINGS
-- Before-insert guard: any non-walk-in booking naming an
-- offline barber is rejected with 'barber_offline'. This
-- covers an explicitly chosen barber in create_booking_multi
-- (and the single-service create_booking, which delegates to
-- it) and any other insert path. Walk-ins and partner quick
-- blocks (is_walk_in = true) are exempt: the partner is
-- physically there. The any-barber pick is fixed in section 8
-- so it never selects an offline barber in the first place.
-- Known limits: reschedule_booking() UPDATEs barber_id, so
-- this insert trigger does not cover rescheduling onto an
-- offline barber; waitlist capacity checks also still count
-- offline barbers. Both need their own follow-up patch.
-- ------------------------------------------------------------
create or replace function public.guard_barber_online()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not coalesce(new.is_walk_in, false)
     and new.barber_id is not null
     and exists (select 1 from public.barbers b
                 where b.id = new.barber_id
                   and not b.online_enabled) then
    raise exception 'barber_offline';
  end if;
  return new;
end; $$;
revoke execute on function public.guard_barber_online()
  from public, anon, authenticated;
drop trigger if exists bookings_barber_online_guard
  on public.bookings;
create trigger bookings_barber_online_guard
  before insert on public.bookings
  for each row execute function public.guard_barber_online();

-- ------------------------------------------------------------
-- 8. create_booking_multi: ANY-BARBER PICK SKIPS OFFLINE
-- Full copy of the fix-overlapping-services.sql definition;
-- the only change is "and b.online_enabled" in the any-barber
-- selection (marked inline). An explicitly chosen offline
-- barber still reaches the insert and fails there with
-- 'barber_offline' from the section 7 trigger.
-- ------------------------------------------------------------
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

  -- Serialise booking creation per account BEFORE counting,
  -- so parallel calls (any studio/date) cannot race past the
  -- anti-fake limits below. Mobile is unique per account, so
  -- the account lock also covers the per-mobile counts.
  perform pg_advisory_xact_lock(
    hashtextextended('customer-booking:' || v_uid::text, 0));

  -- Anti-fake limits, per account AND per mobile. Active =
  -- confirmed AND slot still in the future (IST). Cancelled,
  -- completed, no-show and expired earlier-today bookings do
  -- not count. Reschedule never calls this function.
  if (select count(*) from public.bookings
      where (customer_id = v_uid or customer_mobile = v_profile.mobile)
        and status = 'confirmed'
        and (booking_date > v_today
             or (booking_date = v_today and slot_time > v_now))) >= 2 then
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

  -- One service, one time: no two selected services may cover
  -- the same component (combo/package vs single included).
  if exists (
    select 1
    from unnest(p_service_ids) with ordinality as a(id, ord)
    join unnest(p_service_ids) with ordinality as b(id, ord)
      on a.ord < b.ord
    join public.services sa on sa.id = a.id
    join public.services sb on sb.id = b.id
    where public.service_components(sa.name)
          && public.service_components(sb.name)
  ) then
    raise exception 'overlapping_services'; end if;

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
      and b.online_enabled  -- coordination-push: skip offline barbers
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

-- ------------------------------------------------------------
-- 9. PUSH SUBSCRIPTIONS (own-row RLS, no anon)
-- One row per browser/device endpoint. Re-saving the same
-- endpoint (same device, maybe a different account now signed
-- in) transfers the row to the caller and refreshes the keys.
-- At most the 10 most recently updated subscriptions per user
-- are kept; older ones are pruned on save.
-- ------------------------------------------------------------
create table if not exists public.push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id)
             on delete cascade,
  endpoint   text not null unique
             check (char_length(endpoint) between 10 and 2048),
  p256dh     text not null
             check (char_length(p256dh) between 20 and 512),
  auth       text not null
             check (char_length(auth) between 8 and 512),
  app_role   text not null
             check (app_role in ('customer', 'partner')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id, updated_at desc);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from public, anon;
grant select, insert, update, delete
  on public.push_subscriptions to authenticated;

drop policy if exists push_subscriptions_select_own
  on public.push_subscriptions;
create policy push_subscriptions_select_own
  on public.push_subscriptions
  for select to authenticated
  using (user_id = auth.uid());
drop policy if exists push_subscriptions_insert_own
  on public.push_subscriptions;
create policy push_subscriptions_insert_own
  on public.push_subscriptions
  for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists push_subscriptions_update_own
  on public.push_subscriptions;
create policy push_subscriptions_update_own
  on public.push_subscriptions
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
drop policy if exists push_subscriptions_delete_own
  on public.push_subscriptions;
create policy push_subscriptions_delete_own
  on public.push_subscriptions
  for delete to authenticated
  using (user_id = auth.uid());

drop trigger if exists push_subscriptions_touch
  on public.push_subscriptions;
create trigger push_subscriptions_touch
  before update on public.push_subscriptions
  for each row execute function public.touch_updated_at();

create or replace function public.save_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_app_role text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid      uuid := auth.uid();
  v_endpoint text := trim(coalesce(p_endpoint, ''));
  v_p256dh   text := trim(coalesce(p_p256dh, ''));
  v_auth     text := trim(coalesce(p_auth, ''));
  v_role     text := lower(trim(coalesce(p_app_role, '')));
  v_sub      public.push_subscriptions;
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  if v_role not in ('customer', 'partner') then
    raise exception 'invalid_app_role'; end if;
  if char_length(v_endpoint) not between 10 and 2048
     or v_endpoint !~ '^https://[^[:space:]]+$'
     or char_length(v_p256dh) not between 20 and 512
     or v_p256dh !~ '^[A-Za-z0-9_+/=-]+$'
     or char_length(v_auth) not between 8 and 512
     or v_auth !~ '^[A-Za-z0-9_+/=-]+$' then
    raise exception 'invalid_push_subscription'; end if;

  insert into public.push_subscriptions
    (user_id, endpoint, p256dh, auth, app_role)
  values (v_uid, v_endpoint, v_p256dh, v_auth, v_role)
  on conflict (endpoint) do update
    set user_id = excluded.user_id,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        app_role = excluded.app_role,
        updated_at = now()
  returning * into v_sub;

  -- Keep only the caller's 10 freshest subscriptions.
  delete from public.push_subscriptions
  where user_id = v_uid
    and id not in (
      select id from public.push_subscriptions
      where user_id = v_uid
      order by updated_at desc, created_at desc, id desc
      limit 10);

  return jsonb_build_object(
    'id', v_sub.id,
    'app_role', v_sub.app_role,
    'updated_at', v_sub.updated_at);
end; $$;
revoke execute on function public.save_push_subscription(
  text, text, text, text) from public, anon;
grant execute on function public.save_push_subscription(
  text, text, text, text) to authenticated;

-- Deleting someone else's endpoint and deleting a missing
-- endpoint both return {deleted: false} (no existence leak).
create or replace function public.delete_push_subscription(
  p_endpoint text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_deleted integer;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  delete from public.push_subscriptions
  where endpoint = trim(coalesce(p_endpoint, ''))
    and user_id = auth.uid();
  get diagnostics v_deleted = row_count;
  return jsonb_build_object('deleted', v_deleted > 0);
end; $$;
revoke execute on function public.delete_push_subscription(text)
  from public, anon;
grant execute on function public.delete_push_subscription(text)
  to authenticated;

commit;

-- Verify (optional, run separately):
--   -- columns exist, defaults 0 / true:
--   select column_name, column_default, is_nullable
--   from information_schema.columns
--   where table_schema = 'public'
--     and ((table_name = 'bookings'
--             and column_name = 'delay_minutes')
--       or (table_name = 'barbers'
--             and column_name = 'online_enabled'));
--   -- as anon/authenticated this must FAIL (permission denied):
--   select * from public.booking_status_messages limit 1;
--   -- as anon this must FAIL; as a user it shows only own rows:
--   select * from public.push_subscriptions limit 1;
--   -- new RPCs exist (expect 6 rows):
--   select proname from pg_proc
--   where pronamespace = 'public'::regnamespace
--     and proname in ('send_booking_status',
--       'booking_status_feed', 'partner_delay_next_slot',
--       'partner_set_barber_online', 'save_push_subscription',
--       'delete_push_subscription');
