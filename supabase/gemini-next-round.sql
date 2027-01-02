-- ============================================================
-- MUDIZO — Gemini next round (2027-01-02)
-- Run once in Supabase SQL Editor, after fix-any-barber-online.sql.
-- 1. app_config: global show_demo toggle (admin only writes).
-- 2. Idempotent partner actions: double-tap Complete / delay /
--    chair-ready returns already=true instead of error/double.
-- Soft-delete intentionally NOT added: delete flows, FKs and
-- audit already rely on hard delete + delete-request approval;
-- a deleted_at flag would need every query/RPC audited first.
-- ============================================================
begin;

create table if not exists public.app_config (
  key text primary key,
  value boolean not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.app_config(key, value) values ('show_demo', true)
on conflict (key) do nothing;
alter table public.app_config enable row level security;
drop policy if exists app_config_read on public.app_config;
create policy app_config_read on public.app_config
  for select to anon, authenticated using (true);
revoke insert, update, delete on public.app_config from anon, authenticated;
grant select on public.app_config to anon, authenticated;

create or replace function public.admin_set_show_demo(p_show boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin_only'; end if;
  insert into public.app_config(key, value, updated_at, updated_by)
  values ('show_demo', coalesce(p_show, true), now(), auth.uid())
  on conflict (key) do update
    set value = excluded.value, updated_at = now(), updated_by = auth.uid();
  return coalesce(p_show, true);
end; $$;
revoke execute on function public.admin_set_show_demo(boolean) from public, anon;
grant execute on function public.admin_set_show_demo(boolean) to authenticated;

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
  if v_booking.status = p_outcome then
    return jsonb_build_object('booking', to_jsonb(v_booking)
      - 'customer_mobile' - 'customer_id',
      'no_show_count', 0, 'blocked_until', null, 'already', true);
  end if;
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
revoke execute on function public.mark_booking_outcome(uuid, text, text) from public, anon;
grant execute on function public.mark_booking_outcome(uuid, text, text) to authenticated;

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
  -- Idempotent double-tap within 60s for delay/chair_ready.
  if v_kind in ('delay_15','chair_ready') and exists (
      select 1 from public.booking_status_messages
      where booking_id = p_booking_id and sender_id = v_uid
        and kind = v_kind
        and created_at > now() - interval '60 seconds') then
    select * into v_msg from public.booking_status_messages
    where booking_id = p_booking_id and sender_id = v_uid
      and kind = v_kind order by created_at desc limit 1;
    return jsonb_build_object('id', v_msg.id,
      'booking_id', v_msg.booking_id, 'kind', v_msg.kind,
      'sender_role', v_msg.sender_role,
      'created_at', v_msg.created_at,
      'delay_minutes', v_delay, 'already', true);
  end if;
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
revoke execute on function public.send_booking_status(uuid, text) from public, anon;
grant execute on function public.send_booking_status(uuid, text) to authenticated;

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

  -- Idempotent double-tap: same sender delayed this booking in
  -- the last 60s and it was not undone -> return current state.
  if exists (select 1 from public.booking_status_messages
      where booking_id = v_booking.id and sender_id = v_uid
        and kind = 'delay_15'
        and created_at > now() - interval '60 seconds') then
    return jsonb_build_object('booking_id', v_booking.id,
      'booking_date', v_booking.booking_date,
      'slot_time', v_booking.slot_time,
      'delay_minutes', coalesce(v_booking.delay_minutes, 0),
      'already', true);
  end if;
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
revoke execute on function public.partner_delay_next_slot(uuid, integer) from public, anon;
grant execute on function public.partner_delay_next_slot(uuid, integer) to authenticated;

commit;
