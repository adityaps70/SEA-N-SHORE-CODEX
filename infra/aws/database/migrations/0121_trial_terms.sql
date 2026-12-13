-- Free trials from 1 January 2027 (owner, plan approved 10 Dec): a one-month trial that starts only once an auto-pay
-- mandate (UPI AutoPay, card or bank account via Cashfree) is approved, with the first payment taken automatically on
-- the free-until date fixed at checkout. Trials started before then keep the terms they were started on.
--
-- public.plan_trials.terms: which terms a trial was started on.
--   'no_payment' - the old trial (3 months Creator Pro, 2 months Organization Pro, no payment details). Every trial
--                  that exists when this runs gets it through the column default, which Postgres stores once for all
--                  existing rows (no UPDATE, no row rewrite). The default stays: an old-terms trial started before
--                  the switch date also gets it.
--   'mandate'    - the auto-pay trial. Always written explicitly by the app, together with checkout_id.
-- public.plan_trials.checkout_id: the subscription_checkouts row whose approved mandate started an auto-pay trial.
--   One trial per checkout (partial unique index); one trial per member and per organization is already enforced by
--   the 0053 unique indexes.
-- public.subscription_checkouts.trial_until: null for every checkout that is not an auto-pay trial checkout (all
--   existing rows); otherwise the free-until date fixed when the trial checkout started, which is also the mandate's
--   first charge date at Cashfree. The checkout knows it is a trial checkout before the mandate is approved; the
--   plan_trials row is written only once it is.
--
-- Numbered 0121: 0117 is the USD prices migration (another session), 0118 is kept for the lifetime plan, 0119, 0120
-- and 0122 are applied, and 0123 is reserved for the mobile app session. Needs 0119 (the billing chain it follows).
--
-- Additive and safe to run more than once. Nothing is dropped and no row is rewritten; existing trials, paying
-- members' prices and charging are unchanged. Reversible: drop the index, the constraint and the three columns.
-- statement-breakpoint
alter table public.plan_trials
  add column if not exists terms text not null default 'no_payment'
    constraint plan_trials_terms_check check (terms in ('no_payment', 'mandate'));
-- statement-breakpoint
alter table public.plan_trials
  add column if not exists checkout_id uuid references public.subscription_checkouts(id);
-- statement-breakpoint
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'plan_trials_terms_checkout_check'
      and conrelid = 'public.plan_trials'::regclass
  ) then
    alter table public.plan_trials
      add constraint plan_trials_terms_checkout_check check (
        (terms = 'no_payment' and checkout_id is null)
        or (terms = 'mandate' and checkout_id is not null)
      );
  end if;
end $$;
-- statement-breakpoint
create unique index if not exists plan_trials_checkout_id_key
  on public.plan_trials (checkout_id)
  where checkout_id is not null;
-- statement-breakpoint
alter table public.subscription_checkouts
  add column if not exists trial_until timestamptz;
