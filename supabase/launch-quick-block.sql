-- ============================================================
-- MUDIZO — launch: partner 1-tap walk-in quick block
-- Run once in Supabase SQL Editor, after features-batch-2.sql.
-- Blocks one free barber for the next 30/60 minutes as a
-- zero-price walk-in, so online booking cannot take the slot.
-- Cancelling the block frees the slot immediately.
-- ============================================================

create or replace function public.partner_quick_block(
  p_studio_id uuid, p_minutes integer)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_slot time := date_trunc('minute',
    (now() at time zone 'Asia/Kolkata'))::time;
  v_barber uuid;
  v_service uuid;
  v_booking public.bookings;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  if p_minutes not in (30, 60) then
    raise exception 'invalid_minutes'; end if;
  if not (public.is_admin() or public.owns_studio(p_studio_id)) then
    raise exception 'not_your_studio'; end if;

  perform pg_advisory_xact_lock(
    hashtextextended('booking:' || p_studio_id::text
                     || ':' || v_today::text, 0));

  select sv.id into v_service from public.services sv
  where sv.studio_id = p_studio_id and sv.is_active
  order by sv.duration_min, sv.created_at limit 1;
  if v_service is null then
    raise exception 'service_not_found'; end if;

  select b.id into v_barber from public.barbers b
  where b.studio_id = p_studio_id and b.is_active
    and not exists (
      select 1 from public.bookings bk
      left join public.services sv on sv.id = bk.service_id
      where bk.barber_id = b.id and bk.booking_date = v_today
        and bk.status = 'confirmed'
        and bk.slot_time < v_slot
              + make_interval(mins => p_minutes)
        and v_slot < bk.slot_time + make_interval(
              mins => coalesce(bk.total_duration_min,
                               sv.duration_min, 30)))
  order by b.created_at limit 1;
  if v_barber is null then raise exception 'slot_full'; end if;

  insert into public.bookings (
    booking_code, studio_id, service_id, barber_id, customer_id,
    customer_name, customer_mobile, booking_date, slot_time,
    price, total_duration_min, service_names, is_walk_in)
  values (
    'MDZ-' || upper(substr(replace(gen_random_uuid()::text,
                                   '-', ''), 1, 12)),
    p_studio_id, v_service, v_barber, null,
    'Walk-in block', null, v_today, v_slot,
    0, p_minutes, 'Walk-in block', true)
  returning * into v_booking;

  return jsonb_build_object(
    'id', v_booking.id, 'booking_code', v_booking.booking_code,
    'studio_id', v_booking.studio_id,
    'barber_id', v_booking.barber_id,
    'booking_date', v_booking.booking_date,
    'slot_time', v_booking.slot_time,
    'total_duration_min', v_booking.total_duration_min,
    'status', v_booking.status, 'is_walk_in', true);
exception when unique_violation then
  raise exception 'slot_full';
end; $$;
revoke execute on function public.partner_quick_block(uuid, integer)
  from public, anon;
grant execute on function public.partner_quick_block(uuid, integer)
  to authenticated;
