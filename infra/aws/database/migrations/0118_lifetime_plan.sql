-- Founding Member, Lifetime (owner, plan approved Dec 2026): a one-time Creator Pro plan for Rs 50,000 including GST,
-- limited to a number of places (10) and an end date, both admin settings. Website only. The switch, the limit and the
-- end date live in public.site_settings (key 'founding_member_plan', no migration needed); the switch is off by default.
--
-- 1. public.lifetime_plan_orders: one row per one-time order, from the moment checkout starts. The Cashfree order id is
--    'pln_' + the order id without dashes (the prefix reserved for plans, payments/order-ids.ts). It keeps the status,
--    the amount in paise with its GST split (the price includes GST), what was actually paid, the refund fields like
--    course orders (0047), the billing details the tax invoice needs like course orders (0076), and the terms the
--    member accepted before paying.
--    - Seat hold: an open order ('created') holds one of the places until seat_held_until, so two members can never pay
--      for the last place. Places taken = paid orders that are honoured (no refund_due_reason) + open orders whose hold
--      has not run out. A refunded order gives its place back. The app counts and creates under one advisory lock.
--    - refund_due_reason: a payment that must be returned in full automatically (a member who already has the plan,
--      a wrong amount, a payment over the limit, a closed account). Such an order never takes a place.
--    - One open order per member, and at most one honoured paid order per member (partial unique indexes).
-- 2. public.tax_invoices.lifetime_order_id: the GST tax invoice module (0076) covered course orders only. An invoice
--    now belongs to exactly one course order or one lifetime order; the same invoice and credit note series are used.
--    order_id becomes nullable for this, and a check makes sure every invoice still names exactly one order. Every
--    existing invoice has an order_id and no lifetime_order_id, so the check holds for all of them.
-- 3. public.account_subscriptions: the access itself is a Creator Pro row with billing_provider 'lifetime' and no end
--    date (current_period_ends_at null already means no end date everywhere: entitlements, plan visibility and the
--    hourly expiry sweep). A check makes sure a current lifetime row is always a member's Creator Pro without an end
--    date. No existing row has billing_provider 'lifetime'.
--
-- 4. public.founding_member_badge_settings (owner, 28 Dec 2026): the "Founding Member" badge shown next to a member's
--    name. A member holds the badge while they have current lifetime access (3.), so it appears when the plan starts
--    and goes when a refund ends the access; nothing has to be kept in step for that. This table keeps only the
--    member's choice to hide the badge (a row exists once they have chosen).
--
-- plan_prices, plan_trials, subscription_checkouts and plan_coupons are not touched: existing plans, trials, prices and
-- coupons stay exactly as they are.
--
-- Numbered 0118: kept for the lifetime plan since 0119 (see the notes in 0119-0123). It needs only 0032 (account
-- subscriptions), 0047 (profiles, payment ids) and 0076 (tax invoices); nothing after it depends on it, so it can be
-- applied after 0131 on staging.
--
-- Additive and safe to run more than once, with one exception the migration runner must list word for word: the
-- "drop not null" on tax_invoices.order_id. No row is rewritten or deleted. New tables are covered by the
-- sea_n_shore_app default privileges (0066). Reversible: drop the two constraints and the column, set order_id
-- back to not null (no lifetime invoice may exist), and drop the two tables.
-- statement-breakpoint
create table if not exists public.lifetime_plan_orders (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid references public.profiles(id) on delete set null,
  offer_code text not null default 'founding_member',
  plan_code text not null default 'creator_pro',
  amount_minor bigint not null,
  currency text not null default 'INR',
  gst_rate_basis_points integer not null,
  taxable_minor bigint not null,
  gst_minor bigint not null,
  provider text not null default 'cashfree',
  provider_order_id text not null,
  provider_payment_id text,
  provider_session_id text,
  status text not null default 'created',
  seat_held_until timestamptz,
  terms_version text not null,
  terms_accepted_at timestamptz not null,
  billing_state_code text,
  billing_country text,
  billing_company text,
  billing_gstin text,
  paid_at timestamptz,
  paid_amount_minor bigint,
  failure_reason text,
  refund_due_reason text,
  refund_status text,
  refund_attempts integer not null default 0,
  provider_refund_id text,
  refund_reason text,
  refund_requested_at timestamptz,
  refund_requested_by uuid references public.profiles(id) on delete set null,
  refunded_at timestamptz,
  account_subscription_id uuid references public.account_subscriptions(id) on delete set null,
  access_granted_at timestamptz,
  access_revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint lifetime_plan_orders_offer_check check (offer_code in ('founding_member')),
  constraint lifetime_plan_orders_plan_check check (plan_code = 'creator_pro'),
  constraint lifetime_plan_orders_currency_check check (currency = 'INR'),
  constraint lifetime_plan_orders_provider_check check (provider = 'cashfree'),
  constraint lifetime_plan_orders_amount_check check (
    amount_minor > 0 and taxable_minor > 0 and gst_minor >= 0 and amount_minor = taxable_minor + gst_minor
  ),
  constraint lifetime_plan_orders_gst_rate_check check (gst_rate_basis_points = 1800),
  constraint lifetime_plan_orders_provider_order_check check (provider_order_id ~ '^pln_[0-9a-f]{32}$'),
  constraint lifetime_plan_orders_provider_session_check check (
    provider_session_id is null or char_length(provider_session_id) between 1 and 1000
  ),
  constraint lifetime_plan_orders_status_check check (
    status in ('created', 'paid', 'failed', 'cancelled', 'expired', 'refunded')
  ),
  constraint lifetime_plan_orders_hold_check check ((status = 'created') = (seat_held_until is not null)),
  constraint lifetime_plan_orders_paid_check check (
    (status in ('paid', 'refunded')) = (paid_at is not null and paid_amount_minor is not null)
  ),
  constraint lifetime_plan_orders_paid_amount_check check (paid_amount_minor is null or paid_amount_minor > 0),
  constraint lifetime_plan_orders_terms_check check (char_length(terms_version) between 1 and 40),
  constraint lifetime_plan_orders_billing_state_check check (billing_state_code is null or billing_state_code ~ '^[0-9]{2}$'),
  constraint lifetime_plan_orders_billing_country_check check (billing_country is null or billing_country ~ '^[A-Z]{2}$'),
  constraint lifetime_plan_orders_billing_company_check check (
    billing_company is null or (billing_company = btrim(billing_company) and char_length(billing_company) between 2 and 120)
  ),
  constraint lifetime_plan_orders_billing_gstin_check check (
    billing_gstin is null or billing_gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
  ),
  constraint lifetime_plan_orders_failure_check check (failure_reason is null or char_length(failure_reason) <= 500),
  constraint lifetime_plan_orders_refund_due_check check (
    refund_due_reason is null
    or (status in ('paid', 'refunded') and refund_due_reason in ('already_member', 'wrong_amount', 'over_limit', 'account_closed'))
  ),
  constraint lifetime_plan_orders_refund_status_check check (
    refund_status is null or refund_status in ('requested', 'pending', 'processed', 'failed')
  ),
  constraint lifetime_plan_orders_refunded_check check ((status = 'refunded') = (refunded_at is not null)),
  constraint lifetime_plan_orders_refund_attempts_check check (refund_attempts between 0 and 20),
  constraint lifetime_plan_orders_refund_reason_check check (refund_reason is null or char_length(refund_reason) <= 200),
  constraint lifetime_plan_orders_access_check check (
    (access_granted_at is null and account_subscription_id is null and access_revoked_at is null)
    or (access_granted_at is not null and status in ('paid', 'refunded') and refund_due_reason is null)
  )
);
-- statement-breakpoint
create unique index if not exists lifetime_plan_orders_provider_order_key
  on public.lifetime_plan_orders (provider_order_id);
-- statement-breakpoint
create unique index if not exists lifetime_plan_orders_provider_payment_key
  on public.lifetime_plan_orders (provider, provider_payment_id)
  where provider_payment_id is not null;
-- statement-breakpoint
create unique index if not exists lifetime_plan_orders_open_order_key
  on public.lifetime_plan_orders (offer_code, profile_id)
  where status = 'created';
-- statement-breakpoint
create unique index if not exists lifetime_plan_orders_honoured_paid_key
  on public.lifetime_plan_orders (offer_code, profile_id)
  where status = 'paid' and refund_due_reason is null;
-- statement-breakpoint
create index if not exists lifetime_plan_orders_seats_idx
  on public.lifetime_plan_orders (offer_code, status, seat_held_until);
-- statement-breakpoint
create index if not exists lifetime_plan_orders_profile_idx
  on public.lifetime_plan_orders (profile_id, created_at desc);
-- statement-breakpoint
alter table public.tax_invoices
  add column if not exists lifetime_order_id uuid unique references public.lifetime_plan_orders(id) on delete restrict;
-- statement-breakpoint
alter table public.tax_invoices alter column order_id drop not null;
-- statement-breakpoint
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tax_invoices_one_order_check'
      and conrelid = 'public.tax_invoices'::regclass
  ) then
    alter table public.tax_invoices
      add constraint tax_invoices_one_order_check check ((order_id is null) <> (lifetime_order_id is null));
  end if;
end $$;
-- statement-breakpoint
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'account_subscriptions_lifetime_check'
      and conrelid = 'public.account_subscriptions'::regclass
  ) then
    alter table public.account_subscriptions
      add constraint account_subscriptions_lifetime_check check (
        billing_provider is distinct from 'lifetime'
        or (
          profile_id is not null
          and plan_code = 'creator_pro'
          and provider_subscription_id ~ '^pln_[0-9a-f]{32}$'
          and (current_period_ends_at is null or status in ('cancelled', 'expired'))
        )
      );
  end if;
end $$;
-- statement-breakpoint
create table if not exists public.founding_member_badge_settings (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  hidden boolean not null default false,
  updated_at timestamptz not null default now()
);
