-- ============================================================
-- MUDIZO — pre-launch improvements
-- Run AFTER audit-improvements.sql (migration 14), once, in the
-- Supabase SQL Editor. Safe to run again (idempotent).
--
-- Adds only real pre-launch gaps (no dummy data):
--   * report_studio() — customer reports a studio; lands in the
--     admin Feedback/complaints tab with studio context attached
--     (feedback.studio_id). Same validation + rate limit family
--     as submit_feedback; contact info blocked.
--   * Review moderation — reviews.is_hidden; hidden reviews are
--     excluded from public reads, partner review list and the
--     rating recompute. admin_reviews() +
--     admin_set_review_hidden() are admin-only.
--   * Admin customer management — admin_customers() lists
--     accounts (name/mobile/role/bookings/no-shows/block state),
--     admin_block_customer() blocks an account + mobile for a
--     chosen number of days (existing admin_unblock_customer
--     reverses it). Admin-only.
--   * Basic audit log — admin_audit_log table (locked) filled by
--     triggers when an ADMIN approves/rejects/suspends/removes a
--     studio, blocks/unblocks a customer, resolves feedback, or
--     hides/restores a review. admin_audit_entries() admin-only.
-- Instant-booking model is unchanged: no partner accept/reject
-- step is added (BookMyShow-style instant confirmation stays).
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. REPORT A STUDIO (feedback gains studio context)
-- ------------------------------------------------------------
alter table public.feedback
  add column if not exists studio_id uuid
    references public.studios (id) on delete set null;

create index if not exists feedback_studio_idx
  on public.feedback (studio_id, created_at desc);

create or replace function public.report_studio(
  p_studio_id uuid,
  p_message text,
  p_booking_code text default null,
  p_name text default null,
  p_mobile text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_message text := trim(regexp_replace(
    coalesce(p_message, ''), '[[:cntrl:]]', '', 'g'));
  v_code text := nullif(upper(trim(coalesce(p_booking_code, ''))), '');
  v_name text := nullif(left(trim(regexp_replace(
    coalesce(p_name, ''), '[[:cntrl:]]', '', 'g')), 60), '');
  v_mobile text := nullif(regexp_replace(
    coalesce(p_mobile, ''), '[^0-9]', '', 'g'), '');
  v_today_count integer;
  v_row public.feedback;
begin
  if p_studio_id is null or not exists (
    select 1 from public.studios
    where id = p_studio_id and status = 'approved') then
    raise exception 'studio_not_found'; end if;
  if char_length(v_message) < 5 then
    raise exception 'message_too_short'; end if;
  if char_length(v_message) > 1000 then
    raise exception 'message_too_long'; end if;
  if v_code is not null and v_code !~ '^[A-Z0-9][A-Z0-9\-]{2,31}$' then
    raise exception 'invalid_booking_code'; end if;
  if public.contains_contact_info(v_message) then
    raise exception 'contact_info_not_allowed'; end if;

  if v_uid is not null then
    select left(regexp_replace(coalesce(name, 'Customer'),
             '[[:cntrl:]]', '', 'g'), 60), mobile
      into v_name, v_mobile
    from public.profiles where id = v_uid;
    v_name := coalesce(nullif(trim(v_name), ''), 'Customer');
  else
    if v_mobile is not null then
      if char_length(v_mobile) = 12 and left(v_mobile, 2) = '91' then
        v_mobile := right(v_mobile, 10);
      elsif char_length(v_mobile) = 11 and left(v_mobile, 1) = '0' then
        v_mobile := right(v_mobile, 10);
      end if;
      if v_mobile !~ '^[6-9][0-9]{9}$' then
        raise exception 'invalid_mobile'; end if;
    end if;
    v_name := coalesce(v_name, 'Guest');
  end if;

  -- Same daily cap as feedback (shared pool, stops report spam).
  select count(*) into v_today_count
  from public.feedback f
  where (f.created_at at time zone 'Asia/Kolkata')::date
        = (now() at time zone 'Asia/Kolkata')::date
    and case
          when v_uid is not null then f.customer_id = v_uid
          when v_mobile is not null then f.customer_id is null
                                         and f.customer_mobile = v_mobile
          else f.customer_id is null and f.customer_mobile is null
               and lower(f.message) = lower(v_message)
        end;
  if v_today_count >= 5 then
    raise exception 'feedback_rate_limited'; end if;

  insert into public.feedback
    (customer_id, customer_name, customer_mobile, category,
     message, booking_code, studio_id)
  values
    (v_uid, v_name, v_mobile, 'studio_issue',
     v_message, v_code, p_studio_id)
  returning * into v_row;

  return jsonb_build_object(
    'id', v_row.id, 'category', v_row.category,
    'status', v_row.status, 'studio_id', v_row.studio_id,
    'created_at', v_row.created_at);
end;
$$;
revoke execute on function public.report_studio(
  uuid, text, text, text, text) from public;
grant execute on function public.report_studio(
  uuid, text, text, text, text) to anon, authenticated;

-- Admin feedback list now carries the reported studio.
drop function if exists public.admin_feedback();
create function public.admin_feedback()
returns table (
  id uuid, customer_id uuid, customer_name text,
  customer_mobile text, category text, message text,
  app_rating integer, booking_code text, status text,
  admin_reply text, replied_at timestamptz,
  created_at timestamptz, updated_at timestamptz,
  studio_id uuid, studio_name text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select f.id, f.customer_id, f.customer_name, f.customer_mobile,
         f.category, f.message, f.app_rating, f.booking_code,
         f.status, f.admin_reply, f.replied_at,
         f.created_at, f.updated_at, f.studio_id, s.name
  from public.feedback f
  left join public.studios s on s.id = f.studio_id
  order by (f.status = 'new') desc, f.created_at desc
  limit 500;
end;
$$;
revoke execute on function public.admin_feedback() from public, anon;
grant execute on function public.admin_feedback() to authenticated;

-- ------------------------------------------------------------
-- 2. REVIEW MODERATION (hide / restore, rating recompute)
-- ------------------------------------------------------------
alter table public.reviews
  add column if not exists is_hidden boolean not null default false;

-- Hidden reviews never reach the public.
drop policy if exists reviews_select_public on public.reviews;
create policy reviews_select_public on public.reviews
  for select to anon, authenticated
  using (
    (not is_hidden and exists (
      select 1 from public.studios s
      where s.id = studio_id and s.status = 'approved'))
    or public.is_admin()
  );
revoke update (is_hidden) on public.reviews from anon, authenticated;
revoke insert (is_hidden) on public.reviews from anon, authenticated;

-- Rating recompute excludes hidden reviews (seeded base logic
-- from reviews-rating.sql is otherwise unchanged).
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
  where studio_id = p_studio_id and customer_id is not null
    and not is_hidden;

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

-- Partner review list excludes moderated (hidden) reviews.
create or replace function public.partner_my_reviews()
returns table (
  id uuid, studio_id uuid, studio_name text,
  customer_name text, rating integer, review_text text,
  partner_reply text, partner_replied_at timestamptz,
  created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select r.id, r.studio_id, s.name, r.customer_name,
         r.rating, r.review_text, r.partner_reply,
         r.partner_replied_at, r.created_at
  from public.reviews r
  join public.studios s on s.id = r.studio_id
  where (s.owner_id = auth.uid() or public.is_admin())
    and not r.is_hidden
  order by r.created_at desc
  limit 200;
end; $$;
revoke execute on function public.partner_my_reviews()
  from public, anon;
grant execute on function public.partner_my_reviews()
  to authenticated;

create or replace function public.admin_reviews()
returns table (
  id uuid, studio_id uuid, studio_name text,
  customer_name text, rating integer, review_text text,
  partner_reply text, is_hidden boolean,
  is_seeded boolean, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select r.id, r.studio_id, s.name, r.customer_name, r.rating,
         r.review_text, r.partner_reply, r.is_hidden,
         (r.customer_id is null), r.created_at
  from public.reviews r
  join public.studios s on s.id = r.studio_id
  order by r.created_at desc
  limit 500;
end;
$$;
revoke execute on function public.admin_reviews() from public, anon;
grant execute on function public.admin_reviews() to authenticated;

create or replace function public.admin_set_review_hidden(
  p_review_id uuid, p_hidden boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_review public.reviews;
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  update public.reviews
  set is_hidden = coalesce(p_hidden, false)
  where id = p_review_id
  returning * into v_review;
  if not found then
    raise exception 'review_not_found'; end if;
  -- Rating trigger on reviews fires on update; recompute is
  -- automatic. Return the studio's fresh numbers.
  return jsonb_build_object(
    'id', v_review.id, 'is_hidden', v_review.is_hidden,
    'studio_rating', (select rating from public.studios
                      where id = v_review.studio_id),
    'studio_review_count', (select review_count from public.studios
                            where id = v_review.studio_id));
end;
$$;
revoke execute on function public.admin_set_review_hidden(uuid, boolean)
  from public, anon;
grant execute on function public.admin_set_review_hidden(uuid, boolean)
  to authenticated;

-- ------------------------------------------------------------
-- 3. ADMIN CUSTOMER MANAGEMENT (list + block; unblock exists)
-- ------------------------------------------------------------
create or replace function public.admin_customers(
  p_search text default null)
returns table (
  profile_id uuid, name text, mobile text, role text,
  created_at timestamptz, bookings_count bigint,
  completed_count bigint, no_show_count bigint,
  blocked_until timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare v_q text := nullif(lower(trim(coalesce(p_search, ''))), '');
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select p.id, p.name, p.mobile, p.role, p.created_at,
    (select count(*) from public.bookings b
      where b.customer_id = p.id),
    (select count(*) from public.bookings b
      where b.customer_id = p.id and b.status = 'completed'),
    (select count(*) from public.bookings b
      where b.status = 'no_show'
        and (b.customer_id = p.id or b.customer_mobile = p.mobile)
        and (p.no_show_cleared_at is null
             or b.outcome_marked_at > p.no_show_cleared_at)),
    case when p.booking_blocked_until > now()
         then p.booking_blocked_until end
  from public.profiles p
  where v_q is null
     or lower(coalesce(p.name, '')) like '%' || v_q || '%'
     or coalesce(p.mobile, '') like '%' || v_q || '%'
     or p.role = v_q
  order by p.created_at desc
  limit 500;
end;
$$;
revoke execute on function public.admin_customers(text)
  from public, anon;
grant execute on function public.admin_customers(text)
  to authenticated;

create or replace function public.admin_block_customer(
  p_profile_id uuid, p_days integer default 30)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles;
  v_until timestamptz;
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  if p_days is null or p_days not between 1 and 365 then
    raise exception 'invalid_days'; end if;
  select * into v_profile from public.profiles
  where id = p_profile_id for update;
  if not found then
    raise exception 'customer_not_found'; end if;
  if v_profile.role = 'admin' then
    raise exception 'cannot_block_admin'; end if;
  v_until := now() + make_interval(days => p_days);
  update public.profiles
  set booking_blocked_until = v_until
  where id = p_profile_id;
  if v_profile.mobile is not null then
    insert into public.blocked_mobiles (mobile, blocked_until, reason)
    values (v_profile.mobile, v_until, 'admin_block')
    on conflict (mobile) do update
      set blocked_until = excluded.blocked_until,
          reason = excluded.reason;
  end if;
  return jsonb_build_object(
    'profile_id', p_profile_id, 'blocked_until', v_until);
end;
$$;
revoke execute on function public.admin_block_customer(uuid, integer)
  from public, anon;
grant execute on function public.admin_block_customer(uuid, integer)
  to authenticated;

-- ------------------------------------------------------------
-- 4. BASIC AUDIT LOG (admin actions, trigger-filled, locked)
-- ------------------------------------------------------------
create table if not exists public.admin_audit_log (
  id          uuid primary key default gen_random_uuid(),
  actor_id    uuid,
  action      text not null check (char_length(action) <= 60),
  entity_type text not null check (char_length(entity_type) <= 40),
  entity_id   text,
  detail      text check (detail is null or char_length(detail) <= 300),
  created_at  timestamptz not null default now()
);
create index if not exists admin_audit_log_created_idx
  on public.admin_audit_log (created_at desc);
alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from public, anon, authenticated;

create or replace function public.log_admin_action(
  p_action text, p_entity_type text, p_entity_id text,
  p_detail text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Only genuine admin actions are logged. Automatic system
  -- changes (no-show auto-block by a partner, rating recompute)
  -- have a non-admin actor and are skipped.
  if not public.is_admin() then return; end if;
  insert into public.admin_audit_log
    (actor_id, action, entity_type, entity_id, detail)
  values (auth.uid(), left(p_action, 60), left(p_entity_type, 40),
          left(p_entity_id, 80), left(p_detail, 300));
end;
$$;
revoke execute on function public.log_admin_action(text, text, text, text)
  from public, anon, authenticated;

create or replace function public.audit_studio_change()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    perform public.log_admin_action(
      'studio_removed', 'studio', old.id::text, old.name);
    return old;
  end if;
  if new.status is distinct from old.status then
    perform public.log_admin_action(
      'studio_status_' || new.status, 'studio', new.id::text,
      new.name || ' (' || old.status || ' -> ' || new.status || ')');
  end if;
  return new;
end;
$$;
revoke execute on function public.audit_studio_change()
  from public, anon, authenticated;
drop trigger if exists studios_audit on public.studios;
create trigger studios_audit
  after update of status or delete on public.studios
  for each row execute function public.audit_studio_change();

create or replace function public.audit_profile_block_change()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.booking_blocked_until is distinct from old.booking_blocked_until then
    perform public.log_admin_action(
      case when new.booking_blocked_until is null
           then 'customer_unblocked' else 'customer_blocked' end,
      'customer', new.id::text,
      coalesce(new.name, 'Customer') ||
        coalesce(' · ' || new.mobile, ''));
  end if;
  return new;
end;
$$;
revoke execute on function public.audit_profile_block_change()
  from public, anon, authenticated;
drop trigger if exists profiles_audit_block on public.profiles;
create trigger profiles_audit_block
  after update of booking_blocked_until on public.profiles
  for each row execute function public.audit_profile_block_change();

create or replace function public.audit_feedback_change()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    perform public.log_admin_action(
      'feedback_' || new.status, 'feedback', new.id::text,
      new.category || ' from ' || coalesce(new.customer_name, 'Guest'));
  end if;
  return new;
end;
$$;
revoke execute on function public.audit_feedback_change()
  from public, anon, authenticated;
drop trigger if exists feedback_audit on public.feedback;
create trigger feedback_audit
  after update of status on public.feedback
  for each row execute function public.audit_feedback_change();

create or replace function public.audit_review_change()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.is_hidden is distinct from old.is_hidden then
    perform public.log_admin_action(
      case when new.is_hidden then 'review_hidden'
           else 'review_restored' end,
      'review', new.id::text,
      new.customer_name || ' · ' || new.rating || ' stars');
  end if;
  return new;
end;
$$;
revoke execute on function public.audit_review_change()
  from public, anon, authenticated;
drop trigger if exists reviews_audit_hidden on public.reviews;
create trigger reviews_audit_hidden
  after update of is_hidden on public.reviews
  for each row execute function public.audit_review_change();

create or replace function public.admin_audit_entries(
  p_limit integer default 100)
returns table (
  id uuid, actor_id uuid, action text, entity_type text,
  entity_id text, detail text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select a.id, a.actor_id, a.action, a.entity_type,
         a.entity_id, a.detail, a.created_at
  from public.admin_audit_log a
  order by a.created_at desc
  limit least(greatest(coalesce(p_limit, 100), 1), 500);
end;
$$;
revoke execute on function public.admin_audit_entries(integer)
  from public, anon;
grant execute on function public.admin_audit_entries(integer)
  to authenticated;

commit;

-- Verify (optional, run separately):
--   select * from public.admin_audit_log limit 1; -- anon: denied
--   select is_hidden, count(*) from public.reviews group by 1;
