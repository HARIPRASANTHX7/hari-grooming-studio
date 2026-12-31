-- ============================================================
-- MUDIZO — customer feedback + review hardening
-- ============================================================
-- Run AFTER schema.sql, partner-admin-upgrade.sql,
-- customer-verification.sql, security-hardening-2.sql,
-- slot-availability.sql, reviews-rating.sql,
-- multi-service-booking.sql, security-hardening-3.sql and
-- mudizo-rebrand.sql, once, in the Supabase SQL Editor.
-- Safe to run again (idempotent).
--
-- What this adds:
--   * feedback table — general customer feedback, separate from
--     studio reviews. Locked: no direct anon/authenticated
--     select/insert/update/delete at all (RLS on, no policies,
--     grants revoked). Only the RPCs below touch it.
--   * submit_feedback() — logged-in customers (account attached,
--     name/mobile taken from profile) and guests (optional
--     name + optional mobile if they want a reply). Validates
--     category, message length (5–1000 chars), optional app
--     star rating (1–5), optional booking code, and blocks
--     contact info in the message (contains_contact_info from
--     security-hardening-3). Rate limit: max 5 feedback per
--     IST day per account, or per mobile for guests who give
--     one, or per identical message for anonymous guests.
--   * my_feedback() — a logged-in customer sees only their own
--     feedback with status + admin reply.
--   * admin_feedback() — admin-only list (latest 500) with
--     customer name/mobile, category, message, booking code.
--   * admin_set_feedback_status(id, status, admin_reply) —
--     admin-only: new / seen / resolved + reply text (reply is
--     shown to the customer in My Bookings; contact info in the
--     reply is blocked so communication stays in-app).
--   * Review hardening: partial unique index so one customer
--     can never hold two reviews for the same studio, even in
--     a race (submit_review already checks; this is the lock).
--     Created only when no duplicates exist, so this migration
--     can never fail on old data.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. FEEDBACK TABLE (locked down)
-- ------------------------------------------------------------
create table if not exists public.feedback (
  id              uuid primary key default gen_random_uuid(),
  customer_id     uuid references public.profiles (id) on delete set null,
  customer_name   text,
  customer_mobile text check (customer_mobile is null
                              or customer_mobile ~ '^[6-9][0-9]{9}$'),
  category        text not null check (category in
                    ('booking_issue', 'studio_issue', 'app_problem',
                     'suggestion', 'other')),
  message         text not null check (char_length(message) between 5 and 1000),
  app_rating      integer check (app_rating is null
                                 or app_rating between 1 and 5),
  booking_code    text check (booking_code is null
                              or char_length(booking_code) <= 32),
  status          text not null default 'new'
                  check (status in ('new', 'seen', 'resolved')),
  admin_reply     text check (admin_reply is null
                              or char_length(admin_reply) <= 1000),
  replied_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists feedback_created_idx
  on public.feedback (created_at desc);
create index if not exists feedback_customer_idx
  on public.feedback (customer_id, created_at desc);
create index if not exists feedback_status_idx
  on public.feedback (status, created_at desc);

alter table public.feedback enable row level security;
-- No policies on purpose: nobody reads/writes this table
-- directly. Security-definer RPCs below are the only doors.
revoke all on public.feedback from public, anon, authenticated;

drop trigger if exists feedback_touch on public.feedback;
create trigger feedback_touch before update on public.feedback
  for each row execute function public.touch_updated_at();

-- ------------------------------------------------------------
-- 2. SUBMIT FEEDBACK (customer + guest)
-- ------------------------------------------------------------
create or replace function public.submit_feedback(
  p_category text,
  p_message text,
  p_app_rating integer default null,
  p_booking_code text default null,
  p_name text default null,
  p_mobile text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_category text := lower(trim(coalesce(p_category, '')));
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
  if v_category not in ('booking_issue', 'studio_issue',
                        'app_problem', 'suggestion', 'other') then
    raise exception 'invalid_category'; end if;
  if char_length(v_message) < 5 then
    raise exception 'message_too_short'; end if;
  if char_length(v_message) > 1000 then
    raise exception 'message_too_long'; end if;
  if p_app_rating is not null and p_app_rating not between 1 and 5 then
    raise exception 'invalid_rating'; end if;
  if v_code is not null and v_code !~ '^[A-Z0-9][A-Z0-9\-]{2,31}$' then
    raise exception 'invalid_booking_code'; end if;
  if public.contains_contact_info(v_message) then
    raise exception 'contact_info_not_allowed'; end if;

  if v_uid is not null then
    -- Logged in: identity comes from the verified profile,
    -- never from what the form typed.
    select left(regexp_replace(coalesce(name, 'Customer'),
             '[[:cntrl:]]', '', 'g'), 60), mobile
      into v_name, v_mobile
    from public.profiles where id = v_uid;
    v_name := coalesce(nullif(trim(v_name), ''), 'Customer');
  else
    -- Guest: name/mobile optional (mobile only if they want a
    -- reply). Normalise +91 / leading 0, then validate.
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

  -- Rate limit: max 5 per IST day per account; guests are
  -- counted by mobile when given, else by identical message
  -- (stops copy-paste spam without needing an IP).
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
     message, app_rating, booking_code)
  values
    (v_uid, v_name, v_mobile, v_category,
     v_message, p_app_rating, v_code)
  returning * into v_row;

  return jsonb_build_object(
    'id', v_row.id,
    'category', v_row.category,
    'status', v_row.status,
    'created_at', v_row.created_at);
end;
$$;
revoke execute on function public.submit_feedback(
  text, text, integer, text, text, text) from public;
grant execute on function public.submit_feedback(
  text, text, integer, text, text, text) to anon, authenticated;

-- ------------------------------------------------------------
-- 3. CUSTOMER: MY FEEDBACK + ADMIN REPLY
-- ------------------------------------------------------------
create or replace function public.my_feedback()
returns table (
  id uuid, category text, message text, app_rating integer,
  booking_code text, status text, admin_reply text,
  replied_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'login_required'; end if;
  return query
  select f.id, f.category, f.message, f.app_rating,
         f.booking_code, f.status, f.admin_reply,
         f.replied_at, f.created_at
  from public.feedback f
  where f.customer_id = auth.uid()
  order by f.created_at desc
  limit 50;
end;
$$;
revoke execute on function public.my_feedback() from public, anon;
grant execute on function public.my_feedback() to authenticated;

-- ------------------------------------------------------------
-- 4. ADMIN: LIST + STATUS/REPLY
-- ------------------------------------------------------------
create or replace function public.admin_feedback()
returns table (
  id uuid, customer_id uuid, customer_name text,
  customer_mobile text, category text, message text,
  app_rating integer, booking_code text, status text,
  admin_reply text, replied_at timestamptz,
  created_at timestamptz, updated_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  return query
  select f.id, f.customer_id, f.customer_name, f.customer_mobile,
         f.category, f.message, f.app_rating, f.booking_code,
         f.status, f.admin_reply, f.replied_at,
         f.created_at, f.updated_at
  from public.feedback f
  order by (f.status = 'new') desc, f.created_at desc
  limit 500;
end;
$$;
revoke execute on function public.admin_feedback() from public, anon;
grant execute on function public.admin_feedback() to authenticated;

create or replace function public.admin_set_feedback_status(
  p_feedback_id uuid, p_status text, p_admin_reply text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status text := lower(trim(coalesce(p_status, '')));
  v_reply text := nullif(left(trim(regexp_replace(
    coalesce(p_admin_reply, ''), '[[:cntrl:]]', '', 'g')), 1000), '');
  v_row public.feedback;
begin
  if not public.is_admin() then
    raise exception 'admin_only'; end if;
  if v_status not in ('new', 'seen', 'resolved') then
    raise exception 'invalid_status'; end if;
  if v_reply is not null and public.contains_contact_info(v_reply) then
    raise exception 'contact_info_not_allowed'; end if;

  update public.feedback
  set status = v_status,
      admin_reply = coalesce(v_reply, admin_reply),
      replied_at = case when v_reply is not null then now()
                        else replied_at end
  where id = p_feedback_id
  returning * into v_row;
  if not found then
    raise exception 'feedback_not_found'; end if;

  return jsonb_build_object(
    'id', v_row.id, 'status', v_row.status,
    'admin_reply', v_row.admin_reply,
    'replied_at', v_row.replied_at,
    'updated_at', v_row.updated_at);
end;
$$;
revoke execute on function public.admin_set_feedback_status(
  uuid, text, text) from public, anon;
grant execute on function public.admin_set_feedback_status(
  uuid, text, text) to authenticated;

-- ------------------------------------------------------------
-- 5. REVIEW HARDENING: one review per customer per studio,
--    enforced by the database itself (race-proof).
-- ------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from public.reviews
    where customer_id is not null
    group by studio_id, customer_id
    having count(*) > 1
  ) then
    create unique index if not exists reviews_one_per_customer_idx
      on public.reviews (studio_id, customer_id)
      where customer_id is not null;
  end if;
end $$;

commit;

-- Verify (optional, run separately):
--   select category, status, count(*) from public.feedback
--   group by category, status;
-- Anon direct read must fail:
--   select * from public.feedback limit 1;  -- as anon: denied
