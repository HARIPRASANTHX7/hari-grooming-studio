-- ============================================================
-- MUDIZO — Gemini audit 6 hardening (2027-01-02)
-- Run AFTER partner-waitlist-alerts.sql. Idempotent.
-- Role escalation, RPC search_path, storage update guard,
-- past-slot server guard, completed-cancel guard reassert.
-- ============================================================
begin;

-- 1. Profiles: authenticated may update display name only.
revoke insert, delete on public.profiles from anon, authenticated;
revoke update on public.profiles from anon, authenticated;
grant update (name) on public.profiles to authenticated;
revoke all on public.profiles from anon;

create or replace function public.guard_profile_privileges()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null
     and coalesce(current_setting('app.profile_privilege_rpc', true), '') <> '1'
     and (new.role is distinct from old.role
       or new.booking_blocked_until is distinct from old.booking_blocked_until
       or new.id is distinct from old.id) then
    raise exception 'profile_privilege_via_rpc_only';
  end if;
  return new;
end; $$;
drop trigger if exists profiles_guard_privileges on public.profiles;
create trigger profiles_guard_privileges before update on public.profiles
  for each row execute function public.guard_profile_privileges();
revoke execute on function public.guard_profile_privileges() from public, anon, authenticated;

-- Wrap role changes with the guard flag (super-admin check preserved).
create or replace function public.admin_set_role(p_email text, p_role text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(coalesce(p_email,''))); v_role text := lower(trim(coalesce(p_role,'')));
  v_uid uuid; v_profile public.profiles;
begin
  if not public.is_super_admin() then raise exception 'super_admin_only'; end if;
  if v_email='' or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid_email'; end if;
  if v_role not in ('admin','customer','partner') then raise exception 'invalid_role'; end if;
  select id into v_uid from auth.users where lower(email)=v_email order by created_at limit 1;
  if v_uid is null then raise exception 'user_not_found'; end if;
  insert into public.profiles(id,role) values(v_uid,'customer') on conflict(id) do nothing;
  select * into v_profile from public.profiles where id=v_uid for update;
  if v_profile.role='super_admin' then raise exception 'cannot_change_super_admin'; end if;
  if v_role='admin' and exists(select 1 from public.studios where owner_id=v_uid) then raise exception 'user_owns_studio'; end if;
  perform set_config('app.profile_privilege_rpc','1',true);
  update public.profiles set role=v_role where id=v_uid;
  perform public.log_admin_action(case when v_role='admin' then 'admin_access_granted' else 'admin_access_removed' end,'admin',v_uid::text,v_email||' -> '||v_role);
  return jsonb_build_object('profile_id',v_uid,'email',v_email,'role',v_role,'name',v_profile.name);
end; $$;
revoke execute on function public.admin_set_role(text,text) from public, anon;
grant execute on function public.admin_set_role(text,text) to authenticated;

-- 2. Every public function gets a fixed search_path.
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
  loop
    execute format('alter function %s set search_path = public, pg_temp', r.sig);
  end loop;
end $$;

-- 3. Storage: reassert bucket limits + guard rename/update too.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('studio-photos','studio-photos',true,5242880,array['image/jpeg','image/png','image/webp'])
on conflict(id) do update set public=true,file_size_limit=5242880,
  allowed_mime_types=array['image/jpeg','image/png','image/webp'];

create or replace function public.guard_studio_photo_upload()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.bucket_id='studio-photos' and auth.uid() is not null then
    if (storage.foldername(new.name))[1] is distinct from auth.uid()::text then
      raise exception 'photo_own_folder_only'; end if;
    if new.name !~* '\.(jpg|jpeg|png|webp)$' then raise exception 'invalid_photo_type'; end if;
    if tg_op='INSERT' and (select count(*) from storage.objects
      where bucket_id='studio-photos' and (storage.foldername(name))[1]=auth.uid()::text) >= 30 then
      raise exception 'photo_limit_reached'; end if;
  end if;
  return new;
end; $$;
drop trigger if exists studio_photos_guard_upload on storage.objects;
create trigger studio_photos_guard_upload before insert or update on storage.objects
  for each row execute function public.guard_studio_photo_upload();
revoke execute on function public.guard_studio_photo_upload() from public, anon, authenticated;

-- 4. Past slots + completed cancel: server trigger backstop.
create or replace function public.guard_booking_time_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op='INSERT' and coalesce(new.is_walk_in,false)=false
     and (new.booking_date + new.slot_time) <= (now() at time zone 'Asia/Kolkata') then
    raise exception 'slot_in_past'; end if;
  if tg_op='UPDATE' and (new.booking_date,new.slot_time) is distinct from (old.booking_date,old.slot_time)
     and coalesce(new.is_walk_in,false)=false
     and (new.booking_date + new.slot_time) <= (now() at time zone 'Asia/Kolkata') then
    raise exception 'slot_in_past'; end if;
  if tg_op='UPDATE' and old.status='completed' and new.status='cancelled' then
    raise exception 'booking_not_cancellable'; end if;
  return new;
end; $$;
drop trigger if exists bookings_guard_time_status on public.bookings;
create trigger bookings_guard_time_status before insert or update on public.bookings
  for each row execute function public.guard_booking_time_status();
revoke execute on function public.guard_booking_time_status() from public, anon, authenticated;

commit;
