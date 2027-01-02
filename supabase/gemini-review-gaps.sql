-- ============================================================
-- MUDIZO — review gaps (2027-01-02)
-- 1. Approve gate: pending/rejected studio cannot go live
--    missing address / location / hours / service / barber.
-- 2. Admin daily report + top studios: DEMO studios excluded
--    from totals, reported separately.
-- 3. partner_undo_delay: undo one 15-min delay announcement.
-- Run once in Supabase SQL editor. Safe to re-run.
-- ============================================================
begin;

-- 1. Approve gate (based on partner-admin-upgrade version)
create or replace function public.set_studio_status(p_studio_id uuid, p_status text)
returns public.studios
language plpgsql security definer set search_path = public as $$
declare
  v_studio public.studios;
  v_missing text[] := '{}';
begin
  if not public.is_admin() then
    raise exception 'admin_only';
  end if;
  if p_status not in ('pending', 'approved', 'rejected', 'suspended') then
    raise exception 'invalid_status';
  end if;
  select * into v_studio from public.studios where id = p_studio_id;
  if not found then
    raise exception 'studio_not_found';
  end if;
  if p_status = 'approved' and v_studio.status in ('pending', 'rejected') then
    if v_studio.address is null or length(trim(v_studio.address)) < 10 then
      v_missing := v_missing || 'full address';
    end if;
    if v_studio.latitude is null or v_studio.longitude is null then
      v_missing := v_missing || 'map location (latitude/longitude)';
    end if;
    if v_studio.open_time is null or v_studio.close_time is null
       or v_studio.close_time <= v_studio.open_time then
      v_missing := v_missing || 'opening hours';
    end if;
    if not exists (select 1 from public.services
                   where studio_id = p_studio_id and is_active) then
      v_missing := v_missing || 'at least 1 service';
    end if;
    if not exists (select 1 from public.barbers
                   where studio_id = p_studio_id and is_active) then
      v_missing := v_missing || 'at least 1 barber';
    end if;
    if array_length(v_missing, 1) is not null then
      raise exception 'studio_incomplete: %', array_to_string(v_missing, ', ');
    end if;
  end if;
  update public.studios set status = p_status
  where id = p_studio_id
  returning * into v_studio;
  return v_studio;
end;
$$;
revoke execute on function public.set_studio_status(uuid, text)
  from public, anon;
grant execute on function public.set_studio_status(uuid, text)
  to authenticated;

-- 2. Daily report: real totals exclude DEMO, demo shown separately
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
    and not coalesce(s.is_demo, false)
  group by s.id, s.name, s.area, s.rating
  order by count(b.id) desc, sum(b.price) desc
  limit 1;
  return jsonb_build_object(
    'date', v_date,
    'bookings', (select count(*) from public.bookings b
                 join public.studios s on s.id = b.studio_id
                 where b.booking_date = v_date
                   and b.status <> 'cancelled'
                   and not coalesce(s.is_demo, false)),
    'confirmed', (select count(*) from public.bookings b
                  join public.studios s on s.id = b.studio_id
                  where b.booking_date = v_date
                    and b.status = 'confirmed'
                    and not coalesce(s.is_demo, false)),
    'completed', (select count(*) from public.bookings b
                  join public.studios s on s.id = b.studio_id
                  where b.booking_date = v_date
                    and b.status = 'completed'
                    and not coalesce(s.is_demo, false)),
    'cancelled', (select count(*) from public.bookings b
                  join public.studios s on s.id = b.studio_id
                  where b.booking_date = v_date
                    and b.status = 'cancelled'
                    and not coalesce(s.is_demo, false)),
    'no_show', (select count(*) from public.bookings b
                join public.studios s on s.id = b.studio_id
                where b.booking_date = v_date
                  and b.status = 'no_show'
                  and not coalesce(s.is_demo, false)),
    'income', (select coalesce(sum(b.price), 0)
               from public.bookings b
               join public.studios s on s.id = b.studio_id
               where b.booking_date = v_date
                 and b.status in ('confirmed', 'completed')
                 and not coalesce(s.is_demo, false)),
    'completed_income', (select coalesce(sum(b.price), 0)
               from public.bookings b
               join public.studios s on s.id = b.studio_id
               where b.booking_date = v_date
                 and b.status = 'completed'
                 and not coalesce(s.is_demo, false)),
    'demo_bookings', (select count(*) from public.bookings b
                 join public.studios s on s.id = b.studio_id
                 where b.booking_date = v_date
                   and b.status <> 'cancelled'
                   and coalesce(s.is_demo, false)),
    'demo_income', (select coalesce(sum(b.price), 0)
               from public.bookings b
               join public.studios s on s.id = b.studio_id
               where b.booking_date = v_date
                 and b.status in ('confirmed', 'completed')
                 and coalesce(s.is_demo, false)),
    'new_shops', (select count(*) from public.studios
                  where (created_at at time zone
                         'Asia/Kolkata')::date = v_date),
    'pending_shops', (select count(*) from public.studios
                      where status = 'pending'),
    'live_shops', (select count(*) from public.studios
                   where status = 'approved'
                     and not coalesce(is_demo, false)),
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
    and not coalesce(s.is_demo, false)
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

-- 3. Undo one delay announcement (owner/admin, confirmed booking)
create or replace function public.partner_undo_delay(p_booking_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_booking public.bookings;
  v_delay integer;
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  select * into v_booking from public.bookings
  where id = p_booking_id for update;
  if not found then
    raise exception 'booking_not_found'; end if;
  if not (public.is_admin() or public.owns_studio(v_booking.studio_id)) then
    raise exception 'not_your_studio'; end if;
  if coalesce(v_booking.delay_minutes, 0) <= 0 then
    raise exception 'no_delay_to_undo'; end if;
  update public.bookings
  set delay_minutes = greatest(0, coalesce(delay_minutes, 0) - 15)
  where id = p_booking_id
  returning delay_minutes into v_delay;
  delete from public.booking_status_messages
  where id = (
    select id from public.booking_status_messages
    where booking_id = p_booking_id and kind = 'delay_15'
    order by created_at desc limit 1);
  return jsonb_build_object(
    'booking_id', p_booking_id, 'delay_minutes', v_delay);
end; $$;
revoke execute on function public.partner_undo_delay(uuid)
  from public, anon;
grant execute on function public.partner_undo_delay(uuid)
  to authenticated;

commit;
