-- Company private training: our own public courses free for the staff of an organization on a private training plan
-- (owner, 30 Dec 2026).
--
-- 1. public.company_private_training.includes_platform_courses, default false: a platform admin switches it on per
--    organization. It ends with the plan (the plan's own switch and end date). Which organization counts as "our own" is
--    a site setting only a platform admin can change (logged); when it is empty, nothing is included.
-- 2. public.company_training_included_seats: a free seat a training manager assigns from the staff list. It is the
--    seat system without the purchase: no order, price, invoice or seller earning. One assigned seat per person and
--    course. enrollment_id is null when the person already had the course (for example they bought it): their own
--    enrollment is never changed, and the company report shows the course only from assigned_at.
-- 3. public.learning_enrollments.company_included_seat_id: the enrollment a free seat created. Access through it is
--    checked every time the course is opened (plan active, person still on the staff list, seat still assigned).
--
-- Additive only: one column with a default, one new table with its checks and indexes, one new nullable column and
-- its index. Nothing is dropped, replaced or rewritten, and it is safe to run more than once. Code deployed before this
-- file ignores the new table and columns.

alter table public.company_private_training
  add column if not exists includes_platform_courses boolean not null default false;
-- statement-breakpoint

create table if not exists public.company_training_included_seats (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  course_id uuid not null references public.learning_courses(id) on delete restrict,
  learner_id uuid references public.profiles(id) on delete set null,
  enrollment_id uuid references public.learning_enrollments(id) on delete set null,
  status text not null default 'assigned',
  assigned_at timestamptz not null default now(),
  assigned_by uuid references public.profiles(id) on delete set null,
  ended_at timestamptz,
  ended_by uuid references public.profiles(id) on delete set null,
  end_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_training_included_seats_status_check check (status in ('assigned', 'ended')),
  constraint company_training_included_seats_end_reason_check
    check (end_reason is null or end_reason in ('unassigned', 'left_staff', 'plan_ended', 'switched_off')),
  constraint company_training_included_seats_state_check check (
    (status = 'assigned' and ended_at is null and end_reason is null)
    or (status = 'ended' and ended_at is not null and end_reason is not null)
  )
);
-- statement-breakpoint

create unique index if not exists company_training_included_seats_assigned_key
  on public.company_training_included_seats (company_id, course_id, learner_id)
  where status = 'assigned' and learner_id is not null;
-- statement-breakpoint

create unique index if not exists company_training_included_seats_enrollment_key
  on public.company_training_included_seats (enrollment_id)
  where status = 'assigned' and enrollment_id is not null;
-- statement-breakpoint

create index if not exists company_training_included_seats_company_idx
  on public.company_training_included_seats (company_id, status, course_id);
-- statement-breakpoint

create index if not exists company_training_included_seats_learner_idx
  on public.company_training_included_seats (learner_id, status)
  where learner_id is not null;
-- statement-breakpoint

alter table public.learning_enrollments
  add column if not exists company_included_seat_id uuid
    references public.company_training_included_seats(id) on delete set null;
-- statement-breakpoint

create index if not exists learning_enrollments_company_included_seat_idx
  on public.learning_enrollments (company_included_seat_id)
  where company_included_seat_id is not null;
