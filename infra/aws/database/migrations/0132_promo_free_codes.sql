-- Course promo codes that take the whole price off enrol the member free (owner, 28 Dec 2026). A free code's use is
-- one 'redeemed' row in public.learning_promo_redemptions with no order (a free enrolment creates no order, invoice,
-- earning or GST entry, and is not a sale), marked is_free, and naming the enrolment it gave while that exists.
--
-- 1. Two new columns, added together:
--    - is_free: true only for a free code's use. The rule learning_promo_redemptions_subject_check says a use has an
--      order unless it is free, and a free use has none. Every existing row has its order and is not free, so it
--      passes.
--    - enrollment_id: the free enrolment, for reference only. Deleting the enrolment (account deletion, test-account
--      cleanup) clears it; the use itself stays valid (it is still is_free) and stays counted on the code.
-- 2. order_id may be empty (owner-approved relaxation): only for a free use, which the rule in 1 requires. Every other
--    rule on the table stays as it is; public.course_payment_orders is not changed.
-- 3. An index on enrollment_id (a deleted enrolment clears it).
--
-- Code deployed before this file keeps working after it (it always sets order_id; is_free defaults to false), and the
-- new code works before it: until is_free exists and order_id may be empty, a 100% code keeps the ₹1 / $1 floor and
-- goes through the gateway as today.
alter table public.learning_promo_redemptions
  add column if not exists enrollment_id uuid null references public.learning_enrollments(id) on delete set null,
  add column if not exists is_free boolean not null default false
    constraint learning_promo_redemptions_subject_check
    check ((is_free and order_id is null) or (not is_free and order_id is not null));
-- statement-breakpoint
-- Needs the owner's approval: relaxes one rule (see 2 above).
alter table public.learning_promo_redemptions alter column order_id drop not null;
-- statement-breakpoint
create index if not exists learning_promo_redemptions_enrollment_idx
  on public.learning_promo_redemptions (enrollment_id)
  where enrollment_id is not null;
