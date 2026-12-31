-- ============================================================
-- Hari Grooming Studio — backfill default service + barber
-- Run ONCE in Supabase SQL Editor (safe to re-run: idempotent).
--
-- Why: seeded pending applications (PK Hair Lounge, Rizwan Royal
-- Salon) had no services/barbers rows, so after admin approval
-- they were live in the DB but had nothing bookable. Partner
-- self-registration already creates these; this fixes studios
-- that were approved/pending without them.
-- ============================================================

-- Default service at the studio's quoted starting price.
insert into public.services (studio_id, slug, name, price, duration_min, is_active)
select s.id, 'classic', 'Classic Haircut',
       coalesce(s.starting_price, 200), 30, true
from public.studios s
where s.status in ('approved', 'pending')
  and not exists (
    select 1 from public.services v
    where v.studio_id = s.id and v.is_active
  )
on conflict (studio_id, slug)
do update set is_active = true, price = excluded.price;

-- Default barber = owner (so "any barber" booking can assign one).
insert into public.barbers (studio_id, slug, name, role, rating, is_active)
select s.id, 'owner', coalesce(nullif(s.owner_name, ''), 'Owner'),
       'Owner & Barber', 0, true
from public.studios s
where s.status in ('approved', 'pending')
  and not exists (
    select 1 from public.barbers b
    where b.studio_id = s.id and b.is_active
  )
on conflict (studio_id, slug)
do update set is_active = true;

-- Keep starting_price filled for listing fallback.
update public.studios s
set starting_price = (
  select min(v.price) from public.services v
  where v.studio_id = s.id and v.is_active
)
where s.starting_price is null
  and exists (
    select 1 from public.services v
    where v.studio_id = s.id and v.is_active
  );

-- Verify: every approved studio should now have >=1 service/barber.
select s.name, s.status, s.starting_price,
       count(distinct v.id) as active_services,
       count(distinct b.id) as active_barbers
from public.studios s
left join public.services v on v.studio_id = s.id and v.is_active
left join public.barbers  b on b.studio_id = s.id and b.is_active
where s.status = 'approved'
group by s.id, s.name, s.status, s.starting_price
order by s.name;
