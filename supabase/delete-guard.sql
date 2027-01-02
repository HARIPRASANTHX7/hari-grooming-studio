-- ============================================================
-- MUDIZO — Admin delete guard (2027-01-02)
-- Run once in Supabase SQL Editor, after admin-roles.sql
-- (and after any later migration that redefines these
-- functions). Idempotent: safe to re-run.
--
-- A studio that has ANY booking history can no longer be
-- deleted by an admin — deleting would erase booking
-- records, earnings history and review links. Use Suspend
-- instead: customers stop seeing the studio and all records
-- stay safe. Only a studio with zero bookings (e.g. a test
-- or duplicate listing) can still be removed.
--
-- Guarded paths (all raise 'studio_has_bookings'):
--   * admin_delete_studio()          (super admin direct)
--   * super_admin_decide_delete_request(approve)
--       — via delete_studio_internal(); the request stays
--         pending so the super admin can reject it.
--   * admin_request_studio_delete()  (normal admin request)
-- The frontend shows: "This studio has bookings, so it
-- cannot be deleted. Use Suspend instead."
-- Frontend tolerates this file not being run yet (the old
-- delete behaviour simply continues until it runs).
-- ============================================================
begin;

-- Internal removal, now with the bookings guard. Everything
-- else is unchanged from admin-roles.sql.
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
  if exists (select 1 from public.bookings
             where studio_id = p_studio_id) then
    raise exception 'studio_has_bookings'; end if;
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

-- Normal-admin delete requests are refused up front for a
-- studio with bookings, so no pointless request is created.
-- (Same function as admin-roles.sql plus the guard.)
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
  if exists (select 1 from public.bookings
             where studio_id = p_studio_id) then
    raise exception 'studio_has_bookings'; end if;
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

commit;
