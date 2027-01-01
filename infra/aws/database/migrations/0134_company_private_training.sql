-- Company private training, Part 1 (owner, 29 Dec 2026): an organization publishes courses for its own staff only.
--
-- 1. public.company_private_training: one row per organization a site admin has switched private training on for,
--    with the end date and the limits the admin sets. The staff limit, the video hours limit and the end date have no
--    defaults: switching it on requires all three (owner, 29 Dec: never filled in silently).
--    - staff limit (active and invited staff);
--    - video hours limit (converted video in its staff-only courses);
--    - active course limit (published courses, default 40; archived ones don't count);
--    - daily invitation limit (300 normally; an admin may raise it to 500).
--    It is sold separately: private training follows this switch, not Organization Pro. When the switch is off or the
--    end date has passed, the organization's staff-only courses close and reminders stop; certificates stay.
-- 2. public.learning_courses.staff_only, default false, so every existing course stays exactly as it is. A staff-only
--    course must belong to an organization and be free (staff never pay for their employer's training).
-- 2b. public.learning_courses.audience: the answer to "Who is this course for?" (owner, 29 Dec). Organizations with
--    private training on choose it when they create a course, with no default, and can't send a course for review
--    without it. 'staff' always goes with staff_only, 'everyone' with a normal course; null means not asked yet.
-- 2c. public.learning_courses.public_review_requested_at/by: a published staff-only course that its organization wants
--    to make public waits for Sea N Shore's review and stays staff only until it is approved.
-- 3. Site search never indexes a staff-only course as visible: search_refresh_courses marks it hidden, and the
--    search_learning_courses trigger now also fires when staff_only changes. No backfill is needed: no course is
--    staff-only before this file runs.
--
-- Additive only: nothing is dropped or replaced (each new check rides on its new column), and it is safe to run more
-- than once. The audience check is named learning_courses_audience_answer_check because 0016 already has a
-- learning_courses_audience_check (at most 30 target-audience tags), which this file leaves untouched.
-- Code deployed before this file ignores the new table and columns, so this file runs before the code that reads them
-- (migrate arm first, then the deploy arm).
create table if not exists public.company_private_training (
  company_id uuid primary key references public.companies(id) on delete cascade,
  enabled boolean not null default false,
  ends_at timestamptz,
  staff_limit integer,
  video_hours_limit integer,
  active_course_limit integer not null default 40,
  daily_invite_limit integer not null default 300,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_private_training_staff_limit_check check (staff_limit between 1 and 10000),
  constraint company_private_training_video_hours_check check (video_hours_limit between 1 and 1000),
  constraint company_private_training_course_limit_check check (active_course_limit between 1 and 1000),
  constraint company_private_training_invite_limit_check check (daily_invite_limit between 1 and 500),
  constraint company_private_training_on_needs_limits_check
    check (not enabled or (staff_limit is not null and video_hours_limit is not null and ends_at is not null))
);
-- statement-breakpoint
alter table public.learning_courses
  add column if not exists staff_only boolean not null default false
    constraint learning_courses_staff_only_check
    check (not staff_only or (company_id is not null and price_minor = 0));
-- statement-breakpoint
-- Each check rides on its new column (as staff_only's does), so a rerun skips it with the column and the file stays
-- additive only: no constraint is dropped or replaced.
alter table public.learning_courses
  add column if not exists audience text
    constraint learning_courses_audience_answer_check
    check (audience is null or (audience in ('staff', 'everyone') and (audience = 'staff') = staff_only));
-- statement-breakpoint
alter table public.learning_courses
  add column if not exists public_review_requested_at timestamptz
    constraint learning_courses_public_review_check
    check (public_review_requested_at is null or staff_only);
-- statement-breakpoint
alter table public.learning_courses
  add column if not exists public_review_requested_by uuid references public.profiles(id) on delete set null;
-- statement-breakpoint
create index if not exists learning_courses_staff_only_company_idx
  on public.learning_courses (company_id)
  where staff_only;
-- statement-breakpoint
create or replace function public.search_refresh_courses(ids uuid[]) returns void
language sql
as $$
  insert into public.search_documents as d (kind, entity_id, display_name, normalized_name, subtitle, tsv, visibility, org_id, avatar_path, slug, source_created_at, updated_at)
  select 'course', ref.id, coalesce(lc.title, ''), coalesce(public.taxonomy_normalize(lc.title), ''),
         left(coalesce(nullif(btrim(lc.subtitle), ''), lc.category), 160),
         setweight(to_tsvector('simple', coalesce(lc.title, '')), 'A')
           || setweight(to_tsvector('simple', concat_ws(' ', lc.category, lc.level)), 'B')
           || setweight(to_tsvector('english', concat_ws(' ', lc.subtitle, lc.description)), 'C'),
         case when lc.id is not null and lc.status = 'published' and lc.removed_at is null and lc.is_discoverable and not lc.staff_only then 'published' else 'hidden' end,
         lc.company_id, lc.thumbnail_path, lc.slug, coalesce(lc.published_at, lc.created_at), now()
  from unnest(ids) as ref(id)
  left join public.learning_courses lc on lc.id = ref.id
  on conflict (kind, entity_id) do update set
    display_name = excluded.display_name, normalized_name = excluded.normalized_name, subtitle = excluded.subtitle, tsv = excluded.tsv,
    visibility = excluded.visibility, org_id = excluded.org_id, avatar_path = excluded.avatar_path, slug = excluded.slug,
    source_created_at = coalesce(excluded.source_created_at, d.source_created_at), updated_at = now()
$$;
-- statement-breakpoint
create or replace trigger search_learning_courses
  after insert or delete or update of title, slug, subtitle, description, category, level, status, removed_at, is_discoverable, thumbnail_path, company_id, staff_only
  on public.learning_courses
  for each row execute function public.search_on_course();
