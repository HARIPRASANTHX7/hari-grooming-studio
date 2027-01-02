-- ============================================================
-- MUDIZO — partner waitlist slot-opened prompt (2027-01-02)
-- Run AFTER delete-guard.sql, once, in the Supabase SQL
-- Editor, BEFORE pushing the matching frontend.
-- Safe to run again (idempotent).
--
-- Privacy: partner sees ONLY that a slot opened and the
-- waiting customer was notified in the app. No customer
-- name, mobile, email or id is ever returned.
-- ============================================================

begin;

create or replace function public.partner_waitlist_alerts()
returns table (
  studio_id uuid,
  booking_date date,
  slot_time time,
  service_names text,
  claim_deadline timestamptz,
  waiting_count bigint
)
language sql stable security definer set search_path = public as $$
  select w.studio_id, w.booking_date, w.slot_time,
         w.service_names, w.claim_deadline,
         (select count(*) from public.slot_waitlist q
           where q.studio_id = w.studio_id
             and q.booking_date = w.booking_date
             and q.slot_time = w.slot_time
             and q.status = 'waiting')
  from public.slot_waitlist w
  join public.studios s on s.id = w.studio_id
  where w.status = 'notified'
    and w.claim_deadline > now()
    and (s.owner_id = auth.uid() or public.is_admin())
  order by w.claim_deadline;
$$;
revoke execute on function public.partner_waitlist_alerts()
  from public, anon;
grant execute on function public.partner_waitlist_alerts()
  to authenticated;

commit;
