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
--
-- Additive and safe to run more than once. No existing row is rewritten (the new column's default is 'auto'); paying
-- members' prices and their charging stay exactly as they are. Reversible: drop the index, the two checks and the
-- four columns.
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
