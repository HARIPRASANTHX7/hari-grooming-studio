-- ============================================================
-- HARI GROOMING STUDIO — security hardening round 2
-- ============================================================
-- Run AFTER schema.sql, partner-admin-upgrade.sql and
-- customer-verification.sql, in the Supabase SQL Editor.
-- Safe to re-run (idempotent).
--
-- Loopholes closed here (full audit, 2026-12-31):
--  * signup metadata could squat someone else's mobile number
--    (handle_new_user took mobile from raw_user_meta_data);
--  * legacy code+mobile booking lookup had no rate limit
--    (brute-force); failed attempts are now throttled;
--  * one account could register unlimited studios (spam);
--    max 3 non-rejected studios per partner account;
--  * partner cancel limit was per studio — multiple studios
--    multiplied it; now 3/day per partner account (IST);
--  * any logged-in user could post unlimited fake reviews
--    without ever booking; reviews now need a completed
--    booking at that studio, one per customer per studio;
--  * storage bucket allowed anon LISTING of every uploaded
--    photo; public URLs still work, listing is owner-only;
--    uploads capped at 30 files per account, images only;
--  * direct table grants were broader than the frontend needs
--    (delete/insert on profiles/bookings/reviews removed);
--  * text fields had no length/format limits (huge strings,
--    control characters, non-https image URLs, fake prices /
--    durations) — check constraints added;
--  * anon could read studios.owner_id; column grant removed
--    (customer site selects explicit columns).
-- Already safe before this file (verified in audit): guest
-- booking blocked, price from DB, slot/duration overlap +
-- unique index, weekly-off/hours/suspended checks, RLS on
-- bookings/profiles (customer mobiles are NOT public),
-- partner cannot edit status/rating/owner, admin RPCs check
-- role server-side, XSS escaping + https-only images/maps.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. SIGNUP: never take mobile from user metadata
-- ------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, name)
  values (
    new.id,
    left(regexp_replace(
      coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
               nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
               split_part(new.email, '@', 1)),
      '[[:cntrl:]]', '', 'g'), 60)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
revoke execute on function public.handle_new_user()
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 2. LEGACY LOOKUP THROTTLE (code+mobile brute force)
-- ------------------------------------------------------------
create table if not exists public.lookup_attempts (
  id         bigint generated always as identity primary key,
  mobile     text not null,
  ok         boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists lookup_attempts_mobile_time_idx
  on public.lookup_attempts (mobile, created_at);
alter table public.lookup_attempts enable row level security;
revoke all on public.lookup_attempts from public, anon, authenticated;

create or replace function public.check_lookup_throttle(p_mobile text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p_mobile, '') !~ '^[6-9][0-9]{9}$' then
    raise exception 'invalid_mobile'; end if;
  if (select count(*) from public.lookup_attempts
      where mobile = p_mobile and not ok
        and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'too_many_attempts'; end if;
end;
$$;
revoke execute on function public.check_lookup_throttle(text)
  from public, anon, authenticated;

-- Returns an EMPTY set (not an exception) when not found, so
-- the failed-attempt log row above is not rolled back.
drop function if exists public.get_my_booking(text, text);
create function public.get_my_booking(p_code text, p_mobile text)
returns setof public.bookings
language plpgsql security definer set search_path = public as $$
declare v_booking public.bookings; v_found boolean;
begin
  perform public.check_lookup_throttle(p_mobile);
  select * into v_booking from public.bookings
  where booking_code = upper(trim(coalesce(p_code, '')))
    and customer_mobile = p_mobile;
  v_found := found;
  insert into public.lookup_attempts (mobile, ok)
  values (p_mobile, v_found);
  delete from public.lookup_attempts
  where created_at < now() - interval '1 day';
  if not v_found then
    return; end if;
  return next v_booking;
end;
$$;
revoke execute on function public.get_my_booking(text, text) from public;
grant execute on function public.get_my_booking(text, text)
  to anon, authenticated;

drop function if exists public.cancel_my_booking(text, text);
create function public.cancel_my_booking(p_code text, p_mobile text)
returns setof public.bookings
language plpgsql security definer set search_path = public as $$
declare v_booking public.bookings; v_found boolean;
begin
  perform public.check_lookup_throttle(p_mobile);
  perform set_config('app.booking_cancel_rpc', '1', true);
  update public.bookings
  set status = 'cancelled',
      cancelled_by = 'customer',
      cancelled_at = now()
  where booking_code = upper(trim(coalesce(p_code, '')))
    and customer_mobile = p_mobile
    and status = 'confirmed'
    and (booking_date + slot_time) > (now() at time zone 'Asia/Kolkata')
  returning * into v_booking;
  v_found := found;
  insert into public.lookup_attempts (mobile, ok)
  values (p_mobile, v_found);
  if not v_found then
    return; end if;
  return next v_booking;
end;
$$;
revoke execute on function public.cancel_my_booking(text, text) from public;
grant execute on function public.cancel_my_booking(text, text)
  to anon, authenticated;

-- ------------------------------------------------------------
-- 3. STUDIO REGISTRATION LIMIT + SANITIZE (max 3 / account)
-- ------------------------------------------------------------
create or replace function public.sanitize_studio_insert()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v_gallery text[];
begin
  if auth.uid() is not null and not public.is_admin() then
    if (select count(*) from public.studios
        where owner_id = auth.uid() and status <> 'rejected') >= 3 then
      raise exception 'studio_limit_reached';
    end if;
    new.rating := 0; new.review_count := 0; new.distance_km := null;
    new.slug := null; new.status := 'pending';
    new.tags := coalesce(new.tags[1:8], '{}');
    select array_agg(u order by ord) into v_gallery
    from unnest(coalesce(new.gallery_urls, '{}'::text[]))
      with ordinality as t(u, ord)
    where u ~ '^https://\S+$' and char_length(u) <= 1000;
    new.gallery_urls := coalesce(v_gallery[1:10], '{}');
    if new.image_url is not null
       and (new.image_url !~ '^https://\S+$'
            or char_length(new.image_url) > 1000) then
      new.image_url := null;
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists studios_sanitize_insert on public.studios;
create trigger studios_sanitize_insert before insert on public.studios
  for each row execute function public.sanitize_studio_insert();
revoke execute on function public.sanitize_studio_insert()
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 4. PARTNER CANCEL LIMIT: 3/day per ACCOUNT, not per studio
-- ------------------------------------------------------------
create or replace function public.partner_cancel_booking(
  p_booking_id uuid, p_reason text, p_note text default null)
returns public.bookings
language plpgsql security definer set search_path = public as $$
declare
  v_booking  public.bookings;
  v_is_admin boolean;
  v_note     text := nullif(trim(coalesce(p_note, '')), '');
  v_count    integer;
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  if p_reason is null or p_reason not in
       ('shop_closed','barber_unavailable','customer_request','other') then
    raise exception 'invalid_reason'; end if;
  if v_note is not null and char_length(v_note) > 200 then
    raise exception 'invalid_note'; end if;

  select * into v_booking from public.bookings
  where id = p_booking_id for update;
  if not found then
    raise exception 'booking_not_cancellable'; end if;

  v_is_admin := public.is_admin();
  if not v_is_admin and not public.owns_studio(v_booking.studio_id) then
    raise exception 'not_your_booking'; end if;
  if v_booking.status <> 'confirmed'
     or (v_booking.booking_date + v_booking.slot_time)
        <= (now() at time zone 'Asia/Kolkata') then
    raise exception 'booking_not_cancellable'; end if;

  if not v_is_admin then
    perform pg_advisory_xact_lock(
      hashtextextended('partner-cancel:' || auth.uid()::text, 0));
    select count(*) into v_count
    from public.bookings b
    join public.studios s on s.id = b.studio_id
    where s.owner_id = auth.uid()
      and b.cancelled_by = 'partner'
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
  return v_booking;
end;
$$;
revoke execute on function public.partner_cancel_booking(uuid, text, text)
  from public, anon;
grant execute on function public.partner_cancel_booking(uuid, text, text)
  to authenticated;

-- ------------------------------------------------------------
-- 5. REVIEWS: completed booking required, one per customer
-- ------------------------------------------------------------
create unique index if not exists reviews_one_per_customer_studio
  on public.reviews (studio_id, customer_id)
  where customer_id is not null;

drop policy if exists reviews_insert_customer on public.reviews;
create policy reviews_insert_customer on public.reviews
  for insert to authenticated
  with check (
    (customer_id = auth.uid()
     and exists (
       select 1 from public.bookings b
       where b.studio_id = reviews.studio_id
         and b.customer_id = auth.uid()
         and b.status = 'completed')
     and exists (
       select 1 from public.studios s
       where s.id = studio_id and s.status = 'approved'))
    or public.is_admin());

create or replace function public.sanitize_review_insert()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    select left(regexp_replace(coalesce(name, 'Customer'),
             '[[:cntrl:]]', '', 'g'), 60)
    into new.customer_name
    from public.profiles where id = auth.uid();
    new.customer_name := coalesce(new.customer_name, 'Customer');
    new.review_text := left(regexp_replace(
      coalesce(new.review_text, ''), '[[:cntrl:]]', '', 'g'), 500);
  end if;
  return new;
end; $$;
drop trigger if exists reviews_sanitize_insert on public.reviews;
create trigger reviews_sanitize_insert before insert on public.reviews
  for each row execute function public.sanitize_review_insert();
revoke execute on function public.sanitize_review_insert()
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 6. STORAGE: no anon listing, upload cap, images only
-- ------------------------------------------------------------
drop policy if exists studio_photos_public_select on storage.objects;
drop policy if exists studio_photos_owner_select on storage.objects;
create policy studio_photos_owner_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'studio-photos'
    and ((storage.foldername(name))[1] = auth.uid()::text
         or public.is_admin()));

create or replace function public.guard_studio_photo_upload()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.bucket_id = 'studio-photos' and auth.uid() is not null then
    if new.name !~* '\.(jpg|jpeg|png|webp)$' then
      raise exception 'invalid_photo_type'; end if;
    if (select count(*) from storage.objects
        where bucket_id = 'studio-photos'
          and (storage.foldername(name))[1] = auth.uid()::text) >= 30 then
      raise exception 'photo_limit_reached'; end if;
  end if;
  return new;
end; $$;
drop trigger if exists studio_photos_guard_upload on storage.objects;
create trigger studio_photos_guard_upload before insert on storage.objects
  for each row execute function public.guard_studio_photo_upload();
revoke execute on function public.guard_studio_photo_upload()
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 7. TIGHTEN DIRECT TABLE GRANTS
-- ------------------------------------------------------------
-- Bookings/profiles are created only by triggers/RPCs.
revoke insert, delete on public.profiles from authenticated;
revoke insert, update, delete on public.bookings from authenticated;
revoke update (status) on public.bookings from authenticated;
revoke update, delete on public.reviews from authenticated;
revoke delete on public.studios from authenticated;
-- Anon: read-only public catalog, nothing else.
revoke insert, update, delete
  on public.profiles, public.studios, public.services,
     public.barbers, public.bookings, public.reviews
  from anon;
revoke all on public.profiles, public.bookings from anon;
-- Anon cannot see studio owner account ids (column-level).
revoke select on public.studios from anon;
grant select (id, slug, name, owner_name, area, city, address,
              pincode, phone, whatsapp, maps_url, latitude,
              longitude, image_url, gallery_urls, about, tags,
              rating, review_count, distance_km, offer_text,
              open_time, close_time, hours_label, weekly_off,
              is_open, status, starting_price, created_at,
              updated_at)
  on public.studios to anon;

-- ------------------------------------------------------------
-- 8. FIELD LENGTH / FORMAT LIMITS
-- ------------------------------------------------------------
do $$
declare
  c record;
begin
  for c in
    select * from (values
      ('profiles', 'profiles_name_len',
       'name is null or char_length(name) between 1 and 60'),
      ('studios', 'studios_name_len',
       'char_length(name) between 2 and 80'),
      ('studios', 'studios_area_len',
       'char_length(area) between 2 and 60'),
      ('studios', 'studios_address_len',
       'char_length(address) between 5 and 300'),
      ('studios', 'studios_about_len',
       'about is null or char_length(about) <= 1000'),
      ('studios', 'studios_offer_len',
       'offer_text is null or char_length(offer_text) <= 80'),
      ('studios', 'studios_image_https',
       'image_url is null or image_url ~ ''^https://\S+$'''),
      ('services', 'services_name_len',
       'char_length(name) between 2 and 60'),
      ('services', 'services_price_range',
       'price between 0 and 10000'),
      ('services', 'services_duration_range',
       'duration_min between 5 and 240'),
      ('barbers', 'barbers_name_len',
       'char_length(name) between 2 and 60'),
      ('barbers', 'barbers_role_len',
       'role is null or char_length(role) <= 40'),
      ('barbers', 'barbers_image_https',
       'image_url is null or image_url ~ ''^https://\S+$'''),
      ('bookings', 'bookings_name_len',
       'char_length(customer_name) between 2 and 60'),
      ('reviews', 'reviews_text_len',
       'review_text is null or char_length(review_text) <= 500'),
      ('reviews', 'reviews_name_len',
       'char_length(customer_name) between 1 and 60')
    ) as t(tbl, con, expr)
  loop
    if not exists (
      select 1 from pg_constraint
      where conname = c.con
        and conrelid = ('public.' || c.tbl)::regclass) then
      execute format(
        'alter table public.%I add constraint %I check (%s) not valid',
        c.tbl, c.con, c.expr);
    end if;
  end loop;
end $$;
-- NOT VALID: new/updated rows are checked immediately; old
-- demo rows can never break this migration. Validate later
-- with: alter table ... validate constraint ...;

commit;

-- Verify (optional):
--   select policyname from pg_policies
--   where schemaname in ('public','storage');
