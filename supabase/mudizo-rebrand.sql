-- ============================================================
-- MUDIZO — rebrand migration (run once, idempotent)
-- Run AFTER security-hardening-3.sql, BEFORE pushing the
-- Mudizo frontend. Safe to re-run.
--
-- 1. New bookings get booking codes starting "MDZ-" instead
--    of "HGS-". Existing codes are stored strings and lookup
--    is by exact code (upper(trim(...))), with no format
--    constraint, so old HGS- codes keep working unchanged.
--    The function is redefined from its CURRENT live
--    definition with only the prefix literal swapped, so no
--    booking logic can drift from what is deployed.
-- 2. The demo flagship studio (seeded as "Hari Grooming
--    Studio") is renamed so it is not confused with the
--    Mudizo platform, and demo text mentioning the old
--    platform name is updated.
-- ============================================================

begin;

-- 1. Booking code prefix HGS- -> MDZ- (new bookings only).
do $$
declare
  v_def text;
begin
  select pg_get_functiondef(
    'public.create_booking_multi(uuid,uuid[],uuid,date,time,text,text,text)'
      ::regprocedure) into v_def;
  if v_def is null then
    raise exception 'create_booking_multi (8-arg) not found — run security-hardening-3.sql first';
  end if;
  if position($q$'HGS-'$q$ in v_def) > 0 then
    execute replace(v_def, $q$'HGS-'$q$, $q$'MDZ-'$q$);
  end if;
  -- Already MDZ- (re-run): nothing to do.
end $$;

-- 2. Demo flagship studio rename (only if still the old name).
update public.studios
set name = 'Race Course Grooming Co.'
where slug = 'hari-flagship'
  and name = 'Hari Grooming Studio';

update public.barbers b
set name = 'Arun'
from public.studios s
where b.studio_id = s.id
  and s.slug = 'hari-flagship'
  and b.slug = 'hari'
  and b.name = 'Hari';

-- Demo "newly listed on ..." text: old platform name -> Mudizo.
update public.studios
set about = replace(about, 'Hari Grooming Studio', 'Mudizo')
where about like '%Hari Grooming Studio%';

commit;

-- Verify (optional, run separately):
--   select name from public.studios where slug = 'hari-flagship';
--   -- next new booking_code should start with 'MDZ-';
--   -- old 'HGS-...' codes still resolve via get_my_booking.
