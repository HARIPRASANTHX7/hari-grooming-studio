-- ============================================================
-- MUDIZO — mark existing studios as DEMO (Hari, 2027-01-01)
-- Run once in Supabase SQL Editor, after admin-roles.sql.
-- Every studio that exists today is a demo/testing listing, so
-- all current rows become is_demo = true and customers see a
-- clear DEMO badge. New partner registrations default to
-- is_demo = false (real). Admin/super can toggle a studio
-- demo/real from the admin Shops tab (admin_set_studio_demo).
-- Partners cannot set or change is_demo themselves.
-- ============================================================

begin;

alter table public.studios
  add column if not exists is_demo boolean not null default false;

-- All studios existing at this point are demo listings.
update public.studios set is_demo = true where is_demo is distinct from true;

-- Customers (anon + logged in) may read the flag; the badge is
-- public information. No other column grant changes.
grant select (is_demo) on public.studios to anon, authenticated;

-- Partners must never flip their own demo flag.
revoke update (is_demo) on public.studios from authenticated;

-- New partner registrations are real studios: force is_demo
-- false on insert for non-admins (same sanitize trigger as
-- rating/status; admin and SQL-editor inserts untouched).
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
    new.rating_base := 0; new.rating_base_count := 0;
    new.slug := null; new.status := 'pending';
    new.is_demo := false;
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

-- Admin toggle: mark a studio demo or real. Admin/super only
-- (is_admin covers both). The studios audit trigger records it.
-- Errors: 'admin_only', 'studio_not_found'.
create or replace function public.admin_set_studio_demo(
  p_studio_id uuid, p_is_demo boolean)
returns public.studios
language plpgsql security definer set search_path = public as $$
declare
  v_studio public.studios;
begin
  if not public.is_admin() then
    raise exception 'admin_only';
  end if;
  update public.studios
  set is_demo = coalesce(p_is_demo, false)
  where id = p_studio_id
  returning * into v_studio;
  if not found then
    raise exception 'studio_not_found';
  end if;
  return v_studio;
end;
$$;
revoke execute on function public.admin_set_studio_demo(uuid, boolean)
  from public, anon;
grant execute on function public.admin_set_studio_demo(uuid, boolean)
  to authenticated;

commit;

-- Verify (optional, run separately):
--   select name, status, is_demo from public.studios order by created_at;
--   -- every existing row must show is_demo = true.
