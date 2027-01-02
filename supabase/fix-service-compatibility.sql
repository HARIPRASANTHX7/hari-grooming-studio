-- ============================================================
-- MUDIZO — practical service compatibility (2027-01-02)
-- Idempotent. Run once in Supabase SQL Editor, after
-- fix-overlapping-services.sql and coordination-push.sql.
--
-- One booking = one person. A kids service cannot combine
-- with adult-only services (beard/shave, colour, facial,
-- adult cut, packages) and vice versa, in online booking
-- and partner walk-ins: rejected with
-- 'incompatible_services'. Massage/styling are neutral.
-- Family members book separately. Everything else identical
-- to fix-overlapping-services.sql / features-batch-2.sql.
-- ============================================================

create or replace function public.services_incompatible(p_service_ids uuid[])
returns boolean
language sql stable set search_path = public as $$
  select exists (
    select 1 from public.services s
    where s.id = any(p_service_ids)
      and lower(s.name) ~ 'kids|child|junior')
  and exists (
    select 1 from public.services s
    where s.id = any(p_service_ids)
      and lower(s.name) !~ 'kids|child|junior'
      and public.service_components(s.name)
          && array['beard','colour','facial','cut']);
$$;
revoke execute on function public.services_incompatible(uuid[]) from public, anon;
grant execute on function public.services_incompatible(uuid[]) to authenticated;

create or replace function public.service_components(p_name text)
returns text[]
language plpgsql immutable set search_path = public as $$
declare
  n text := ' ' || lower(coalesce(p_name, '')) || ' ';
  out_arr text[] := '{}';
begin
  if n ~ 'royal|full package|complete grooming|grooming package|premium package' then
    return array['cut','beard','massage','styling','facial'];
  end if;
  if n ~ 'massage' then out_arr := out_arr || 'massage'; end if;
  if n ~ 'facial|cleanup|clean-up|de-?tan|scrub' then out_arr := out_arr || 'facial'; end if;
  if n ~ 'colour|color|dye|highlight' then out_arr := out_arr || 'colour'; end if;
  if n ~ 'styling|blow|wash' then out_arr := out_arr || 'styling'; end if;
  if n ~ 'beard|shave|\mtrim\M' then out_arr := out_arr || 'beard'; end if;
  if n ~ 'haircut|\mcut\M|kids|child' then out_arr := out_arr || 'cut';
  elsif n ~ '\mhair\M' and cardinality(out_arr) = 0 then out_arr := out_arr || 'cut';
  elsif n ~ '\mhair\M' and 'beard' = any(out_arr)
        and n !~ 'styling|colour|color|massage|facial' then out_arr := out_arr || 'cut';
  end if;
  if cardinality(out_arr) = 0 then
    out_arr := array['other:' || trim(regexp_replace(n, '\s+', ' ', 'g'))];
  end if;
  return out_arr;
end; $$;

revoke execute on function public.service_components(text) from public, anon;
grant execute on function public.service_components(text) to authenticated;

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

  -- One booking = one person: kids + adult-only is incompatible.
  if public.services_incompatible(p_service_ids) then
    raise exception 'incompatible_services'; end if;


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
  if public.services_incompatible(p_service_ids) then
    raise exception 'incompatible_services'; end if;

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
