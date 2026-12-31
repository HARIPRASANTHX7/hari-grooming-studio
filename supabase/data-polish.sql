-- ============================================================
-- MUDIZO — data polish (safe, idempotent)
-- Fixes only clearly-wrong / missing demo data found in the
-- 2027-01-01 audit. Does NOT delete, rename or hide any shop
-- (Test Shop 1-5 and partner-registered shops are untouched;
-- Hari decides those). Safe to run again.
-- ============================================================

begin;

-- 1) Gentleman's Den says "Tue closed" in its hours label but
--    weekly_off was empty, so Tuesday was bookable. Enforce it.
update public.studios
   set weekly_off = 'tuesday'
 where slug = 'gentlemans-den'
   and weekly_off is null;

-- 2) Classic Cuts label promised different Sunday hours that the
--    booking engine cannot model (single open/close pair), so
--    the label lied on Sundays. Make label match real hours.
update public.studios
   set hours_label = '9 AM – 8 PM · All days'
 where slug = 'classic-cuts'
   and hours_label like '%Sun%';

-- 3) Backfill pincode from the address where it is present in
--    the address text but the pincode column is empty.
update public.studios
   set pincode = substring(address from '(641[0-9]{3})')
 where pincode is null
   and address ~ '641[0-9]{3}';

-- 4) Area-centroid coordinates for the seeded demo studios +
--    the two newly listed shops, so Near-me sorting and
--    distance work. Approximate area centres only — replace
--    with exact shop pins when real shops are onboarded.
--    Only fills rows that have no coordinates yet.
update public.studios s
   set latitude = v.lat, longitude = v.lng
  from (values
    ('hari-flagship',    11.0030, 76.9710),  -- Race Course
    ('royal-cuts',       11.0080, 76.9490),  -- RS Puram
    ('fade-factory',     11.0300, 77.0000),  -- Peelamedu
    ('gentlemans-den',   11.0260, 76.9440),  -- Saibaba Colony
    ('urban-edge',       11.0180, 76.9670),  -- Gandhipuram
    ('style-studio-9',   11.0780, 76.9960),  -- Saravanampatti
    ('classic-cuts',     11.0220, 76.9130),  -- Vadavalli
    ('sharp-look',       10.9990, 77.0270),  -- Singanallur
    ('pk-hair-lounge',   10.9590, 76.9540),  -- Kuniyamuthur
    ('rizwan-royal-salon',10.9900, 76.9610)  -- Ukkadam
  ) as v(slug, lat, lng)
 where s.slug = v.slug
   and s.latitude is null
   and s.longitude is null;

-- 5) starting_price must equal the cheapest active service.
update public.studios s
   set starting_price = m.min_price
  from (select studio_id, min(price) as min_price
          from public.services
         where is_active
         group by studio_id) m
 where m.studio_id = s.id
   and s.starting_price is distinct from m.min_price;

-- 6) Rating base consistency: seeded demo rating snapshot must
--    exist and never exceed the displayed review count.
update public.studios
   set rating_base = rating,
       rating_base_count = review_count
 where rating_base_count is null;

update public.studios
   set rating_base_count = review_count
 where rating_base_count > review_count;

commit;

-- Verify (expect: gentlemans-den weekly_off=tuesday; demo
-- studios have pincode + latitude; starting_price = min price):
-- select slug, weekly_off, pincode, latitude, starting_price
--   from public.studios where slug is not null order by slug;
