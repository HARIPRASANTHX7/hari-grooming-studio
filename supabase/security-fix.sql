-- ============================================================
-- HARI GROOMING STUDIO — security hardening (run once in
-- Supabase Dashboard -> SQL Editor -> New query -> Run).
-- Safe to run again. Fixes found in the 2026-12-31 audit:
-- direct-booking price tampering, fake barber ratings, guest
-- booking spam, far-future bookings, weak booking codes,
-- oversized/malicious text and image URLs, broken studio photo.
-- ============================================================

-- 1. Length / range / URL checks (database rejects bad data even
--    if someone bypasses the website and calls the API directly).
do $$
begin
  alter table public.profiles add constraint profiles_name_len
    check (name is null or char_length(name) between 1 and 60);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.studios add constraint studios_text_len check (
    char_length(name) <= 80 and char_length(area) <= 60
    and char_length(city) <= 60 and char_length(address) <= 200
    and (owner_name is null or char_length(owner_name) <= 60)
    and (about is null or char_length(about) <= 500)
    and (offer_text is null or char_length(offer_text) <= 80)
    and (hours_label is null or char_length(hours_label) <= 60)
    and coalesce(cardinality(tags), 0) <= 10
    and coalesce(cardinality(gallery_urls), 0) <= 10);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.studios add constraint studios_safe_urls check (
    (image_url is null or image_url ~ '^https://')
    and (phone is null or phone ~ '^\+?[0-9 ()-]{10,15}$')
    and (whatsapp is null or whatsapp ~ '^\+?[0-9 ()-]{10,15}$')
    and (distance_km is null or distance_km between 0 and 100)
    and (starting_price is null or starting_price between 0 and 10000));
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.services add constraint services_sane check (
    char_length(name) between 2 and 60
    and (description is null or char_length(description) <= 200)
    and price between 50 and 10000
    and duration_min between 5 and 240);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.barbers add constraint barbers_sane check (
    char_length(name) between 2 and 60
    and (role is null or char_length(role) <= 60)
    and (experience_label is null or char_length(experience_label) <= 30)
    and (image_url is null or image_url ~ '^https://'));
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.bookings add constraint bookings_name_len
    check (char_length(customer_name) <= 60);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.reviews add constraint reviews_len check (
    char_length(customer_name) between 2 and 60
    and (review_text is null or char_length(review_text) <= 500));
exception when duplicate_object then null; end $$;

-- 2. Partners cannot fake trust signals. On insert by a non-admin,
--    rating/review count/distance/slug are forced to safe values;
--    barber ratings start at 0. (Admin/SQL editor unaffected:
--    auth.uid() is null there, is_admin() false, so check role via
--    a flag: only force when a logged-in non-admin is inserting.)
create or replace function public.sanitize_studio_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.rating := 0; new.review_count := 0; new.distance_km := null;
    new.slug := null; new.status := 'pending';
    new.gallery_urls := '{}'; new.tags := '{}';
  end if;
  return new;
end; $$;
drop trigger if exists studios_sanitize_insert on public.studios;
create trigger studios_sanitize_insert before insert on public.studios
  for each row execute function public.sanitize_studio_insert();

create or replace function public.sanitize_barber_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.rating := 0;
  end if;
  return new;
end; $$;
drop trigger if exists barbers_sanitize_insert on public.barbers;
create trigger barbers_sanitize_insert before insert on public.barbers
  for each row execute function public.sanitize_barber_insert();

-- Partners also cannot raise a barber rating later by update:
-- rating column is removed from their update grant.
revoke update on public.barbers from authenticated;
grant update (name, role, experience_label, image_url, is_active)
  on public.barbers to authenticated;

-- 3. Bookings can ONLY be created through create_booking()
--    (which takes the price from the database). Direct table
--    inserts by logged-in users allowed price tampering (₹1),
--    bookings at pending/closed studios and fake booking codes.
drop policy if exists bookings_insert_customer on public.bookings;
create policy bookings_insert_customer on public.bookings
  for insert to authenticated
  with check (public.is_admin());

-- Booking status can only move confirmed -> cancelled/completed.
create or replace function public.guard_booking_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status
     and not (old.status = 'confirmed' and new.status in ('cancelled', 'completed')) then
    raise exception 'invalid_status_change';
  end if;
  return new;
end; $$;
drop trigger if exists bookings_guard_status on public.bookings;
create trigger bookings_guard_status before update on public.bookings
  for each row execute function public.guard_booking_status();

-- 4. Reviews: only for approved studios (still needs a logged-in
--    user; fake-review risk noted for a later phase).
drop policy if exists reviews_insert_customer on public.reviews;
create policy reviews_insert_customer on public.reviews
  for insert to authenticated
  with check (
    (customer_id = auth.uid() and exists (
      select 1 from public.studios s
      where s.id = studio_id and s.status = 'approved'))
    or public.is_admin());

-- 5. Function execute rights: remove Postgres' default
--    "everyone can execute", then grant only what is needed.
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;
revoke execute on function public.refresh_starting_price() from public, anon, authenticated;
revoke execute on function public.sanitize_studio_insert() from public, anon, authenticated;
revoke execute on function public.sanitize_barber_insert() from public, anon, authenticated;
revoke execute on function public.guard_booking_status() from public, anon, authenticated;
revoke execute on function public.my_role() from public, anon;
revoke execute on function public.set_studio_status(uuid, text) from public, anon;
grant execute on function public.set_studio_status(uuid, text) to authenticated;
-- is_admin()/owns_studio() stay callable: RLS policies use them and
-- they only reveal the caller's own role/ownership.

-- 6. Stronger booking functions: 30-day window, slot alignment,
--    anti-spam limits per mobile, longer random booking code,
--    service-duration overlap check, approved-only slot lookup.
create or replace function public.booked_slots(p_studio_id uuid, p_date date)
returns table (slot_time time, barber_id uuid)
language sql stable security definer set search_path = public as $$
  select b.slot_time, b.barber_id
  from public.bookings b
  join public.studios s on s.id = b.studio_id and s.status = 'approved'
  where b.studio_id = p_studio_id
    and b.booking_date = p_date
    and p_date between (now() at time zone 'Asia/Kolkata')::date
                   and (now() at time zone 'Asia/Kolkata')::date + 30
    and b.status = 'confirmed';
$$;

create or replace function public.create_booking(
  p_studio_id uuid, p_service_id uuid, p_barber_id uuid,
  p_date date, p_slot time, p_name text, p_mobile text)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare
  v_studio public.studios; v_service public.services;
  v_barber uuid := p_barber_id;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_now time := (now() at time zone 'Asia/Kolkata')::time;
  v_booking public.bookings;
begin
  if char_length(coalesce(trim(p_name), '')) not between 2 and 60 then
    raise exception 'invalid_name'; end if;
  if coalesce(p_mobile, '') !~ '^[6-9][0-9]{9}$' then
    raise exception 'invalid_mobile'; end if;
  if p_date < v_today or (p_date = v_today and p_slot <= v_now) then
    raise exception 'slot_in_past'; end if;
  if p_date > v_today + 30 then
    raise exception 'date_too_far'; end if;
  if extract(minute from p_slot) not in (0, 30)
     or extract(second from p_slot) <> 0 then
    raise exception 'invalid_slot'; end if;
  -- Anti-spam: one mobile cannot block the whole platform.
  if (select count(*) from public.bookings
      where customer_mobile = p_mobile and status = 'confirmed'
        and booking_date >= v_today) >= 3 then
    raise exception 'too_many_bookings'; end if;
  if (select count(*) from public.bookings
      where customer_mobile = p_mobile
        and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'too_many_bookings'; end if;

  select * into v_studio from public.studios where id = p_studio_id;
  if not found or v_studio.status <> 'approved' or not v_studio.is_open then
    raise exception 'studio_not_bookable'; end if;
  if p_slot < v_studio.open_time or p_slot >= v_studio.close_time then
    raise exception 'slot_outside_hours'; end if;
  select * into v_service from public.services
  where id = p_service_id and studio_id = p_studio_id and is_active;
  if not found then raise exception 'service_not_found'; end if;

  -- A barber is free only if no confirmed booking overlaps the
  -- whole service duration (a 75-min service blocks later slots).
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
    customer_name, customer_mobile, booking_date, slot_time, price)
  values (
    'HGS-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    p_studio_id, p_service_id, v_barber, auth.uid(),
    trim(p_name), p_mobile, p_date, p_slot, v_service.price)
  returning * into v_booking;
  return v_booking;
exception when unique_violation then
  raise exception 'slot_full';
end; $$;

-- 7. Fix Gentleman's Den broken photo (dead Unsplash id).
update public.studios
set image_url = 'https://images.unsplash.com/photo-1605497788044-5a32c7078486?q=80&w=900&auto=format&fit=crop'
where slug = 'gentlemans-den'
  and image_url like '%1521490878406-4d6cb6e4ec13%';
