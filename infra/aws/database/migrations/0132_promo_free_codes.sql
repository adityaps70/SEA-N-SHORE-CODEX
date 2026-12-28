-- Course promo codes that take the whole price off enrol the member free (owner, 28 Dec 2026). A free code's use is
-- one 'redeemed' row in public.learning_promo_redemptions with no order (a free enrolment creates no order, invoice,
-- earning or GST entry, and is not a sale) and the enrolment it gave instead.
--
-- 1. A new empty column enrollment_id (the free enrolment), with a rule that every use names its order or its
--    enrolment. Every existing row has its order, so it passes.
-- 2. order_id may be empty (owner-approved relaxation): only for a free code's use, which the rule in 1 ties to its
--    enrolment. Every other rule on the table stays as it is; public.course_payment_orders is not changed.
-- 3. An index on the new column (a removed enrolment clears it).
--
-- Code deployed before this file keeps working after it (it always sets order_id), and the new code works before it:
-- until enrollment_id exists, a 100% code keeps the ₹1 / $1 floor and goes through the gateway as today.
alter table public.learning_promo_redemptions
  add column if not exists enrollment_id uuid null references public.learning_enrollments(id) on delete set null
    constraint learning_promo_redemptions_subject_check check (order_id is not null or enrollment_id is not null);
-- statement-breakpoint
-- Needs the owner's approval: relaxes one rule (see 2 above).
alter table public.learning_promo_redemptions alter column order_id drop not null;
-- statement-breakpoint
create index if not exists learning_promo_redemptions_enrollment_idx
  on public.learning_promo_redemptions (enrollment_id)
  where enrollment_id is not null;
