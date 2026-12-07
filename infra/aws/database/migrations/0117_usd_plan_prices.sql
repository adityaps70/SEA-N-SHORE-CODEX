-- USD plan prices for members outside India (owner, 6 Dec). Safe to run more than once.
--
-- 1. public.plan_prices may hold USD prices next to the INR ones. An admin sets each USD price in Admin > Billing; no
--    price is seeded here. One active price per plan, interval AND currency (the old unique index allowed one active
--    price per plan and interval, so it is replaced by plan_prices_active_currency_uq, created first). An admin-only
--    test price stays INR.
-- 2. public.subscription_checkouts and public.subscription_payments may be USD. A checkout's currency is copied from
--    its price when the subscription is created and never changes; every existing row is INR and stays INR.
--
-- No row is written or rewritten. Each currency check keeps everything it allowed before (INR) and adds USD; these
-- three checks and the index swap are the statements the owner approved word for word (runner ALLOWED list).
-- Members see nothing new until Admin > Billing > "USD prices for members outside India" and the Cashfree
-- international flag are both on.
-- Reversible while no USD row exists: put the INR-only checks back and recreate plan_prices_active_uq.

create unique index if not exists plan_prices_active_currency_uq
  on public.plan_prices (plan_code, billing_interval, currency)
  where active;
-- statement-breakpoint
drop index if exists public.plan_prices_active_uq;
-- statement-breakpoint
alter table public.plan_prices drop constraint if exists plan_prices_currency_check, add constraint plan_prices_currency_check check (currency = 'INR' or (currency = 'USD' and not admin_only));
-- statement-breakpoint
alter table public.subscription_checkouts drop constraint if exists subscription_checkouts_currency_check, add constraint subscription_checkouts_currency_check check (currency in ('INR', 'USD'));
-- statement-breakpoint
alter table public.subscription_payments drop constraint if exists subscription_payments_currency_check, add constraint subscription_payments_currency_check check (currency in ('INR', 'USD'));
