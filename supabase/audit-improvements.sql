-- ============================================================
-- MUDIZO — audit improvements (reschedule booking)
-- Idempotent. Run once in Supabase SQL Editor, after
-- data-polish.sql (migration 13). Frontend expects:
--   reschedule_booking(p_booking_id, p_date, p_slot,
--                      p_barber_id)
-- Rules (same family as create_booking_multi):
--   * logged-in owner of the booking only
--   * confirmed, future, non-walk-in bookings only
--   * new slot future IST, 30-min grid, within 30 days
--   * studio approved/open, not weekly-off, not holiday
--   * whole visit fits opening hours, no barber overlap
--     (own current slot excluded, so same-time is a no-op)
--   * max 3 reschedules per booking
--   * freeing the old slot promotes the waiting list
--   * partner sees the updated date/time (same booking row,
--     same MDZ code); customer mobile stays hidden from
--     partners (existing RPCs unchanged)
-- ============================================================

alter table public.bookings
  add column if not exists reschedule_count integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'bookings_reschedule_count_check'
      and conrelid = 'public.bookings'::regclass
  ) then
    alter table public.bookings
      add constraint bookings_reschedule_count_check
      check (reschedule_count between 0 and 3);
  end if;
end $$;

create or replace function public.reschedule_booking(
  p_booking_id uuid, p_date date, p_slot time,
  p_barber_id uuid default null)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_booking public.bookings;
  v_studio public.studios;
  v_barber uuid;
  v_duration integer;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_now time := (now() at time zone 'Asia/Kolkata')::time;
  v_old_date date;
begin
  if v_uid is null then
    raise exception 'login_required'; end if;

  select * into v_booking from public.bookings
  where id = p_booking_id for update;
  if not found or v_booking.customer_id is distinct from v_uid then
    raise exception 'booking_not_found'; end if;
  if v_booking.status <> 'confirmed' then
    raise exception 'booking_not_reschedulable'; end if;
  if coalesce(v_booking.is_walk_in, false) then
    raise exception 'booking_not_reschedulable'; end if;
  if v_booking.booking_date < v_today
     or (v_booking.booking_date = v_today
         and v_booking.slot_time <= v_now) then
    raise exception 'booking_not_reschedulable'; end if;
  if coalesce(v_booking.reschedule_count, 0) >= 3 then
    raise exception 'reschedule_limit'; end if;
  if p_date < v_today or (p_date = v_today and p_slot <= v_now) then
    raise exception 'slot_in_past'; end if;
  if p_date > v_today + 30 then
    raise exception 'date_too_far'; end if;
  if extract(minute from p_slot) not in (0, 30)
     or extract(second from p_slot) <> 0 then
    raise exception 'invalid_slot'; end if;

  v_old_date := v_booking.booking_date;
  v_duration := coalesce(v_booking.total_duration_min, 30);

  -- Serialize against booking creation for both days.
  perform pg_advisory_xact_lock(hashtextextended(
    'booking:' || v_booking.studio_id::text || ':' || v_old_date::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(
    'booking:' || v_booking.studio_id::text || ':' || p_date::text, 0));

  select * into v_studio from public.studios
  where id = v_booking.studio_id;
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
             where hh.studio_id = v_booking.studio_id
               and hh.holiday_date = p_date) then
    raise exception 'studio_holiday'; end if;
  if p_slot < v_studio.open_time
     or p_slot + make_interval(mins => v_duration)
          > v_studio.close_time then
    raise exception 'slot_outside_hours'; end if;

  -- Barber: explicit choice, else keep current barber if free,
  -- else first free barber (same fairness order as creation).
  if p_barber_id is not null then
    if not exists (select 1 from public.barbers
      where id = p_barber_id
        and studio_id = v_booking.studio_id and is_active) then
      raise exception 'barber_not_found'; end if;
    v_barber := p_barber_id;
  else
    v_barber := v_booking.barber_id;
  end if;

  if v_barber is not null and exists (
    select 1 from public.bookings bk
    left join public.services sv on sv.id = bk.service_id
    where bk.barber_id = v_barber and bk.booking_date = p_date
      and bk.status = 'confirmed' and bk.id <> v_booking.id
      and bk.slot_time < p_slot + make_interval(mins => v_duration)
      and p_slot < bk.slot_time + make_interval(
            mins => coalesce(bk.total_duration_min,
                             sv.duration_min, 30))) then
    if p_barber_id is not null then
      raise exception 'slot_full'; end if;
    v_barber := null; -- fall through to any-barber pick
  end if;

  if v_barber is null then
    select b.id into v_barber from public.barbers b
    where b.studio_id = v_booking.studio_id and b.is_active
      and not exists (
        select 1 from public.bookings bk
        left join public.services sv on sv.id = bk.service_id
        where bk.barber_id = b.id and bk.booking_date = p_date
          and bk.status = 'confirmed' and bk.id <> v_booking.id
          and bk.slot_time < p_slot + make_interval(mins => v_duration)
          and p_slot < bk.slot_time + make_interval(
                mins => coalesce(bk.total_duration_min,
                                 sv.duration_min, 30)))
    order by (select count(*) from public.bookings bk2
              where bk2.barber_id = b.id
                and bk2.booking_date = p_date
                and bk2.status = 'confirmed'), b.created_at
    limit 1;
    if v_barber is null then raise exception 'slot_full'; end if;
  end if;

  update public.bookings
  set booking_date = p_date,
      slot_time = p_slot,
      barber_id = v_barber,
      reschedule_count = coalesce(reschedule_count, 0) + 1
  where id = v_booking.id
  returning * into v_booking;

  -- Old slot freed: offer it to the waiting list (if the
  -- booking actually moved to another day/time).
  if v_old_date <> p_date then
    perform public.promote_waitlist(v_booking.studio_id, v_old_date);
  end if;

  return v_booking;
exception when unique_violation then
  raise exception 'slot_full';
end; $$;

revoke execute on function public.reschedule_booking(uuid, date, time, uuid)
  from public, anon;
grant execute on function public.reschedule_booking(uuid, date, time, uuid)
  to authenticated;

-- customer_my_bookings(): same as features-batch-1, plus
-- reschedule_count so the UI can show remaining changes.
drop function if exists public.customer_my_bookings();
create function public.customer_my_bookings()
returns table (
  id uuid, studio_id uuid, service_id uuid, barber_id uuid,
  booking_code text, customer_name text, booked_for_name text,
  customer_mobile text,
  booking_date date, slot_time time, price integer, status text,
  total_duration_min integer, service_names text,
  service_ids uuid[], reschedule_count integer,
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
         coalesce(b.reschedule_count, 0),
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

-- Verify (manual):
-- select public.reschedule_booking('<id>', current_date + 1,
--   '11:00'::time, null);  -- as booking owner: moved row
-- select * from public.bookings limit 1;  -- as anon: denied
