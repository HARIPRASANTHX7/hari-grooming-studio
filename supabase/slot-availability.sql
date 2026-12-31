-- ============================================================
-- HARI GROOMING STUDIO — slot availability ("Sold" slots)
-- ============================================================
-- Run AFTER schema.sql, partner-admin-upgrade.sql,
-- customer-verification.sql and security-hardening-2.sql, once,
-- in the Supabase SQL Editor. Safe to run again (idempotent).
--
-- Why: customers must see booked times as "Sold" BEFORE opening
-- the booking sheet (studio cards + studio detail "Today's
-- slots"), and a long service must block the overlapping times
-- too (a 60-min booking at 10:00 makes 10:30 Sold for that
-- barber — create_booking already enforces this server-side).
--
--   * booked_slots() now also returns duration_min.
--   * slot_availability(p_date) returns every approved studio's
--     booked times for one date in ONE call (for the listing).
--
-- SECURITY: both return ONLY studio/slot/barber/duration.
-- Customer name, mobile, booking code etc. are never exposed.
-- Only 'confirmed' bookings of 'approved' studios, only for
-- dates inside the bookable window (today .. today+30, IST).
-- ============================================================

begin;

-- Return type changes (extra column) → drop + recreate.
drop function if exists public.booked_slots(uuid, date);
create function public.booked_slots(p_studio_id uuid, p_date date)
returns table (slot_time time, barber_id uuid, duration_min integer)
language sql stable security definer set search_path = public as $$
  select b.slot_time, b.barber_id, coalesce(sv.duration_min, 30)
  from public.bookings b
  join public.studios s on s.id = b.studio_id and s.status = 'approved'
  left join public.services sv on sv.id = b.service_id
  where b.studio_id = p_studio_id
    and b.booking_date = p_date
    and p_date between (now() at time zone 'Asia/Kolkata')::date
                   and (now() at time zone 'Asia/Kolkata')::date + 30
    and b.status = 'confirmed';
$$;
revoke execute on function public.booked_slots(uuid, date) from public;
grant execute on function public.booked_slots(uuid, date)
  to anon, authenticated;

create or replace function public.slot_availability(p_date date)
returns table (studio_id uuid, slot_time time, barber_id uuid,
               duration_min integer)
language sql stable security definer set search_path = public as $$
  select b.studio_id, b.slot_time, b.barber_id,
         coalesce(sv.duration_min, 30)
  from public.bookings b
  join public.studios s on s.id = b.studio_id and s.status = 'approved'
  left join public.services sv on sv.id = b.service_id
  where b.booking_date = p_date
    and p_date between (now() at time zone 'Asia/Kolkata')::date
                   and (now() at time zone 'Asia/Kolkata')::date + 30
    and b.status = 'confirmed';
$$;
revoke execute on function public.slot_availability(date) from public;
grant execute on function public.slot_availability(date)
  to anon, authenticated;

commit;

-- Verify (optional, run separately):
--   select * from public.slot_availability(
--     (now() at time zone 'Asia/Kolkata')::date);
-- No customer name/mobile columns must appear.
