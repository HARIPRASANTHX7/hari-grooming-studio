-- ============================================================
-- MUDIZO — daily break window (2027-01-02)
-- Partner sets an optional daily break (e.g. lunch 1–2 PM) in
-- Edit studio details. Customer slots overlapping the break are
-- hidden in the app; this migration enforces it server-side:
-- a non-walk-in booking (online create or reschedule) whose
-- visit overlaps the studio break is rejected 'studio_break'.
-- Walk-ins / quick blocks are exempt (partner is physically
-- there). Waitlist joins for break slots are also rejected.
-- Idempotent. Run once in Supabase SQL Editor.
-- ============================================================

alter table public.studios
  add column if not exists break_start time,
  add column if not exists break_end time;

do $$ begin
  alter table public.studios add constraint studios_break_window_check
    check ((break_start is null and break_end is null)
        or (break_start is not null and break_end is not null
            and break_end > break_start
            and break_start >= open_time
            and break_end <= close_time));
exception when duplicate_object then null; end $$;

grant select (break_start, break_end)
  on public.studios to anon, authenticated;
grant update (break_start, break_end)
  on public.studios to authenticated;

create or replace function public.guard_studio_break()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_studio public.studios;
  v_duration integer;
begin
  -- Only confirmed online bookings; walk-ins exempt.
  if tg_table_name = 'bookings' then
    if coalesce(new.is_walk_in, false) or new.status <> 'confirmed' then
      return new;
    end if;
  end if;
  select * into v_studio from public.studios where id = new.studio_id;
  if not found or v_studio.break_start is null then
    return new;
  end if;
  v_duration := coalesce(new.total_duration_min, 30);
  if new.slot_time < v_studio.break_end
     and v_studio.break_start
         < new.slot_time + make_interval(mins => v_duration) then
    raise exception 'studio_break';
  end if;
  return new;
end; $$;
revoke execute on function public.guard_studio_break()
  from public, anon, authenticated;

drop trigger if exists bookings_studio_break_guard on public.bookings;
create trigger bookings_studio_break_guard
  before insert or update of slot_time, booking_date, status
  on public.bookings
  for each row execute function public.guard_studio_break();

drop trigger if exists waitlist_studio_break_guard
  on public.slot_waitlist;
create trigger waitlist_studio_break_guard
  before insert on public.slot_waitlist
  for each row execute function public.guard_studio_break();
