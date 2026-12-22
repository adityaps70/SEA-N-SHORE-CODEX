-- Push notifications for the apps (owner, 17 Dec 2026: Expo push service, sender name only, all four kinds on):
--   1. public.mobile_push_devices: one row per phone that allowed notifications, holding its Expo push token, the
--      member, and the sign-in it was registered under. Signing out (the session row revoked or removed) stops pushes
--      to that phone at once; the app also removes its token when it signs out. A token moves to whoever registers it
--      last (a shared phone). At most 10 phones per member (the app server trims the oldest).
--   2. member_preferences.push_*: the four push switches, beside the email switches of 0088 (on by default, like them).
--   3. public.member_push_notifications: the send queue (the same pattern as member_notification_emails, 0088).
--      dedupe_key is unique, so a notification or a message burst is pushed at most once. Expo's ticket ids are kept on
--      the row (tickets) until the receipts are read (receipts_checked_at), then tokens of uninstalled apps are removed.
--
-- Numbered 0124 (owner, 13 Dec 2026: reserved for the mobile session). Needs 0001 (public.profiles), 0088
-- (public.auth_sessions, public.member_preferences, public.notifications). The app role gets access to the new tables
-- through the default privileges of 0066.
--
-- Until it is applied the code keeps working: pushes are off unless MOBILE_PUSH_ENABLED=1 (set only after this runs),
-- the push routes answer "not available" and the app hides its push settings.
--
-- Additive and safe to run more than once: tables, columns and indexes are created if they do not exist; the new
-- columns have constant defaults (a catalog change; no row is rewritten); the tables are new and empty.
-- Reversible: drop the two tables and the four columns.
-- statement-breakpoint
create table if not exists public.mobile_push_devices (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  auth_session_id uuid null references public.auth_sessions(id) on delete cascade,
  token text not null unique check (token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$'),
  platform text not null check (platform in ('ios', 'android')),
  app_version text null check (app_version is null or char_length(app_version) between 1 and 40),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
-- statement-breakpoint
create index if not exists mobile_push_devices_profile_idx
  on public.mobile_push_devices (profile_id, last_seen_at desc);
-- statement-breakpoint
create index if not exists mobile_push_devices_session_idx
  on public.mobile_push_devices (auth_session_id)
  where auth_session_id is not null;
-- statement-breakpoint
alter table public.member_preferences
  add column if not exists push_messages boolean not null default true,
  add column if not exists push_connection_requests boolean not null default true,
  add column if not exists push_comments boolean not null default true,
  add column if not exists push_mentions boolean not null default true;
-- statement-breakpoint
create table if not exists public.member_push_notifications (
  id uuid primary key default gen_random_uuid(),
  dedupe_key text not null unique check (char_length(dedupe_key) between 1 and 200),
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('messages', 'connection_requests', 'comments', 'mentions')),
  notification_id uuid null references public.notifications(id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'sent', 'skipped', 'failed')),
  attempts integer not null default 0,
  last_error text null,
  next_attempt_at timestamptz not null default now(),
  tickets jsonb not null default '[]'::jsonb,
  receipts_checked_at timestamptz null,
  created_at timestamptz not null default now(),
  sent_at timestamptz null
);
-- statement-breakpoint
create index if not exists member_push_notifications_due_idx
  on public.member_push_notifications (next_attempt_at, id)
  where status = 'pending';
-- statement-breakpoint
create index if not exists member_push_notifications_recipient_idx
  on public.member_push_notifications (recipient_id, kind, created_at desc);
-- statement-breakpoint
create index if not exists member_push_notifications_receipts_idx
  on public.member_push_notifications (sent_at)
  where status = 'sent' and receipts_checked_at is null;
-- statement-breakpoint
create index if not exists member_push_notifications_created_idx
  on public.member_push_notifications (created_at);
