-- Plan coupons, Part B (owner, 1 Dec): a percentage off (1-99%) for the first N payments, e.g. "20% off: Rs 799 for
-- your first 3 yearly payments, then Rs 999 a year". Built and tested before the Cashfree sandbox check; not deployed
-- until that check passes.
--
-- 1. public.subscription_checkouts.charge_mode: who raises each charge of the mandate. 'auto' (the default, and every
--    existing row) is today's rule, unchanged: Cashfree charges the PERIODIC mandate by itself and the app only
--    records its webhooks. 'merchant' is only ever set on a checkout that used a 1-99% coupon: its mandate is
--    ON_DEMAND and the app's hourly billing job raises each charge, with an advance-notice email before it.
-- 2. public.subscription_checkouts.coupon_amount_minor and coupon_payments: the discounted price of one payment (in
--    paise, never below Rs 1 and always below the plan price) and how many payments it lasts, worked out ONCE at
--    checkout. This is the one stored figure that the price shown, the charge raised and the ledger's amount check
--    all read. Both are null on an 'auto' checkout, and both are set on a 'merchant' one (a check says so).
-- 3. public.subscription_payments.notice_sent_at: when the advance-notice email for a charge the app raised went
--    out, so each notice is sent once however often the job runs.
-- 4. A partial index for the job's "merchant charges due" query (subscription_checkouts is small: one row per
--    checkout, so the brief lock while the index is built is harmless).
-- 5. Owner (2 Dec), for a supervised LIVE test of Part B: admin-only test prices. public.plan_prices.admin_only (default
--    false, so every existing price stays a member price) marks a price only signed-in administrators are offered; the
--    app never shows or accepts it for anyone else. Such a price is at least Rs 10, and it is the ONLY kind of price
--    that may be charged every day (billing_interval 'day'), so a 50%-off-for-2-payments coupon on a Rs 10 test price
--    can be checked in about three days (Rs 5, Rs 5, then Rs 10). public.subscription_checkouts.admin_test marks a
--    checkout made with such a price; only it may use 'day'. Coupons may name 'day' (only test prices have it).
--    The three interval checks are replaced word for word (each statement is in the runner's owner-approved list):
--    every value allowed before is still allowed, and 'day' only with admin_only / admin_test.
--
-- Additive and safe to run more than once. No existing row is rewritten (the new columns' defaults are 'auto' and
-- false); paying members' prices and their charging stay exactly as they are. Reversible: drop the index, the new
-- checks and the six columns, and restore the three interval checks without 'day'.
-- statement-breakpoint
alter table public.subscription_checkouts add column if not exists charge_mode text not null default 'auto';
-- statement-breakpoint
alter table public.subscription_checkouts add column if not exists coupon_amount_minor bigint;
-- statement-breakpoint
alter table public.subscription_checkouts add column if not exists coupon_payments integer;
-- statement-breakpoint
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'subscription_checkouts_charge_mode_check'
      and conrelid = 'public.subscription_checkouts'::regclass
  ) then
    alter table public.subscription_checkouts
      add constraint subscription_checkouts_charge_mode_check check (charge_mode in ('auto', 'merchant'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'subscription_checkouts_coupon_discount_check'
      and conrelid = 'public.subscription_checkouts'::regclass
  ) then
    alter table public.subscription_checkouts
      add constraint subscription_checkouts_coupon_discount_check check (
        (charge_mode = 'auto' and coupon_amount_minor is null and coupon_payments is null)
        or (
          charge_mode = 'merchant'
          and coupon_amount_minor is not null
          and coupon_payments is not null
          and coupon_amount_minor >= 100
          and coupon_amount_minor < amount_minor
          and coupon_payments between 1 and 36
        )
      );
  end if;
end
$$;
-- statement-breakpoint
alter table public.subscription_payments add column if not exists notice_sent_at timestamptz;
-- statement-breakpoint
create index if not exists subscription_checkouts_merchant_due_idx
  on public.subscription_checkouts (next_charge_at)
  where charge_mode = 'merchant' and status in ('active', 'on_hold');
-- statement-breakpoint
alter table public.plan_prices add column if not exists admin_only boolean not null default false;
-- statement-breakpoint
alter table public.subscription_checkouts add column if not exists admin_test boolean not null default false;
-- statement-breakpoint
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'plan_prices_admin_only_amount_check'
      and conrelid = 'public.plan_prices'::regclass
  ) then
    alter table public.plan_prices
      add constraint plan_prices_admin_only_amount_check check (not admin_only or amount_minor >= 1000);
  end if;
end
$$;
-- statement-breakpoint
-- Owner-approved (2 Dec): month, half_year and year stay allowed for every price; 'day' only for an admin-only one.
alter table public.plan_prices drop constraint if exists plan_prices_interval_check, add constraint plan_prices_interval_check check (billing_interval in ('month', 'half_year', 'year') or (billing_interval = 'day' and admin_only));
-- statement-breakpoint
-- Owner-approved (2 Dec): month, half_year and year stay allowed for every checkout; 'day' only for an admin test one.
alter table public.subscription_checkouts drop constraint if exists subscription_checkouts_interval_check, add constraint subscription_checkouts_interval_check check (billing_interval in ('month', 'half_year', 'year') or (billing_interval = 'day' and admin_test));
-- statement-breakpoint
-- Owner-approved (2 Dec): a coupon may also name 'day' (only admin-only test prices have it).
alter table public.plan_coupons drop constraint if exists plan_coupons_intervals_check, add constraint plan_coupons_intervals_check check (cardinality(intervals) between 1 and 4 and intervals <@ array['month', 'half_year', 'year', 'day']::text[]);
