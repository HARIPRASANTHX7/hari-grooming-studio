-- Five TEST shop applications for admin approval testing (2026-12-31).
-- Safe to re-run: slugs are unique, duplicates are skipped.
insert into public.studios
  (slug, owner_name, name, area, city, address, phone, whatsapp, about, tags,
   rating, review_count, open_time, close_time, hours_label, is_open, status, starting_price)
values
  ('test-shop-1', 'Test Owner 1', 'Test Shop 1 - Alpha Cuts', 'Podanur', 'Coimbatore',
   '1, Test Street, Podanur, Coimbatore 641023', '9000000001', '9000000001',
   'Test shop for admin approval check.', array['Test'], 0, 0, '10:00', '21:00', '10 AM - 9 PM', true, 'pending', 150),
  ('test-shop-2', 'Test Owner 2', 'Test Shop 2 - Beta Salon', 'Kovaipudur', 'Coimbatore',
   '2, Test Street, Kovaipudur, Coimbatore 641042', '9000000002', '9000000002',
   'Test shop for admin approval check.', array['Test'], 0, 0, '10:00', '21:00', '10 AM - 9 PM', true, 'pending', 170),
  ('test-shop-3', 'Test Owner 3', 'Test Shop 3 - City Style', 'Thudiyalur', 'Coimbatore',
   '3, Test Street, Thudiyalur, Coimbatore 641034', '9000000003', '9000000003',
   'Test shop for admin approval check.', array['Test'], 0, 0, '09:30', '21:30', '9:30 AM - 9:30 PM', true, 'pending', 190),
  ('test-shop-4', 'Test Owner 4', 'Test Shop 4 - Fresh Look', 'Hopes College', 'Coimbatore',
   '4, Test Street, Hopes College, Coimbatore 641004', '9000000004', '9000000004',
   'Test shop for admin approval check.', array['Test'], 0, 0, '10:00', '22:00', '10 AM - 10 PM', true, 'pending', 210),
  ('test-shop-5', 'Test Owner 5', 'Test Shop 5 - Grand Grooming', 'RS Puram', 'Coimbatore',
   '5, Test Street, RS Puram, Coimbatore 641002', '9000000005', '9000000005',
   'Test shop for admin approval check.', array['Test'], 0, 0, '09:00', '21:00', '9 AM - 9 PM', true, 'pending', 230)
on conflict (slug) do nothing;

insert into public.services (studio_id, slug, name, price, duration_min, is_active)
select s.id, 'classic-haircut', 'Classic Haircut', s.starting_price, 30, true
from public.studios s
where s.slug like 'test-shop-%'
  and not exists (select 1 from public.services v where v.studio_id = s.id);

insert into public.barbers (studio_id, slug, name, role, is_active)
select s.id, 'owner', s.owner_name, 'Owner / Senior Barber', true
from public.studios s
where s.slug like 'test-shop-%'
  and not exists (select 1 from public.barbers b where b.studio_id = s.id);

select name, area, status, starting_price from public.studios
where slug like 'test-shop-%' order by slug;
