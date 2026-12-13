-- Safety for the apps (App Store 1.2 / Google Play UGC, Dec 2026):
--   1. a single message can be reported, and the automated safety filter can flag one for review:
--      content_reports.target_type and moderation_actions.target_type also allow 'message';
--   2. two report reasons that the complaint promise names ("sexual content ... threats ... acted on within 24 hours")
--      so those reports can be found and handled first: 'sexual_content' and 'threats_or_violence';
--   3. public.terms_acceptances records which version of the Terms and Privacy Policy each member accepted, when, and
--      where (onboarding on the website, or the app);
--   4. auth_sessions.app_client (owner, 13 Dec 2026: folded into 0123 so January needs one arm, not two): true for a
--      sign-in from the app's own Cognito client. App sign-ins last 180 days unused (the website 30); the session
--      check reads the client from the access token, and this column keeps an app sign-in on the Settings > Account
--      list for as long as it can be used, so it can be signed out. The 0111 trigger on auth_sessions notifies only on
--      revoked_at, reuse_detected_at and profile_id, so this column sends no cache clears.
--
-- Numbered 0123 (owner, 13 Dec 2026): 0117, 0118 and 0121 are reserved by other sessions, 0122 is used. Needs 0026,
-- 0029, 0030, 0055 and 0075 (content_reports / moderation_actions), 0001 (public.profiles) and 0088
-- (public.auth_sessions). The app role gets access to the new table through the default privileges of 0066.
--
-- Until it is applied the code keeps working: a message report is stored as a report on the sender's profile with the
-- message reference in its details, a new reason is stored as its nearest existing one, review flags on messages are
-- skipped, and terms acceptance is not recorded (the onboarding tick-box is still required). App sign-ins are written
-- without app_client, still last 180 days, and are listed in Settings > Account for 30 days after their last use.
--
-- Additive and safe to run more than once: each constraint is dropped if it exists and added again with a wider list;
-- the column has a constant default (a catalog change; no row is rewritten).
-- Reversible: restore the previous lists (after removing rows that use the new values), drop the table and the column.
-- statement-breakpoint
alter table public.content_reports
  drop constraint if exists content_reports_target_type_check,
  add constraint content_reports_target_type_check check (
    target_type in ('post', 'comment', 'job', 'event', 'profile', 'group', 'course_review', 'message')
  );
-- statement-breakpoint
alter table public.moderation_actions
  drop constraint if exists moderation_actions_target_type_check,
  add constraint moderation_actions_target_type_check check (
    target_type in ('post', 'comment', 'job', 'event', 'profile', 'group', 'course_review', 'message')
  );
-- statement-breakpoint
alter table public.content_reports
  drop constraint if exists content_reports_reason_check,
  add constraint content_reports_reason_check check (
    reason in (
      'spam',
      'scam',
      'misinformation',
      'harassment',
      'hate_or_abuse',
      'unsafe_or_illegal',
      'recruitment_fee',
      'fake_company',
      'misleading_salary',
      'false_vacancy',
      'suspicious_communication',
      'inappropriate_content',
      'impersonation',
      'spam_or_scam',
      'fake_profile',
      'sexual_content',
      'threats_or_violence',
      'other'
    )
  );
-- statement-breakpoint
create table if not exists public.terms_acceptances (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  terms_version text not null,
  accepted_at timestamptz not null default now(),
  source text not null,
  primary key (profile_id, terms_version),
  constraint terms_acceptances_version_check check (terms_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  constraint terms_acceptances_source_check check (source in ('web_onboarding', 'app'))
);
-- statement-breakpoint
alter table public.auth_sessions
  add column if not exists app_client boolean not null default false;
