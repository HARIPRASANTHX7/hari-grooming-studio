-- ============================================================
-- HARI GROOMING STUDIO — customer verification migration
-- ============================================================
-- Run AFTER schema.sql and partner-admin-upgrade.sql, once, in
-- the Supabase SQL Editor. Safe to run again (idempotent).
--
-- Why: guests could book with any name + mobile, so fake /
-- unwanted bookings with random numbers were possible. Now:
--   * browsing studios stays public (no login);
--   * booking requires a logged-in account (Google login on the
--     customer site; Supabase Auth verifies the identity);
--   * the mobile number is saved once on the account profile,
--     is unique across accounts, and can be changed only once
--     every 30 days (set_customer_mobile RPC);
--   * create_booking() requires login, a VERIFIED email, and
--     the booking mobile matching the profile mobile;
--   * anti-fake limits: max 2 active/upcoming bookings and
--     max 3 bookings created per IST day, per account AND per
--     mobile;
--   * no-show system: partner marks past bookings completed /
--     no_show; 2 no-shows block the account + mobile for
--     30 days (admin can unblock);
--   * a first booking from an account under 24h old is flagged
--     customer_is_new so the partner sees "New customer";
--   * legacy guest bookings can still be viewed/cancelled with
--     booking code + mobile (get_my_booking/cancel_my_booking
--     are unchanged).
--
-- NOTE: the mobile number itself is NOT OTP-verified (that
-- needs a paid SMS/WhatsApp provider). Google identity is the
-- verification; the unique + 30-day-locked mobile stops people
-- booking under a different number every time.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. PROFILE: mobile change tracking + one mobile per account
-- ------------------------------------------------------------
alter table public.profiles
  add column if not exists mobile_changed_at timestamptz,
  add column if not exists booking_blocked_until timestamptz,
  add column if not exists no_show_cleared_at timestamptz;

-- Mobile-level block: survives account deletion, so deleting
-- and recreating an account with the same number does not
-- escape a no-show block. No grants/policies: RPCs only.
create table if not exists public.blocked_mobiles (
  mobile        text primary key check (mobile ~ '^[6-9][0-9]{9}$'),
  blocked_until timestamptz not null,
  reason        text,
  created_at    timestamptz not null default now()
);
alter table public.blocked_mobiles enable row level security;
revoke all on public.blocked_mobiles from public, anon, authenticated;

-- Booking outcome / trust columns.
alter table public.bookings
  add column if not exists customer_is_new boolean not null default false,
  add column if not exists outcome_marked_at timestamptz,
  add column if not exists outcome_marked_by uuid;

-- Bookings gain the 'no_show' status.
do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.bookings'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%status%'
      and pg_get_constraintdef(oid) like '%confirmed%'
  loop
    execute format('alter table public.bookings drop constraint %I', r.conname);
  end loop;
  alter table public.bookings add constraint bookings_status_check
    check (status in ('confirmed', 'cancelled', 'completed', 'no_show'));
end $$;

-- Status guard: confirmed -> cancelled/completed/no_show only,
-- and only through the RPCs (they set a transaction-local flag).
create or replace function public.guard_booking_status()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    if not (old.status = 'confirmed'
            and new.status in ('cancelled', 'completed', 'no_show')) then
      raise exception 'invalid_status_change';
    end if;
    if auth.uid() is not null
       and coalesce(current_setting('app.booking_cancel_rpc', true), '') <> '1'
       and coalesce(current_setting('app.booking_outcome_rpc', true), '') <> '1' then
      raise exception 'status_via_rpc_only';
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists bookings_guard_status on public.bookings;
create trigger bookings_guard_status before update on public.bookings
  for each row execute function public.guard_booking_status();
revoke execute on function public.guard_booking_status()
  from public, anon, authenticated;
-- create_booking() below reads studios.weekly_off (added by
-- partner-admin-upgrade.sql); guard so this file never breaks
-- if it is ever run first by mistake.
alter table public.studios
  add column if not exists weekly_off text;

-- Existing duplicate mobiles (if any): keep the number on the
-- oldest / most-privileged profile, clear it from the others so
-- the unique index below can be created. Cleared users simply
-- save their mobile again on the customer site.
with ranked as (
  select id,
         row_number() over (
           partition by mobile
           order by case role when 'admin' then 0
                              when 'partner' then 1
                              else 2 end,
                    created_at, id) as rn
  from public.profiles
  where mobile is not null
)
update public.profiles p
set mobile = null, mobile_changed_at = null
from ranked r
where p.id = r.id and r.rn > 1;

create unique index if not exists profiles_mobile_unique
  on public.profiles (mobile)
  where mobile is not null;

-- Direct profile updates can no longer touch the mobile number
-- (or the change timestamp / role). Mobile changes go through
-- set_customer_mobile() below, which enforces the 30-day rule.
revoke update on public.profiles from authenticated;
grant update (name) on public.profiles to authenticated;

-- Belt and braces: even if a future grant re-opens the column,
-- a logged-in user cannot change their own mobile directly.
-- The RPC sets a transaction-local flag to pass this guard;
-- SQL-editor / service-role sessions (auth.uid() is null) are
-- unaffected, so Hari can still fix a number manually.
create or replace function public.guard_profile_mobile()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.mobile is distinct from old.mobile
     and auth.uid() is not null
     and coalesce(current_setting('hgp.allow_mobile_change', true), '') <> '1' then
    raise exception 'mobile_change_via_rpc';
  end if;
  return new;
end;
$$;
drop trigger if exists profiles_guard_mobile on public.profiles;
create trigger profiles_guard_mobile
  before update of mobile on public.profiles
  for each row execute function public.guard_profile_mobile();
revoke execute on function public.guard_profile_mobile()
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 2. SET / CHANGE MY MOBILE (once, then once per 30 days)
-- ------------------------------------------------------------
-- Also creates the profile row if the signup trigger missed it
-- (role defaults to 'customer'; an existing partner/admin role
-- is never overwritten). Returns the updated profile.
create or replace function public.set_customer_mobile(
  p_mobile text, p_name text default null)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_name text := nullif(trim(coalesce(p_name, '')), '');
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  if coalesce(p_mobile, '') !~ '^[6-9][0-9]{9}$' then
    raise exception 'invalid_mobile'; end if;
  if v_name is not null and char_length(v_name) not between 2 and 60 then
    raise exception 'invalid_name'; end if;

  insert into public.profiles (id, name)
  select v_uid,
         left(coalesce(v_name,
                  u.raw_user_meta_data ->> 'full_name',
                  u.raw_user_meta_data ->> 'name',
                  split_part(u.email, '@', 1)), 60)
  from auth.users u where u.id = v_uid
  on conflict (id) do nothing;

  select * into v_profile from public.profiles
  where id = v_uid for update;
  if not found then
    raise exception 'profile_not_found'; end if;

  -- Same number again: only the display name may change.
  if v_profile.mobile = p_mobile then
    if v_name is not null and v_name is distinct from v_profile.name then
      update public.profiles set name = v_name
      where id = v_uid returning * into v_profile;
    end if;
    return v_profile;
  end if;

  -- Changing an already-saved number: once per 30 days.
  if v_profile.mobile is not null
     and v_profile.mobile_changed_at is not null
     and v_profile.mobile_changed_at > now() - interval '30 days' then
    raise exception 'mobile_change_too_soon'; end if;

  if exists (select 1 from public.profiles
             where mobile = p_mobile and id <> v_uid) then
    raise exception 'mobile_already_used'; end if;

  perform set_config('hgp.allow_mobile_change', '1', true);
  update public.profiles
  set mobile = p_mobile,
      mobile_changed_at = now(),
      name = coalesce(v_name, name)
  where id = v_uid
  returning * into v_profile;
  return v_profile;
exception when unique_violation then
  raise exception 'mobile_already_used';
end;
$$;
revoke execute on function public.set_customer_mobile(text, text)
  from public, anon;
grant execute on function public.set_customer_mobile(text, text)
  to authenticated;

-- ------------------------------------------------------------
-- 3. CREATE_BOOKING: LOGIN + PROFILE MOBILE REQUIRED
-- ------------------------------------------------------------
-- Same as the partner-admin-upgrade version (weekly-off,
-- suspended/closed studios, duration overlap, slot lock),
-- with verification added at the top and per-account limits.
create or replace function public.create_booking(
  p_studio_id uuid, p_service_id uuid, p_barber_id uuid,
  p_date date, p_slot time, p_name text, p_mobile text)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_name text;
  v_studio public.studios; v_service public.services;
  v_barber uuid := p_barber_id;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_now time := (now() at time zone 'Asia/Kolkata')::time;
  v_booking public.bookings;
begin
  -- Verification: no guest bookings any more.
  if v_uid is null then
    raise exception 'login_required'; end if;
  select * into v_profile from public.profiles where id = v_uid;
  if not found or v_profile.mobile is null then
    raise exception 'mobile_required'; end if;
  if coalesce(p_mobile, '') <> v_profile.mobile then
    raise exception 'mobile_mismatch'; end if;
  -- Verified email only: a throwaway unverified account
  -- cannot book. Google accounts are email-verified.
  if not exists (
    select 1 from auth.users u
    where u.id = v_uid
      and (u.email_confirmed_at is not null
           or coalesce((u.raw_user_meta_data ->> 'email_verified')::boolean, false))
  ) then
    raise exception 'email_not_verified'; end if;
  -- No-show block (account-level and mobile-level).
  if v_profile.booking_blocked_until is not null
     and v_profile.booking_blocked_until > now() then
    raise exception 'booking_blocked'; end if;
  if exists (select 1 from public.blocked_mobiles
             where mobile = v_profile.mobile
               and blocked_until > now()) then
    raise exception 'booking_blocked'; end if;
  -- Booking name comes from the verified profile, not free text.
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
  -- Anti-fake limits, per account AND per mobile:
  -- max 2 active/upcoming bookings, max 3 created per IST day.
  if (select count(*) from public.bookings
      where (customer_id = v_uid or customer_mobile = v_profile.mobile)
        and status = 'confirmed' and booking_date >= v_today) >= 2 then
    raise exception 'too_many_bookings'; end if;
  if (select count(*) from public.bookings
      where (customer_id = v_uid or customer_mobile = v_profile.mobile)
        and (created_at at time zone 'Asia/Kolkata')::date = v_today) >= 3 then
    raise exception 'daily_booking_limit'; end if;

  -- Serialize booking creation per studio+day so two parallel
  -- requests cannot both pass the overlap check (race).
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
  if p_slot < v_studio.open_time or p_slot >= v_studio.close_time then
    raise exception 'slot_outside_hours'; end if;
  select * into v_service from public.services
  where id = p_service_id and studio_id = p_studio_id and is_active;
  if not found then raise exception 'service_not_found'; end if;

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
    customer_name, customer_mobile, booking_date, slot_time, price,
    customer_is_new)
  values (
    'HGS-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    p_studio_id, p_service_id, v_barber, v_uid,
    v_name, v_profile.mobile, p_date, p_slot, v_service.price,
    -- Flag only: first booking from an account under 24h old.
    exists (select 1 from auth.users u
            where u.id = v_uid
              and u.created_at > now() - interval '24 hours')
    and not exists (select 1 from public.bookings b
                    where b.customer_id = v_uid))
  returning * into v_booking;
  return v_booking;
exception when unique_violation then
  raise exception 'slot_full';
end; $$;
revoke execute on function public.create_booking(uuid, uuid, uuid, date, time, text, text)
  from public, anon;
grant execute on function public.create_booking(uuid, uuid, uuid, date, time, text, text)
  to authenticated;

-- Direct table inserts stay admin-only (security-fix policy);
-- restate it so this file is safe even if run out of order.
drop policy if exists bookings_insert_customer on public.bookings;
create policy bookings_insert_customer on public.bookings
  for insert to authenticated
  with check (public.is_admin());

-- ------------------------------------------------------------
-- 4. CANCEL MY OWN ACCOUNT BOOKING
-- ------------------------------------------------------------
-- Works even after the customer changed their mobile number
-- (the legacy code+mobile cancel would not match old rows).
alter table public.bookings
  add column if not exists cancelled_by text,
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancel_reason text,
  add column if not exists cancel_note text;

create or replace function public.cancel_own_booking(p_booking_id uuid)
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
  return v_booking;
end;
$$;
revoke execute on function public.cancel_own_booking(uuid)
  from public, anon;
grant execute on function public.cancel_own_booking(uuid)
  to authenticated;


-- ------------------------------------------------------------
-- 5. NO-SHOW / COMPLETED MARKING (partner or admin)
-- ------------------------------------------------------------
-- Partner reports a fake/no-show customer by marking the past
-- booking 'no_show'. 2 no-shows (since last admin unblock)
-- block the account + mobile for 30 days.
create or replace function public.mark_booking_outcome(
  p_booking_id uuid, p_outcome text)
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
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  if p_outcome not in ('completed', 'no_show') then
    raise exception 'invalid_outcome'; end if;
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
      outcome_marked_by = v_uid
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
    'booking', to_jsonb(v_booking),
    'no_show_count', v_no_shows,
    'blocked_until', v_blocked_until);
end;
$$;
revoke execute on function public.mark_booking_outcome(uuid, text)
  from public, anon;
grant execute on function public.mark_booking_outcome(uuid, text)
  to authenticated;

-- ------------------------------------------------------------
-- 6. ADMIN: BLOCKED CUSTOMERS + UNBLOCK
-- ------------------------------------------------------------
create or replace function public.admin_list_blocked_customers()
returns table (
  profile_id uuid, name text, mobile text,
  blocked_until timestamptz, no_show_count bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select p.id, p.name, p.mobile, p.booking_blocked_until,
         (select count(*) from public.bookings b
          where b.status = 'no_show'
            and (b.customer_id = p.id or b.customer_mobile = p.mobile)
            and (p.no_show_cleared_at is null
                 or b.outcome_marked_at > p.no_show_cleared_at))
  from public.profiles p
  where p.booking_blocked_until is not null
    and p.booking_blocked_until > now()
  union all
  select null::uuid, null::text, bm.mobile, bm.blocked_until,
         (select count(*) from public.bookings b
          where b.status = 'no_show' and b.customer_mobile = bm.mobile)
  from public.blocked_mobiles bm
  where bm.blocked_until > now()
    and not exists (select 1 from public.profiles p
                    where p.mobile = bm.mobile
                      and p.booking_blocked_until > now())
  order by 4 desc;
end;
$$;
revoke execute on function public.admin_list_blocked_customers()
  from public, anon;
grant execute on function public.admin_list_blocked_customers()
  to authenticated;

create or replace function public.admin_unblock_customer(
  p_profile_id uuid default null, p_mobile text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare v_mobile text := p_mobile;
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  if p_profile_id is not null then
    select mobile into v_mobile from public.profiles
    where id = p_profile_id;
    update public.profiles
    set booking_blocked_until = null, no_show_cleared_at = now()
    where id = p_profile_id;
  end if;
  if v_mobile is not null then
    delete from public.blocked_mobiles where mobile = v_mobile;
    update public.profiles
    set booking_blocked_until = null, no_show_cleared_at = now()
    where mobile = v_mobile;
  end if;
end;
$$;
revoke execute on function public.admin_unblock_customer(uuid, text)
  from public, anon;
grant execute on function public.admin_unblock_customer(uuid, text)
  to authenticated;

commit;

-- ============================================================
-- Done. Verify (optional, run separately in the SQL editor):
--   select column_name from information_schema.columns
--   where table_schema='public' and table_name='profiles'
--     and column_name = 'mobile_changed_at';
--   select indexname from pg_indexes
--   where tablename='profiles' and indexname='profiles_mobile_unique';
-- See supabase/README.md, "Customer verification migration".
-- ============================================================
