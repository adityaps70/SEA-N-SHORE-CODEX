-- The "auto-pay is set up" email (owner, 7 Dec): sent once per approved mandate by the hourly billing job, with the same
-- lines as "What you'll see when you set up auto-pay" on the billing page.
--
-- public.subscription_checkouts.setup_email_sent_at: when that email went out, so it is sent once however often the
-- job runs. The column is added with default now(), which Postgres evaluates ONCE and stores for every existing row:
-- every mandate that exists when this runs counts as already told, so nobody is emailed late about an old setup. The
-- default is then removed, so every new mandate starts empty and gets its email after approval.
--
-- Numbered 0119: 0117 is the USD prices migration (another session) and 0118 is kept for the lifetime plan. It needs
-- only 0115 (the billing columns it sits next to).
--
-- Additive and safe to run more than once (a second run adds nothing and dropping a missing default is a no-op). No
-- row is rewritten by an UPDATE; paying members' prices and charging are unchanged. Reversible: drop the column.
-- statement-breakpoint
alter table public.subscription_checkouts add column if not exists setup_email_sent_at timestamptz default now();
-- statement-breakpoint
alter table public.subscription_checkouts alter column setup_email_sent_at drop default;
