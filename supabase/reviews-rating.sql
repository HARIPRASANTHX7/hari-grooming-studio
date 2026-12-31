-- ============================================================
-- HARI GROOMING STUDIO — customer reviews + studio rating
-- ============================================================
-- Run AFTER schema.sql, partner-admin-upgrade.sql,
-- customer-verification.sql, security-hardening-2.sql and
-- slot-availability.sql, once, in the Supabase SQL Editor.
-- Safe to run again (idempotent).
--
-- Why: after a partner marks a booking "Complete", the customer
-- can leave a review (1–5 stars + optional text) from
-- My Bookings. Rules (unchanged from security-hardening-2):
--   * a COMPLETED booking at that studio is required;
--   * one review per customer per studio;
--   * the reviewer name comes from the verified profile.
--
-- What this file adds:
--   * submit_review() RPC — the only way to create a review
--     (direct table inserts are revoked), with clear errors:
--     login_required / invalid_rating / review_not_allowed /
--     already_reviewed. Returns the review + the studio's new
--     rating and review_count.
--   * Rating recompute: studios.rating / review_count now
--     update automatically on every review insert/update/delete.
--
-- Seeded demo numbers: demo studios carry a seeded rating and
-- review_count (e.g. 4.9 from 1,284) that does not come from
-- review rows. That seed is snapshotted ONCE into
-- rating_base / rating_base_count and treated as a weighted
-- base, so the displayed rating moves smoothly as real reviews
-- arrive instead of collapsing to the average of 2 demo rows.
-- Real partner-registered studios start at 0/0, so their rating
-- is 100% real customer reviews. When demo shops are replaced
-- with real shops, set rating_base = 0, rating_base_count = 0.
-- Only reviews with a customer_id (real, verified bookings)
-- count in the recompute; seeded demo review rows (customer_id
-- null) still display in the review list but do not move the
-- rating twice.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. SEEDED BASE SNAPSHOT (once — null guard keeps re-runs safe)
-- ------------------------------------------------------------
alter table public.studios
  add column if not exists rating_base numeric(2,1),
  add column if not exists rating_base_count integer;

update public.studios
set rating_base = rating,
    rating_base_count = review_count
where rating_base_count is null;

alter table public.studios
  alter column rating_base set default 0,
  alter column rating_base_count set default 0;

-- Partners must never edit the rating base (column grants in
-- schema.sql already limit partner updates; make sure the new
-- columns are not updatable by anon/authenticated either).
revoke update (rating_base, rating_base_count)
  on public.studios from anon, authenticated;

-- A partner registering a studio must not seed their own rating
-- base either (same sanitize trigger as security-hardening-2,
-- with the two new trust fields forced to 0).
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

-- ------------------------------------------------------------
-- 2. RATING RECOMPUTE (weighted: seed base + real reviews)
-- ------------------------------------------------------------
create or replace function public.recompute_studio_rating(p_studio_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_base numeric; v_base_count integer;
  v_sum numeric; v_count integer; v_total integer;
begin
  select coalesce(rating_base, 0), coalesce(rating_base_count, 0)
    into v_base, v_base_count
  from public.studios where id = p_studio_id;
  if not found then return; end if;

  select coalesce(sum(rating), 0), count(*)
    into v_sum, v_count
  from public.reviews
  where studio_id = p_studio_id and customer_id is not null;

  v_total := v_base_count + v_count;
  update public.studios
  set rating = case when v_total = 0 then 0
                    else round((v_base * v_base_count + v_sum) / v_total, 1)
               end,
      review_count = v_total
  where id = p_studio_id;
end;
$$;
revoke execute on function public.recompute_studio_rating(uuid)
  from public, anon, authenticated;

create or replace function public.reviews_recompute_rating()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    perform public.recompute_studio_rating(old.studio_id);
    return old;
  end if;
  perform public.recompute_studio_rating(new.studio_id);
  if tg_op = 'UPDATE' and old.studio_id is distinct from new.studio_id then
    perform public.recompute_studio_rating(old.studio_id);
  end if;
  return new;
end;
$$;
revoke execute on function public.reviews_recompute_rating()
  from public, anon, authenticated;

drop trigger if exists reviews_recompute_rating on public.reviews;
create trigger reviews_recompute_rating
  after insert or update or delete on public.reviews
  for each row execute function public.reviews_recompute_rating();

-- Bring every studio in line with the formula right away
-- (no visible change for seeded studios: base = current values).
do $$
declare r record;
begin
  for r in select id from public.studios loop
    perform public.recompute_studio_rating(r.id);
  end loop;
end $$;

-- ------------------------------------------------------------
-- 3. SUBMIT REVIEW RPC (completed booking required, 1/customer)
-- ------------------------------------------------------------
create or replace function public.submit_review(
  p_studio_id uuid, p_rating integer, p_text text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_text text := nullif(left(regexp_replace(
    coalesce(p_text, ''), '[[:cntrl:]]', '', 'g'), 500), '');
  v_review public.reviews;
  v_rating numeric; v_count integer;
begin
  if v_uid is null then
    raise exception 'login_required'; end if;
  if p_rating is null or p_rating not between 1 and 5 then
    raise exception 'invalid_rating'; end if;
  if not exists (select 1 from public.studios
                 where id = p_studio_id and status = 'approved') then
    raise exception 'review_not_allowed'; end if;
  -- Fake-review block: only a customer whose booking the studio
  -- marked Completed can review that studio.
  if not exists (select 1 from public.bookings
                 where studio_id = p_studio_id
                   and customer_id = v_uid
                   and status = 'completed') then
    raise exception 'review_not_allowed'; end if;
  if exists (select 1 from public.reviews
             where studio_id = p_studio_id and customer_id = v_uid) then
    raise exception 'already_reviewed'; end if;

  select left(regexp_replace(coalesce(name, 'Customer'),
           '[[:cntrl:]]', '', 'g'), 60)
    into v_name
  from public.profiles where id = v_uid;
  v_name := coalesce(nullif(trim(v_name), ''), 'Customer');

  insert into public.reviews
    (studio_id, customer_id, customer_name, rating, review_text)
  values (p_studio_id, v_uid, v_name, p_rating, v_text)
  returning * into v_review;

  select rating, review_count into v_rating, v_count
  from public.studios where id = p_studio_id;

  return jsonb_build_object(
    'review', to_jsonb(v_review),
    'studio_rating', v_rating,
    'studio_review_count', v_count);
exception when unique_violation then
  raise exception 'already_reviewed';
end;
$$;
revoke execute on function public.submit_review(uuid, integer, text)
  from public, anon;
grant execute on function public.submit_review(uuid, integer, text)
  to authenticated;

-- Reviews are created ONLY through submit_review() now. (The
-- reviews_insert_customer RLS policy stays as a second lock if
-- a future grant ever re-opens direct inserts.)
revoke insert, update, delete on public.reviews
  from anon, authenticated;

commit;

-- Verify (optional, run separately):
--   select name, rating, review_count, rating_base,
--          rating_base_count from public.studios limit 5;
-- After a customer reviews a studio, rating/review_count must
-- move and the review must appear in public.reviews.
