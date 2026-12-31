-- ============================================================
-- HARI GROOMING STUDIO — partner/admin upgrade migration
-- ============================================================
-- What this file does:
--   * Studio location fields: pincode, maps_url, latitude,
--     longitude, weekly_off (weekly closing day), and a new
--     studio status 'suspended' (admin can hide a live studio
--     without rejecting/deleting it).
--   * Booking cancellation details: cancel_reason, cancel_note,
--     cancelled_by, cancelled_at — so the customer site can show
--     WHY a booking was cancelled and by whom.
--   * New RPCs (the only safe way to do these actions):
--       partner_cancel_booking()  partner/admin cancels a booking
--                                 (partner limit: 3 per studio per
--                                 IST day; admin unlimited)
--       delete_my_account()       partner deletes own account +
--                                 studios (future bookings are
--                                 cancelled, history is kept)
--       admin_delete_studio()     admin removes a studio
--       admin_update_studio()     admin edits any studio field
--                                 from a fixed whitelist
--       set_studio_status()       now also allows 'suspended'
--       cancel_my_booking()       now records cancelled_by/at
--       create_booking()          now rejects the weekly-off day
--                                 with 'studio_closed_day'
--   * Partners may upload studio photos: gallery_urls/image_url
--     are kept on insert after validation (max 10, https only),
--     and a public Supabase Storage bucket 'studio-photos' is
--     created (5 MB, jpeg/png/webp, each user writes only inside
--     their own <user-id>/ folder).
--   * Bypass prevention: nobody can UPDATE bookings directly
--     from the website any more (the frontend never did), and a
--     trigger blocks status -> 'cancelled' unless one of the
--     cancel RPCs above is doing it (or the SQL editor).
--
-- How to run:
--   Supabase Dashboard -> SQL Editor -> New query -> paste this
--   whole file -> Run. Run it ONCE, after schema.sql (and after
--   security-fix.sql if that was never run — the current
--   schema.sql already includes it as section 7).
--   It is safe to run again: columns/constraints use
--   "if not exists" / duplicate-object guards, functions and
--   policies are dropped and recreated, the storage bucket is
--   upserted. Everything runs in one transaction, so a failure
--   leaves the database untouched.
--
-- Before this migration the new frontend features show friendly
-- "not available yet" style errors; they start working as soon
-- as this file has run. Existing bookings/studios are untouched
-- except: invalid (non-https / over-long) gallery URLs, if any
-- exist, are stripped so the new gallery check can be added.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. NEW COLUMNS + CHECK CONSTRAINTS
-- ------------------------------------------------------------

-- Studio location + weekly closing day.
alter table public.studios add column if not exists pincode    text;
alter table public.studios add column if not exists maps_url   text;
alter table public.studios add column if not exists latitude   numeric(9,6);
alter table public.studios add column if not exists longitude  numeric(9,6);
alter table public.studios add column if not exists weekly_off text;

-- Booking cancellation details (null for confirmed/completed and
-- for bookings cancelled before this migration).
alter table public.bookings add column if not exists cancel_reason text;
alter table public.bookings add column if not exists cancel_note   text;
alter table public.bookings add column if not exists cancelled_by  text;
alter table public.bookings add column if not exists cancelled_at  timestamptz;

-- Validation for the new studio fields. These run on INSERT and
-- UPDATE, so direct API calls cannot bypass them. maps_url is
-- deliberately permissive (any https link, e.g. a Google Maps
-- share link like https://maps.app.goo.gl/... or a goo.gl/maps
-- link) — only the scheme/length are enforced.
do $$
begin
  alter table public.studios add constraint studios_pincode_check
    check (pincode is null or pincode ~ '^[1-9][0-9]{5}$');
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.studios add constraint studios_maps_url_check
    check (maps_url is null
           or (char_length(maps_url) <= 500 and maps_url ~ '^https://\S+$'));
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.studios add constraint studios_latitude_check
    check (latitude is null or latitude between -90 and 90);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.studios add constraint studios_longitude_check
    check (longitude is null or longitude between -180 and 180);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.studios add constraint studios_weekly_off_check
    check (weekly_off is null or weekly_off in
      ('monday','tuesday','wednesday','thursday','friday','saturday','sunday'));
exception when duplicate_object then null; end $$;

-- Validation for the cancellation fields.
do $$
begin
  alter table public.bookings add constraint bookings_cancel_reason_check
    check (cancel_reason is null or cancel_reason in
      ('shop_closed','barber_unavailable','customer_request','other'));
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.bookings add constraint bookings_cancel_note_len
    check (cancel_note is null or char_length(cancel_note) <= 200);
exception when duplicate_object then null; end $$;
do $$
begin
  alter table public.bookings add constraint bookings_cancelled_by_check
    check (cancelled_by is null or cancelled_by in
      ('customer','partner','admin'));
exception when duplicate_object then null; end $$;

-- Studio status gains 'suspended'. The original check constraint
-- was created inline in schema.sql, so find it by its definition
-- (any check on studios mentioning status + 'pending') instead of
-- assuming its auto-generated name, drop it, and re-add the
-- widened version. Re-running drops/re-adds the same constraint.
do $$
declare
  r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.studios'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%pending%'
  loop
    execute format('alter table public.studios drop constraint %I', r.conname);
  end loop;
  alter table public.studios add constraint studios_status_check
    check (status in ('pending', 'approved', 'rejected', 'suspended'));
end $$;

-- Gallery URLs must all be https (max 10 is already enforced by
-- studios_text_len from the security hardening). A check
-- constraint cannot contain a subquery, so the per-URL test lives
-- in this small immutable helper. It is a pure validator, so
-- letting anon/authenticated execute it is harmless (and avoids
-- any doubt about execute rights during constraint checks).
create or replace function public.studio_gallery_urls_ok(p_urls text[])
returns boolean
language plpgsql immutable as $$
declare
  v_ok boolean;
begin
  select coalesce(
           bool_and(u is not null and u ~ '^https://\S+$'
                    and char_length(u) <= 1000),
           true)
    into v_ok
    from unnest(coalesce(p_urls, '{}'::text[])) as u;
  return v_ok;
end; $$;
revoke execute on function public.studio_gallery_urls_ok(text[]) from public;
grant execute on function public.studio_gallery_urls_ok(text[])
  to anon, authenticated;

-- Strip any pre-existing invalid gallery URLs first (seed data is
-- already https; this only matters if an admin hand-edited rows),
-- otherwise adding the check below would fail on old data.
update public.studios s
set gallery_urls = (
  coalesce(
    (select array_agg(u order by ord)
       from unnest(s.gallery_urls) with ordinality as t(u, ord)
      where u ~ '^https://\S+$' and char_length(u) <= 1000),
    '{}'::text[])
)[1:10]
where not public.studio_gallery_urls_ok(s.gallery_urls)
   or coalesce(cardinality(s.gallery_urls), 0) > 10;

do $$
begin
  alter table public.studios add constraint studios_gallery_https
    check (public.studio_gallery_urls_ok(gallery_urls));
exception when duplicate_object then null; end $$;

-- Fast lookup for the partner-cancel daily limit count.
create index if not exists bookings_partner_cancel_idx
  on public.bookings (studio_id, cancelled_at)
  where cancelled_by = 'partner';

-- ------------------------------------------------------------
-- 2. BOOKING HISTORY SURVIVES STUDIO/SERVICE DELETION
-- ------------------------------------------------------------
-- Before: bookings.studio_id / service_id were NOT NULL with
-- ON DELETE RESTRICT, so a studio with any booking could never
-- be deleted. Now deleting a studio/service sets these to null
-- and the (cancelled) booking row stays as customer history.
-- Price/name/mobile/date were copied onto the booking, so the
-- history still makes sense. The partial unique index still
-- protects exact slots; cancelled rows never block a slot.
-- Idempotent: skip if the FK already says ON DELETE SET NULL,
-- otherwise drop whatever FK exists on that column and re-add.
do $$
declare
  r record;
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid = 'public.bookings'::regclass and contype = 'f'
    and pg_get_constraintdef(oid) like 'FOREIGN KEY (studio_id)%'
  limit 1;
  if v_def is null or v_def not like '%ON DELETE SET NULL%' then
    for r in
      select conname from pg_constraint
      where conrelid = 'public.bookings'::regclass and contype = 'f'
        and pg_get_constraintdef(oid) like 'FOREIGN KEY (studio_id)%'
    loop
      execute format('alter table public.bookings drop constraint %I', r.conname);
    end loop;
    alter table public.bookings
      add constraint bookings_studio_id_fkey
      foreign key (studio_id) references public.studios (id)
      on delete set null;
  end if;
end $$;

do $$
declare
  r record;
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def
  from pg_constraint
  where conrelid = 'public.bookings'::regclass and contype = 'f'
    and pg_get_constraintdef(oid) like 'FOREIGN KEY (service_id)%'
  limit 1;
  if v_def is null or v_def not like '%ON DELETE SET NULL%' then
    for r in
      select conname from pg_constraint
      where conrelid = 'public.bookings'::regclass and contype = 'f'
        and pg_get_constraintdef(oid) like 'FOREIGN KEY (service_id)%'
    loop
      execute format('alter table public.bookings drop constraint %I', r.conname);
    end loop;
    alter table public.bookings
      add constraint bookings_service_id_fkey
      foreign key (service_id) references public.services (id)
      on delete set null;
  end if;
end $$;

alter table public.bookings alter column studio_id  drop not null;
alter table public.bookings alter column service_id drop not null;

-- ------------------------------------------------------------
-- 3. GRANTS + POLICIES: NO DIRECT BOOKING UPDATES, NO DIRECT
--    STUDIO DELETES
-- ------------------------------------------------------------
-- The frontend never updates bookings directly (verified); all
-- status changes go through the RPCs in section 5, which check
-- ownership/reason/limits. Remove the old update(status) column
-- grant. NOTE: "revoke update on table" alone does not remove a
-- column-level grant in Postgres, so revoke both explicitly.
revoke update on public.bookings from authenticated;
revoke update (status) on public.bookings from authenticated;
-- The update policy goes too (defence in depth): even if a grant
-- is re-added by mistake later, RLS still blocks direct updates.
-- Customers/partners keep SELECT on their bookings; guests keep
-- using get_my_booking / cancel_my_booking.
drop policy if exists bookings_update_own on public.bookings;

-- Studio deletion must go through admin_delete_studio() /
-- delete_my_account() so future bookings are cancelled first
-- instead of being silently orphaned as still-confirmed rows.
drop policy if exists studios_delete_admin on public.studios;

-- Partners may edit the new location fields (and owner_name) on
-- their own studio. status/rating/review_count/distance_km/slug/
-- owner_id/starting_price stay un-editable. Same revoke-both
-- pattern as above so no stale column grant survives.
revoke update on public.studios from authenticated;
revoke update (name, area, city, address, phone, whatsapp, image_url,
               gallery_urls, about, tags, offer_text, open_time,
               close_time, hours_label, is_open)
  on public.studios from authenticated;
grant update (name, owner_name, area, city, address, pincode, phone,
              whatsapp, maps_url, latitude, longitude, image_url,
              gallery_urls, about, tags, offer_text, open_time,
              close_time, hours_label, is_open, weekly_off)
  on public.studios to authenticated;

-- ------------------------------------------------------------
-- 4. TRIGGERS: SANITIZE STUDIO INSERT + GUARD BOOKING STATUS
-- ------------------------------------------------------------
-- Partners can now supply real photos at registration (uploaded
-- to the studio-photos bucket first), so gallery_urls/image_url
-- are kept after validation instead of being wiped: invalid
-- (non-https / over-long) gallery entries are stripped and at
-- most 10 are kept; a non-https cover image becomes null.
-- Trust signals are still forced: rating/review_count 0,
-- distance null, slug null, status 'pending', tags empty.
-- New location fields are validated by the check constraints in
-- section 1 (bad pincode/maps_url/weekly_off rejects the insert).
-- Admin and SQL-editor inserts are untouched.
create or replace function public.sanitize_studio_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.rating := 0; new.review_count := 0; new.distance_km := null;
    new.slug := null; new.status := 'pending'; new.tags := '{}';
    new.gallery_urls := (
      coalesce(
        (select array_agg(u order by ord)
           from unnest(coalesce(new.gallery_urls, '{}'::text[]))
                with ordinality as t(u, ord)
          where u ~ '^https://\S+$' and char_length(u) <= 1000),
        '{}'::text[])
    )[1:10];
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

-- Booking status can only move confirmed -> cancelled/completed
-- (as before), and moving to 'cancelled' additionally requires
-- one of the cancel RPCs: they set the transaction-local flag
-- app.booking_cancel_rpc='1' just before updating. Direct API
-- updates have no flag and are rejected with
-- 'cancel_via_rpc_only' (they are also blocked by the revoked
-- grant + dropped policy in section 3 — this is the last line).
-- auth.uid() is null in the SQL editor / service role, so manual
-- fixes there still work.
create or replace function public.guard_booking_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    if not (old.status = 'confirmed'
            and new.status in ('cancelled', 'completed')) then
      raise exception 'invalid_status_change';
    end if;
    if new.status = 'cancelled'
       and auth.uid() is not null
       and coalesce(current_setting('app.booking_cancel_rpc', true), '') <> '1' then
      raise exception 'cancel_via_rpc_only';
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists bookings_guard_status on public.bookings;
create trigger bookings_guard_status before update on public.bookings
  for each row execute function public.guard_booking_status();
revoke execute on function public.guard_booking_status()
  from public, anon, authenticated;

-- ------------------------------------------------------------
-- 5. RPCS
-- ------------------------------------------------------------
-- All security definer with a fixed search_path. The new
-- partner/admin RPCs are executable by logged-in users only
-- (revoked from public/anon); each one re-checks who the caller
-- is inside, because "authenticated" alone proves nothing.
-- Error strings are part of the frontend contract — do not
-- rename them.

-- Guest/customer cancel (booking code + mobile), unchanged
-- except it now records cancelled_by='customer' + cancelled_at
-- and sets the guard flag. No reason is collected from
-- customers, so cancel_reason/cancel_note stay null.
create or replace function public.cancel_my_booking(p_code text, p_mobile text)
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
    and (booking_date + slot_time) > (now() at time zone 'Asia/Kolkata')
  returning * into v_booking;
  if not found then
    raise exception 'booking_not_cancellable';
  end if;
  return v_booking;
end;
$$;
revoke execute on function public.cancel_my_booking(text, text) from public;
grant execute on function public.cancel_my_booking(text, text)
  to anon, authenticated;

-- Partner (or admin) cancels a booking at their studio, with a
-- reason the customer can see. The freed slot can be re-booked
-- immediately (the double-booking index only covers confirmed
-- rows). Partner limit: 3 cancellations per studio per IST
-- calendar day, counted by cancelled_at in IST with
-- cancelled_by='partner'; admin is unlimited and is recorded as
-- cancelled_by='admin' even when cancelling their own studio.
-- Check order: login -> reason/note valid -> booking exists ->
-- caller owns the studio (or admin) -> still cancellable ->
-- daily limit. Errors: 'login_required', 'invalid_reason',
-- 'invalid_note', 'booking_not_cancellable', 'not_your_booking',
-- 'cancel_limit_reached'.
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
    raise exception 'login_required';
  end if;
  if p_reason is null or p_reason not in
       ('shop_closed','barber_unavailable','customer_request','other') then
    raise exception 'invalid_reason';
  end if;
  if v_note is not null and char_length(v_note) > 200 then
    raise exception 'invalid_note';
  end if;

  -- Lock the row so two simultaneous cancels cannot both succeed.
  select * into v_booking from public.bookings
  where id = p_booking_id
  for update;
  if not found then
    raise exception 'booking_not_cancellable';
  end if;

  v_is_admin := public.is_admin();
  if not v_is_admin and not public.owns_studio(v_booking.studio_id) then
    raise exception 'not_your_booking';
  end if;
  if v_booking.status <> 'confirmed'
     or (v_booking.booking_date + v_booking.slot_time)
        <= (now() at time zone 'Asia/Kolkata') then
    raise exception 'booking_not_cancellable';
  end if;

  if not v_is_admin then
    -- Serialize limit checks per studio so parallel cancels
    -- cannot slip past the daily cap together.
    perform pg_advisory_xact_lock(
      hashtextextended(v_booking.studio_id::text, 0));
    select count(*) into v_count
    from public.bookings
    where studio_id = v_booking.studio_id
      and cancelled_by = 'partner'
      and cancelled_at is not null
      and (cancelled_at at time zone 'Asia/Kolkata')::date
          = (now() at time zone 'Asia/Kolkata')::date;
    if v_count >= 3 then
      raise exception 'cancel_limit_reached';
    end if;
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
    raise exception 'booking_not_cancellable';
  end if;
  return v_booking;
end;
$$;
revoke execute on function public.partner_cancel_booking(uuid, text, text)
  from public, anon;
grant execute on function public.partner_cancel_booking(uuid, text, text)
  to authenticated;

-- Delete my own account completely. Future confirmed bookings at
-- the caller's studios are cancelled first (customers see the
-- cancellation; the rows stay as history with studio_id null),
-- then the studios (services/barbers/reviews cascade away), the
-- profile, and finally the auth user itself. Past bookings and
-- bookings the caller made as a customer elsewhere are kept with
-- customer_id set to null by the existing FK. Admin can never
-- delete themselves this way. Uploaded photos in the
-- studio-photos bucket are NOT removed here (deleting storage
-- rows in SQL orphans the files — the frontend should delete the
-- user's folder via the Storage API before calling this).
-- Errors: 'login_required', 'admin_cannot_delete'.
create or replace function public.delete_my_account()
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'login_required';
  end if;
  if public.is_admin() then
    raise exception 'admin_cannot_delete';
  end if;

  -- Lock the caller's studios so a booking/admin edit cannot
  -- interleave with the cancellation sweep + delete below.
  perform 1 from public.studios where owner_id = v_uid for update;

  perform set_config('app.booking_cancel_rpc', '1', true);
  update public.bookings
  set status = 'cancelled',
      cancel_reason = 'other',
      cancel_note = 'Account deleted',
      cancelled_by = 'partner',
      cancelled_at = now()
  where studio_id in (select id from public.studios where owner_id = v_uid)
    and status = 'confirmed'
    and (booking_date + slot_time) > (now() at time zone 'Asia/Kolkata');

  delete from public.studios where owner_id = v_uid;
  delete from public.profiles where id = v_uid;
  delete from auth.users where id = v_uid;
end;
$$;
revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- Admin removes a studio entirely. Future confirmed bookings are
-- cancelled first (recorded as admin/'other'/'Studio removed by
-- admin') and kept as customer history; services, barbers and
-- reviews cascade away with the studio. The owner's account and
-- any uploaded photos are left alone.
-- Errors: 'admin_only', 'studio_not_found'.
create or replace function public.admin_delete_studio(p_studio_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_studio public.studios;
begin
  if not public.is_admin() then
    raise exception 'admin_only';
  end if;
  select * into v_studio from public.studios
  where id = p_studio_id
  for update;
  if not found then
    raise exception 'studio_not_found';
  end if;

  perform set_config('app.booking_cancel_rpc', '1', true);
  update public.bookings
  set status = 'cancelled',
      cancel_reason = 'other',
      cancel_note = 'Studio removed by admin',
      cancelled_by = 'admin',
      cancelled_at = now()
  where studio_id = p_studio_id
    and status = 'confirmed'
    and (booking_date + slot_time) > (now() at time zone 'Asia/Kolkata');

  delete from public.studios where id = p_studio_id;
end;
$$;
revoke execute on function public.admin_delete_studio(uuid) from public, anon;
grant execute on function public.admin_delete_studio(uuid) to authenticated;

-- Admin edits a studio from a JSON patch. Only these keys are
-- accepted: name, owner_name, area, city, address, pincode,
-- phone, whatsapp, maps_url, latitude, longitude, about,
-- offer_text, open_time, close_time, weekly_off, is_open,
-- hours_label, image_url, gallery_urls. DECISION: unknown keys are REJECTED
-- with 'invalid_patch' (not silently ignored), so frontend typos
-- and attempts to edit status/rating/slug through here fail
-- loudly instead of looking like they worked. Status changes go
-- through set_studio_status(); deletion through
-- admin_delete_studio(). A JSON null clears a nullable field
-- (gallery_urls null becomes an empty list); null/empty for
-- name/area/city/address/open_time/close_time/is_open is
-- rejected. An empty patch {} returns the studio unchanged.
-- All validation failures raise 'invalid_patch'.
-- Errors: 'admin_only', 'studio_not_found', 'invalid_patch'.
create or replace function public.admin_update_studio(
  p_studio_id uuid, p_patch jsonb)
returns public.studios
language plpgsql security definer set search_path = public as $$
declare
  v_studio      public.studios;
  v_key         text;
  v_name        text;
  v_owner_name  text;
  v_area        text;
  v_city        text;
  v_address     text;
  v_pincode     text;
  v_phone       text;
  v_whatsapp    text;
  v_maps_url    text;
  v_latitude    numeric(9,6);
  v_longitude   numeric(9,6);
  v_about       text;
  v_offer_text  text;
  v_open_time   time;
  v_close_time  time;
  v_weekly_off  text;
  v_is_open     boolean;
  v_hours_label text;
  v_image_url   text;
  v_gallery     text[];
begin
  if not public.is_admin() then
    raise exception 'admin_only';
  end if;
  select * into v_studio from public.studios
  where id = p_studio_id
  for update;
  if not found then
    raise exception 'studio_not_found';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'invalid_patch';
  end if;
  for v_key in select jsonb_object_keys(p_patch) loop
    if v_key not in ('name','owner_name','area','city','address',
                     'pincode','phone','whatsapp','maps_url',
                     'latitude','longitude','about','offer_text',
                     'open_time','close_time','weekly_off','is_open',
                     'hours_label','image_url','gallery_urls') then
      raise exception 'invalid_patch';
    end if;
  end loop;

  -- Start from current values; overwrite only patched keys.
  v_name := v_studio.name;           v_owner_name := v_studio.owner_name;
  v_area := v_studio.area;           v_city := v_studio.city;
  v_address := v_studio.address;     v_pincode := v_studio.pincode;
  v_phone := v_studio.phone;         v_whatsapp := v_studio.whatsapp;
  v_maps_url := v_studio.maps_url;   v_latitude := v_studio.latitude;
  v_longitude := v_studio.longitude; v_about := v_studio.about;
  v_offer_text := v_studio.offer_text;
  v_open_time := v_studio.open_time; v_close_time := v_studio.close_time;
  v_weekly_off := v_studio.weekly_off; v_is_open := v_studio.is_open;
  v_hours_label := v_studio.hours_label;
  v_image_url := v_studio.image_url; v_gallery := v_studio.gallery_urls;

  if p_patch ? 'name' then
    if jsonb_typeof(p_patch -> 'name') <> 'string' then
      raise exception 'invalid_patch'; end if;
    v_name := trim(p_patch ->> 'name');
    if char_length(v_name) not between 3 and 80 then
      raise exception 'invalid_patch'; end if;
  end if;
  if p_patch ? 'owner_name' then
    if jsonb_typeof(p_patch -> 'owner_name') = 'null' then
      v_owner_name := null;
    elsif jsonb_typeof(p_patch -> 'owner_name') <> 'string' then
      raise exception 'invalid_patch';
    else
      v_owner_name := nullif(trim(p_patch ->> 'owner_name'), '');
      if char_length(coalesce(v_owner_name, '')) > 60 then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'area' then
    if jsonb_typeof(p_patch -> 'area') <> 'string' then
      raise exception 'invalid_patch'; end if;
    v_area := trim(p_patch ->> 'area');
    if char_length(v_area) not between 1 and 60 then
      raise exception 'invalid_patch'; end if;
  end if;
  if p_patch ? 'city' then
    if jsonb_typeof(p_patch -> 'city') <> 'string' then
      raise exception 'invalid_patch'; end if;
    v_city := trim(p_patch ->> 'city');
    if char_length(v_city) not between 1 and 60 then
      raise exception 'invalid_patch'; end if;
  end if;
  if p_patch ? 'address' then
    if jsonb_typeof(p_patch -> 'address') <> 'string' then
      raise exception 'invalid_patch'; end if;
    v_address := trim(p_patch ->> 'address');
    if char_length(v_address) not between 1 and 200 then
      raise exception 'invalid_patch'; end if;
  end if;
  if p_patch ? 'pincode' then
    if jsonb_typeof(p_patch -> 'pincode') = 'null' then
      v_pincode := null;
    elsif jsonb_typeof(p_patch -> 'pincode') <> 'string' then
      raise exception 'invalid_patch';
    else
      v_pincode := nullif(trim(p_patch ->> 'pincode'), '');
      if v_pincode is not null and v_pincode !~ '^[1-9][0-9]{5}$' then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'phone' then
    if jsonb_typeof(p_patch -> 'phone') = 'null' then
      v_phone := null;
    elsif jsonb_typeof(p_patch -> 'phone') <> 'string' then
      raise exception 'invalid_patch';
    else
      v_phone := nullif(trim(p_patch ->> 'phone'), '');
      if v_phone is not null and v_phone !~ '^\+?[0-9 ()-]{10,15}$' then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'whatsapp' then
    if jsonb_typeof(p_patch -> 'whatsapp') = 'null' then
      v_whatsapp := null;
    elsif jsonb_typeof(p_patch -> 'whatsapp') <> 'string' then
      raise exception 'invalid_patch';
    else
      v_whatsapp := nullif(trim(p_patch ->> 'whatsapp'), '');
      if v_whatsapp is not null and v_whatsapp !~ '^\+?[0-9 ()-]{10,15}$' then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'maps_url' then
    if jsonb_typeof(p_patch -> 'maps_url') = 'null' then
      v_maps_url := null;
    elsif jsonb_typeof(p_patch -> 'maps_url') <> 'string' then
      raise exception 'invalid_patch';
    else
      v_maps_url := nullif(trim(p_patch ->> 'maps_url'), '');
      if v_maps_url is not null
         and (char_length(v_maps_url) > 500
              or v_maps_url !~ '^https://\S+$') then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'latitude' then
    if jsonb_typeof(p_patch -> 'latitude') = 'null' then
      v_latitude := null;
    elsif jsonb_typeof(p_patch -> 'latitude') <> 'number' then
      raise exception 'invalid_patch';
    else
      v_latitude := (p_patch ->> 'latitude')::numeric;
      if v_latitude not between -90 and 90 then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'longitude' then
    if jsonb_typeof(p_patch -> 'longitude') = 'null' then
      v_longitude := null;
    elsif jsonb_typeof(p_patch -> 'longitude') <> 'number' then
      raise exception 'invalid_patch';
    else
      v_longitude := (p_patch ->> 'longitude')::numeric;
      if v_longitude not between -180 and 180 then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'about' then
    if jsonb_typeof(p_patch -> 'about') = 'null' then
      v_about := null;
    elsif jsonb_typeof(p_patch -> 'about') <> 'string' then
      raise exception 'invalid_patch';
    else
      v_about := nullif(trim(p_patch ->> 'about'), '');
      if char_length(coalesce(v_about, '')) > 500 then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'offer_text' then
    if jsonb_typeof(p_patch -> 'offer_text') = 'null' then
      v_offer_text := null;
    elsif jsonb_typeof(p_patch -> 'offer_text') <> 'string' then
      raise exception 'invalid_patch';
    else
      v_offer_text := nullif(trim(p_patch ->> 'offer_text'), '');
      if char_length(coalesce(v_offer_text, '')) > 80 then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'open_time' then
    if jsonb_typeof(p_patch -> 'open_time') <> 'string'
       or (p_patch ->> 'open_time')
          !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
      raise exception 'invalid_patch'; end if;
    v_open_time := (p_patch ->> 'open_time')::time;
  end if;
  if p_patch ? 'close_time' then
    if jsonb_typeof(p_patch -> 'close_time') <> 'string'
       or (p_patch ->> 'close_time')
          !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
      raise exception 'invalid_patch'; end if;
    v_close_time := (p_patch ->> 'close_time')::time;
  end if;
  if v_close_time <= v_open_time then
    raise exception 'invalid_patch';
  end if;
  if p_patch ? 'weekly_off' then
    if jsonb_typeof(p_patch -> 'weekly_off') = 'null' then
      v_weekly_off := null;
    elsif jsonb_typeof(p_patch -> 'weekly_off') <> 'string' then
      raise exception 'invalid_patch';
    else
      v_weekly_off := nullif(lower(trim(p_patch ->> 'weekly_off')), '');
      if v_weekly_off is not null and v_weekly_off not in
           ('monday','tuesday','wednesday','thursday','friday',
            'saturday','sunday') then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'is_open' then
    if jsonb_typeof(p_patch -> 'is_open') <> 'boolean' then
      raise exception 'invalid_patch'; end if;
    v_is_open := (p_patch ->> 'is_open')::boolean;
  end if;
  if p_patch ? 'hours_label' then
    if jsonb_typeof(p_patch -> 'hours_label') = 'null' then
      v_hours_label := null;
    elsif jsonb_typeof(p_patch -> 'hours_label') <> 'string' then
      raise exception 'invalid_patch';
    else
      v_hours_label := nullif(trim(p_patch ->> 'hours_label'), '');
      if char_length(coalesce(v_hours_label, '')) > 60 then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'image_url' then
    if jsonb_typeof(p_patch -> 'image_url') = 'null' then
      v_image_url := null;
    elsif jsonb_typeof(p_patch -> 'image_url') <> 'string' then
      raise exception 'invalid_patch';
    else
      v_image_url := nullif(trim(p_patch ->> 'image_url'), '');
      if v_image_url is not null
         and (char_length(v_image_url) > 1000
              or v_image_url !~ '^https://\S+$') then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;
  if p_patch ? 'gallery_urls' then
    if jsonb_typeof(p_patch -> 'gallery_urls') = 'null' then
      v_gallery := '{}';
    elsif jsonb_typeof(p_patch -> 'gallery_urls') <> 'array'
          or jsonb_array_length(p_patch -> 'gallery_urls') > 10 then
      raise exception 'invalid_patch';
    else
      select coalesce(array_agg(elem order by ord), '{}'::text[])
        into v_gallery
        from jsonb_array_elements_text(p_patch -> 'gallery_urls')
             with ordinality as t(elem, ord);
      if not public.studio_gallery_urls_ok(v_gallery) then
        raise exception 'invalid_patch'; end if;
    end if;
  end if;

  update public.studios
  set name = v_name, owner_name = v_owner_name, area = v_area,
      city = v_city, address = v_address, pincode = v_pincode,
      phone = v_phone, whatsapp = v_whatsapp, maps_url = v_maps_url,
      latitude = v_latitude, longitude = v_longitude,
      about = v_about, offer_text = v_offer_text,
      open_time = v_open_time, close_time = v_close_time,
      weekly_off = v_weekly_off, is_open = v_is_open,
      hours_label = v_hours_label,
      image_url = v_image_url, gallery_urls = v_gallery
  where id = p_studio_id
  returning * into v_studio;
  return v_studio;
end;
$$;
revoke execute on function public.admin_update_studio(uuid, jsonb)
  from public, anon;
grant execute on function public.admin_update_studio(uuid, jsonb)
  to authenticated;

-- Admin approval, extended: 'suspended' hides a studio from the
-- customer site and blocks new bookings (create_booking and
-- booked_slots already require status='approved') without
-- deleting anything. Existing future bookings are NOT cancelled
-- by suspending — cancel them via partner_cancel_booking or
-- delete the studio if that is what is wanted. Setting the
-- status back to 'approved' re-lists the studio.
-- Errors: 'admin_only', 'invalid_status', 'studio_not_found'.
create or replace function public.set_studio_status(p_studio_id uuid, p_status text)
returns public.studios
language plpgsql security definer set search_path = public as $$
declare
  v_studio public.studios;
begin
  if not public.is_admin() then
    raise exception 'admin_only';
  end if;
  if p_status not in ('pending', 'approved', 'rejected', 'suspended') then
    raise exception 'invalid_status';
  end if;
  update public.studios set status = p_status
  where id = p_studio_id
  returning * into v_studio;
  if not found then
    raise exception 'studio_not_found';
  end if;
  return v_studio;
end;
$$;
revoke execute on function public.set_studio_status(uuid, text)
  from public, anon;
grant execute on function public.set_studio_status(uuid, text)
  to authenticated;

-- ------------------------------------------------------------
-- 6. CREATE_BOOKING: REJECT THE WEEKLY-OFF DAY
-- ------------------------------------------------------------
-- This is the section-7 (security hardening) version of
-- create_booking copied exactly, with ONE addition: the
-- 'studio_closed_day' check right after the studio is loaded.
-- Weekday is derived from isodow (1=Monday .. 7=Sunday) instead
-- of to_char(...,'Day') so it never depends on server locale.
-- p_date is already an IST calendar date from the frontend, so
-- no timezone conversion is needed here.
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
  -- NEW: weekly closing day (e.g. weekly_off='tuesday').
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
revoke execute on function public.create_booking(uuid, uuid, uuid, date, time, text, text)
  from public;
grant execute on function public.create_booking(uuid, uuid, uuid, date, time, text, text)
  to anon, authenticated;

-- ------------------------------------------------------------
-- 7. STORAGE: 'studio-photos' BUCKET FOR PARTNER UPLOADS
-- ------------------------------------------------------------
-- Public bucket: anyone can VIEW a photo by its public URL (the
-- customer site shows them without login). Writes are locked to
-- the uploader's own folder: the first path segment must be the
-- logged-in user's id, e.g. '<auth-user-id>/cover.jpg'. That
-- also means an admin cannot delete another partner's photos
-- through the API — use the Supabase dashboard for that.
-- Limits: 5 MB per file, jpeg/png/webp only (enforced by
-- Supabase Storage itself, not just the frontend).
insert into storage.buckets
  (id, name, public, file_size_limit, allowed_mime_types)
values
  ('studio-photos', 'studio-photos', true, 5242880,
   array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set name = excluded.name,
      public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Public read (list/download via API; public URLs work anyway).
drop policy if exists studio_photos_public_select on storage.objects;
create policy studio_photos_public_select on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'studio-photos');

-- Upload only into your own <user-id>/ folder.
drop policy if exists studio_photos_owner_insert on storage.objects;
create policy studio_photos_owner_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'studio-photos'
    and (storage.foldername(name))[1] = auth.uid()::text);

-- Replace/rename only your own files, and never move a file
-- into someone else's folder or another bucket.
drop policy if exists studio_photos_owner_update on storage.objects;
create policy studio_photos_owner_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'studio-photos'
    and (storage.foldername(name))[1] = auth.uid()::text)
  with check (
    bucket_id = 'studio-photos'
    and (storage.foldername(name))[1] = auth.uid()::text);

-- Delete only your own files.
drop policy if exists studio_photos_owner_delete on storage.objects;
create policy studio_photos_owner_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'studio-photos'
    and (storage.foldername(name))[1] = auth.uid()::text);

commit;

-- ============================================================
-- Done. Verify (optional, run separately in the SQL editor):
--   select column_name from information_schema.columns
--   where table_schema='public' and table_name='studios'
--     and column_name in ('pincode','maps_url','latitude',
--                         'longitude','weekly_off');
--   select id, public, file_size_limit from storage.buckets
--   where id = 'studio-photos';
-- See supabase/README.md, "Partner/admin upgrade migration",
-- for the full verification list and rollback notes.
-- ============================================================
