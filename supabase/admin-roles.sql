-- ============================================================
-- MUDIZO — admin roles (super admin + delete approval)
-- Run AFTER prelaunch-improvements.sql (migration 15), once, in
-- the Supabase SQL Editor. Safe to run again (idempotent).
--
-- Hari's rules (2027-01-01):
--   * Hari (hariprasanthx7@gmail.com) is SUPER ADMIN. Only the
--     super admin can give or remove admin access.
--   * Admins can do everything else: approve / reject / suspend /
--     edit studios, manage bookings, feedback, customers, reviews.
--   * BUT an admin cannot delete a studio directly. Delete
--     becomes a REQUEST; the super admin approves (studio is
--     then removed, future bookings cancelled) or rejects
--     (studio stays). The super admin can delete directly.
--   * Admin / super admin accounts cannot own a studio: studio
--     creation for an admin owner is blocked server-side, and
--     admin access cannot be granted to someone who owns a
--     studio. Existing studios are NOT deleted or changed by
--     this migration.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. ROLE: add 'super_admin'; Hari becomes super admin
-- ------------------------------------------------------------
do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%role%customer%'
  loop
    execute format('alter table public.profiles drop constraint %I',
                   r.conname);
  end loop;
end $$;
alter table public.profiles
  add constraint profiles_role_check
  check (role in ('customer', 'partner', 'admin', 'super_admin'));

-- Promote Hari only (matched by his login email, only if he is
-- currently admin — re-running never demotes or re-promotes).
update public.profiles p
set role = 'super_admin'
from auth.users u
where u.id = p.id
  and lower(u.email) = 'hariprasanthx7@gmail.com'
  and p.role = 'admin';

-- is_admin() = admin OR super admin, so every existing admin
-- RPC / policy keeps working for both roles unchanged.
create or replace function public.is_admin()
returns boolean language sql stable security definer
set search_path = public as $$
  select coalesce(public.my_role() in ('admin', 'super_admin'), false);
$$;

create or replace function public.is_super_admin()
returns boolean language sql stable security definer
set search_path = public as $$
  select coalesce(public.my_role() = 'super_admin', false);
$$;
revoke execute on function public.is_super_admin() from public, anon;
grant execute on function public.is_super_admin() to authenticated;

-- ------------------------------------------------------------
-- 2. ADMIN ACCESS MANAGEMENT (super admin only)
-- ------------------------------------------------------------
-- List current admins. Admins may view; only super can change.
create or replace function public.admin_list_admins()
returns table (
  profile_id uuid, name text, email text, role text,
  created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select p.id, p.name, u.email::text, p.role, p.created_at
  from public.profiles p
  left join auth.users u on u.id = p.id
  where p.role in ('admin', 'super_admin')
  order by case p.role when 'super_admin' then 0 else 1 end,
           p.created_at;
end;
$$;
revoke execute on function public.admin_list_admins() from public, anon;
grant execute on function public.admin_list_admins() to authenticated;

-- Give / remove admin access by email. SUPER ADMIN ONLY.
-- p_role: 'admin' to grant, 'customer' (or 'partner') to revoke.
-- The person must already have a Mudizo account (signed in once
-- with that email); otherwise 'user_not_found'.
-- Errors: 'super_admin_only', 'invalid_email', 'invalid_role',
-- 'user_not_found', 'cannot_change_super_admin',
-- 'user_owns_studio' (admins cannot own a studio).
create or replace function public.admin_set_role(
  p_email text, p_role text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_role  text := lower(trim(coalesce(p_role, '')));
  v_uid   uuid;
  v_profile public.profiles;
begin
  if not public.is_super_admin() then
    raise exception 'super_admin_only'; end if;
  if v_email = '' or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invalid_email'; end if;
  if v_role not in ('admin', 'customer', 'partner') then
    raise exception 'invalid_role'; end if;

  select id into v_uid from auth.users
  where lower(email) = v_email
  order by created_at limit 1;
  if v_uid is null then
    raise exception 'user_not_found'; end if;

  insert into public.profiles (id, role)
  values (v_uid, 'customer')
  on conflict (id) do nothing;
  select * into v_profile from public.profiles
  where id = v_uid for update;

  if v_profile.role = 'super_admin' then
    raise exception 'cannot_change_super_admin'; end if;
  if v_role = 'admin' and exists (
    select 1 from public.studios where owner_id = v_uid) then
    raise exception 'user_owns_studio'; end if;

  update public.profiles set role = v_role where id = v_uid;
  perform public.log_admin_action(
    case when v_role = 'admin' then 'admin_access_granted'
         else 'admin_access_removed' end,
    'admin', v_uid::text,
    v_email || ' -> ' || v_role);
  return jsonb_build_object(
    'profile_id', v_uid, 'email', v_email, 'role', v_role,
    'name', v_profile.name);
end;
$$;
revoke execute on function public.admin_set_role(text, text)
  from public, anon;
grant execute on function public.admin_set_role(text, text)
  to authenticated;

-- Audit any role change (covers RPC + manual SQL by an admin).
create or replace function public.audit_profile_role_change()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role then
    perform public.log_admin_action(
      'role_changed', 'admin', new.id::text,
      coalesce(new.name, 'User') || ' (' || old.role ||
      ' -> ' || new.role || ')');
  end if;
  return new;
end;
$$;
revoke execute on function public.audit_profile_role_change()
  from public, anon, authenticated;
drop trigger if exists profiles_audit_role on public.profiles;
create trigger profiles_audit_role
  after update of role on public.profiles
  for each row execute function public.audit_profile_role_change();

-- Admin / super admin can never be booking-blocked either.
create or replace function public.admin_block_customer(
  p_profile_id uuid, p_days integer default 30)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles;
  v_until timestamptz;
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  if p_days is null or p_days not between 1 and 365 then
    raise exception 'invalid_days'; end if;
  select * into v_profile from public.profiles
  where id = p_profile_id for update;
  if not found then
    raise exception 'customer_not_found'; end if;
  if v_profile.role in ('admin', 'super_admin') then
    raise exception 'cannot_block_admin'; end if;
  v_until := now() + make_interval(days => p_days);
  update public.profiles
  set booking_blocked_until = v_until
  where id = p_profile_id;
  if v_profile.mobile is not null then
    insert into public.blocked_mobiles (mobile, blocked_until, reason)
    values (v_profile.mobile, v_until, 'admin_block')
    on conflict (mobile) do update
      set blocked_until = excluded.blocked_until,
          reason = excluded.reason;
  end if;
  return jsonb_build_object(
    'profile_id', p_profile_id, 'blocked_until', v_until);
end;
$$;
revoke execute on function public.admin_block_customer(uuid, integer)
  from public, anon;
grant execute on function public.admin_block_customer(uuid, integer)
  to authenticated;

-- ------------------------------------------------------------
-- 3. ADMIN HAS NO STUDIO (server block on studio creation)
-- ------------------------------------------------------------
-- Existing studios are untouched. New studio rows whose owner
-- is an admin / super admin are rejected, whoever inserts them.
-- Seed/demo rows (owner_id null) and normal partners unaffected.
create or replace function public.block_admin_studio_insert()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.owner_id is not null and exists (
    select 1 from public.profiles
    where id = new.owner_id
      and role in ('admin', 'super_admin')) then
    raise exception 'admin_cannot_own_studio';
  end if;
  return new;
end;
$$;
revoke execute on function public.block_admin_studio_insert()
  from public, anon, authenticated;
drop trigger if exists studios_block_admin_owner on public.studios;
create trigger studios_block_admin_owner
  before insert on public.studios
  for each row execute function public.block_admin_studio_insert();

-- ------------------------------------------------------------
-- 4. STUDIO DELETE: admin requests, super admin decides
-- ------------------------------------------------------------
create table if not exists public.studio_delete_requests (
  id             uuid primary key default gen_random_uuid(),
  studio_id      uuid references public.studios (id)
                   on delete set null,
  studio_name    text not null,
  requested_by   uuid references public.profiles (id)
                   on delete set null,
  requested_by_name text,
  reason         text check (reason is null
                   or char_length(reason) <= 300),
  status         text not null default 'pending'
                   check (status in ('pending','approved','rejected')),
  decided_by     uuid references public.profiles (id)
                   on delete set null,
  decided_at     timestamptz,
  created_at     timestamptz not null default now()
);
-- One open request per studio at a time.
create unique index if not exists studio_delete_requests_pending_uniq
  on public.studio_delete_requests (studio_id)
  where status = 'pending' and studio_id is not null;
create index if not exists studio_delete_requests_created_idx
  on public.studio_delete_requests (created_at desc);
alter table public.studio_delete_requests enable row level security;
revoke all on public.studio_delete_requests
  from public, anon, authenticated;

-- Internal removal (same behaviour as before: future confirmed
-- bookings cancelled as admin, services/barbers/reviews cascade,
-- owner account and photos left alone). No caller can run this
-- directly — only the two guarded functions below.
create or replace function public.delete_studio_internal(
  p_studio_id uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  select name into v_name from public.studios
  where id = p_studio_id for update;
  if not found then
    raise exception 'studio_not_found'; end if;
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
  return v_name;
end;
$$;
revoke execute on function public.delete_studio_internal(uuid)
  from public, anon, authenticated;

-- Direct delete is now SUPER ADMIN only. A normal admin calling
-- this gets 'delete_needs_super_approval' and must request.
create or replace function public.admin_delete_studio(
  p_studio_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  if not public.is_super_admin() then
    raise exception 'delete_needs_super_approval'; end if;
  perform public.delete_studio_internal(p_studio_id);
end;
$$;
revoke execute on function public.admin_delete_studio(uuid)
  from public, anon;
grant execute on function public.admin_delete_studio(uuid)
  to authenticated;

-- Admin asks the super admin to delete a studio. The studio
-- stays fully live until the super admin approves.
-- Errors: 'admin_only', 'studio_not_found',
-- 'delete_request_already_pending', 'reason_too_long'.
create or replace function public.admin_request_studio_delete(
  p_studio_id uuid, p_reason text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_studio public.studios;
  v_reason text := nullif(left(trim(regexp_replace(
    coalesce(p_reason, ''), '[[:cntrl:]]', '', 'g')), 300), '');
  v_row public.studio_delete_requests;
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  if char_length(coalesce(p_reason, '')) > 300 then
    raise exception 'reason_too_long'; end if;
  select * into v_studio from public.studios
  where id = p_studio_id;
  if not found then
    raise exception 'studio_not_found'; end if;
  if exists (select 1 from public.studio_delete_requests
             where studio_id = p_studio_id
               and status = 'pending') then
    raise exception 'delete_request_already_pending'; end if;
  insert into public.studio_delete_requests
    (studio_id, studio_name, requested_by, requested_by_name, reason)
  values (p_studio_id, v_studio.name, auth.uid(),
          (select name from public.profiles where id = auth.uid()),
          v_reason)
  returning * into v_row;
  perform public.log_admin_action(
    'studio_delete_requested', 'studio', p_studio_id::text,
    v_studio.name || coalesce(' — ' || v_reason, ''));
  return jsonb_build_object(
    'id', v_row.id, 'studio_id', v_row.studio_id,
    'studio_name', v_row.studio_name, 'status', v_row.status,
    'created_at', v_row.created_at);
exception
  when unique_violation then
    raise exception 'delete_request_already_pending';
end;
$$;
revoke execute on function public.admin_request_studio_delete(uuid, text)
  from public, anon;
grant execute on function public.admin_request_studio_delete(uuid, text)
  to authenticated;

-- Delete requests list: super admin sees all; a normal admin
-- sees only their own requests (and their outcome).
create or replace function public.admin_delete_requests()
returns table (
  id uuid, studio_id uuid, studio_name text,
  requested_by uuid, requested_by_name text, reason text,
  status text, decided_by uuid, decided_at timestamptz,
  created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select r.id, r.studio_id, r.studio_name, r.requested_by,
         r.requested_by_name, r.reason, r.status, r.decided_by,
         r.decided_at, r.created_at
  from public.studio_delete_requests r
  where public.is_super_admin() or r.requested_by = auth.uid()
  order by case r.status when 'pending' then 0 else 1 end,
           r.created_at desc
  limit 200;
end;
$$;
revoke execute on function public.admin_delete_requests()
  from public, anon;
grant execute on function public.admin_delete_requests()
  to authenticated;

-- Super admin approves (studio removed now) or rejects (kept).
-- Errors: 'super_admin_only', 'request_not_found',
-- 'request_already_decided', 'studio_not_found'.
create or replace function public.super_admin_decide_delete_request(
  p_request_id uuid, p_approve boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_req public.studio_delete_requests;
begin
  if not public.is_super_admin() then
    raise exception 'super_admin_only'; end if;
  select * into v_req from public.studio_delete_requests
  where id = p_request_id for update;
  if not found then
    raise exception 'request_not_found'; end if;
  if v_req.status <> 'pending' then
    raise exception 'request_already_decided'; end if;

  if coalesce(p_approve, false) then
    if v_req.studio_id is null then
      raise exception 'studio_not_found'; end if;
    perform public.delete_studio_internal(v_req.studio_id);
    update public.studio_delete_requests
    set status = 'approved', decided_by = auth.uid(),
        decided_at = now()
    where id = p_request_id;
    perform public.log_admin_action(
      'studio_delete_approved', 'studio', v_req.studio_id::text,
      v_req.studio_name);
  else
    update public.studio_delete_requests
    set status = 'rejected', decided_by = auth.uid(),
        decided_at = now()
    where id = p_request_id;
    perform public.log_admin_action(
      'studio_delete_rejected', 'studio',
      coalesce(v_req.studio_id::text, ''),
      v_req.studio_name);
  end if;
  return jsonb_build_object(
    'id', p_request_id,
    'status', case when coalesce(p_approve, false)
                   then 'approved' else 'rejected' end,
    'studio_name', v_req.studio_name);
end;
$$;
revoke execute on function public.super_admin_decide_delete_request(uuid, boolean)
  from public, anon;
grant execute on function public.super_admin_decide_delete_request(uuid, boolean)
  to authenticated;

commit;

-- Verify (optional, run separately):
--   select role, count(*) from public.profiles group by 1;
--   -- Hari's row should read 'super_admin'.
