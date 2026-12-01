-- Plan coupons (owner, 30 Nov): codes for Creator Pro and Organization Pro, created in Admin > Billing > Coupons
-- and entered by a member before the auto-pay checkout.
--
-- 1. public.plan_coupons: one row per code. Which plans and intervals it is for; the discount (free extra months,
--    or a percentage off for a number of billing periods); total uses and uses per member or organization; dates;
--    on/off; and whether only new subscribers may use it. Part A (this release) uses free months and 100% off;
--    the column accepts 1-100 so Part B (a smaller percentage) needs no new migration. The app refuses what it
--    cannot charge yet.
-- 2. public.plan_coupon_redemptions: one row per checkout that used a coupon (one coupon per subscription). A use
--    counts while its checkout is waiting for approval or once it was activated (read from the checkout), so an
--    abandoned setup frees its use again without a job.
-- 3. public.subscription_checkouts.coupon_free_until: the date the coupon's free time ends and the first payment is
--    taken. Access runs until then even after a free trial (the access gap the owner approved fixing on 30 Nov).
--
-- Additive and safe to run more than once. No existing row is rewritten; paying members' prices do not change.
-- Reversible: drop the two tables and the column.
-- statement-breakpoint
create table if not exists public.plan_coupons (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  note text,
  plan_codes text[] not null,
  intervals text[] not null,
  discount_kind text not null,
  percent_off integer,
  free_months integer,
  periods integer not null default 1,
  new_subscribers_only boolean not null default false,
  usage_limit integer,
  per_subject_limit integer,
  valid_from timestamptz,
  valid_until timestamptz,
  disabled_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint plan_coupons_code_check check (code ~ '^[A-Z0-9][A-Z0-9_-]{2,31}$'),
  constraint plan_coupons_note_check check (note is null or char_length(note) <= 200),
  constraint plan_coupons_plans_check check (
    cardinality(plan_codes) between 1 and 2 and plan_codes <@ array['creator_pro', 'organization_pro']::text[]
  ),
  constraint plan_coupons_intervals_check check (
    cardinality(intervals) between 1 and 3 and intervals <@ array['month', 'half_year', 'year']::text[]
  ),
  constraint plan_coupons_discount_check check (
    (discount_kind = 'percent' and percent_off between 1 and 100 and free_months is null and periods between 1 and 36)
    or (discount_kind = 'free_months' and free_months between 1 and 24 and percent_off is null and periods = 1)
  ),
  constraint plan_coupons_limits_check check (
    (usage_limit is null or usage_limit >= 1) and (per_subject_limit is null or per_subject_limit >= 1)
  ),
  constraint plan_coupons_window_check check (valid_from is null or valid_until is null or valid_until > valid_from)
);
-- statement-breakpoint
create unique index if not exists plan_coupons_code_uq on public.plan_coupons (code);
-- statement-breakpoint
alter table public.subscription_checkouts add column if not exists coupon_free_until timestamptz;
-- statement-breakpoint
create table if not exists public.plan_coupon_redemptions (
  id uuid primary key default gen_random_uuid(),
  coupon_id uuid not null references public.plan_coupons(id) on delete restrict,
  checkout_id uuid not null references public.subscription_checkouts(id) on delete cascade,
  profile_id uuid references public.profiles(id) on delete cascade,
  company_id uuid references public.companies(id) on delete cascade,
  code text not null,
  discount_kind text not null,
  percent_off integer,
  free_months integer,
  periods integer not null,
  base_amount_minor bigint not null,
  free_until timestamptz not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint plan_coupon_redemptions_subject_check check ((profile_id is null) <> (company_id is null)),
  constraint plan_coupon_redemptions_amount_check check (base_amount_minor > 0)
);
-- statement-breakpoint
create unique index if not exists plan_coupon_redemptions_checkout_uq on public.plan_coupon_redemptions (checkout_id);
-- statement-breakpoint
create index if not exists plan_coupon_redemptions_coupon_idx on public.plan_coupon_redemptions (coupon_id, created_at desc);
