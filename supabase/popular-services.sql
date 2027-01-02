-- ============================================================
-- MUDIZO — popular services (2027-01-02)
-- Partner marks up to 3 services Popular; they show first for
-- customers with a Popular badge. Server enforces max 3 per
-- studio. Idempotent. Run once in Supabase SQL Editor.
-- ============================================================

alter table public.services
  add column if not exists is_popular boolean not null default false;

grant select (is_popular) on public.services to anon, authenticated;
grant update (is_popular) on public.services to authenticated;

create or replace function public.guard_popular_limit()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.is_popular and (tg_op = 'INSERT' or coalesce(old.is_popular, false) = false) then
    if (select count(*) from public.services
        where studio_id = new.studio_id and is_popular and id <> new.id) >= 3 then
      raise exception 'popular_limit';
    end if;
  end if;
  return new;
end; $$;
revoke execute on function public.guard_popular_limit()
  from public, anon, authenticated;

drop trigger if exists services_popular_limit_guard on public.services;
create trigger services_popular_limit_guard
  before insert or update of is_popular on public.services
  for each row execute function public.guard_popular_limit();
