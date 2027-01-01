-- iPhone videos in the feed (owner-approved, Dec 2026): one row per iPhone video (QuickTime .mov) a member uploads
-- while FEED_VIDEO_CONVERSION_ENABLED is on. The outbox worker converts it with AWS MediaConvert (the same pipeline as
-- course videos) into an H.264 MP4 at the same path with `.mp4`, which the post stores from the start.
--
-- What the rows are for:
--   - the separate monthly cap of 300 conversion minutes for feed videos (course videos keep their own 240 minutes in
--     public.learning_media_renditions, untouched here): seconds are counted from `expected_seconds` (what the device
--     read) until MediaConvert reports `output_seconds`;
--   - at most 5 conversions per member per day (`profile_id`, `created_at`);
--   - a video still converting 30 minutes after it was posted counts as failed (`queued_at`, `status`), and the post
--     shows the member what to do; the member gets one in-app notice per failed video (`failure_notified_at`, type
--     added by 0137);
--   - the original upload is kept for 7 days and deleted only after the converted MP4 was checked (`checked_at`,
--     `original_deleted_at`).
-- Statuses: reserved (upload signed, not posted yet), queued (posted), processing (MediaConvert job running), ready
-- (converted and checked), failed, abandoned (upload discarded or never posted).
--
-- Only paths, counts, sizes, times, a job id and an error code are stored: no names, no file names, no text.
--
-- Additive only: one new table and its indexes. No existing table, row, type or constraint is read or changed, and it
-- is safe to run more than once. Code deployed before this file never reads the table, and the code that does read it
-- treats a missing table as "no conversions" (so the feed is unchanged) and refuses iPhone uploads until it exists.
-- Reversible: drop table public.feed_video_conversions;
create table if not exists public.feed_video_conversions (
  source_path text primary key,
  output_path text not null,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  post_id uuid not null,
  status text not null default 'reserved',
  source_bytes bigint not null,
  expected_seconds integer,
  display_width integer,
  display_height integer,
  job_id text,
  output_seconds integer,
  error_code text,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  queued_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  checked_at timestamptz,
  original_deleted_at timestamptz,
  failure_notified_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint feed_video_conversions_source_check check (source_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.mov$'),
  constraint feed_video_conversions_output_check check (output_path = regexp_replace(source_path, '\.mov$', '.mp4')),
  constraint feed_video_conversions_status_check check (status in ('reserved', 'queued', 'processing', 'ready', 'failed', 'abandoned')),
  constraint feed_video_conversions_bytes_check check (source_bytes between 1 and 209715200),
  constraint feed_video_conversions_expected_check check (expected_seconds is null or expected_seconds between 0 and 86400),
  constraint feed_video_conversions_display_check check (
    (display_width is null or display_width between 1 and 16384) and (display_height is null or display_height between 1 and 16384)
  ),
  constraint feed_video_conversions_job_check check (job_id is null or char_length(job_id) <= 128),
  constraint feed_video_conversions_output_seconds_check check (output_seconds is null or output_seconds between 0 and 86400),
  constraint feed_video_conversions_error_check check (error_code is null or char_length(error_code) <= 120),
  constraint feed_video_conversions_attempts_check check (attempts between 0 and 10)
);
-- statement-breakpoint
create unique index if not exists feed_video_conversions_output_key
  on public.feed_video_conversions (output_path);
-- statement-breakpoint
create index if not exists feed_video_conversions_member_idx
  on public.feed_video_conversions (profile_id, created_at);
-- statement-breakpoint
create index if not exists feed_video_conversions_month_idx
  on public.feed_video_conversions (created_at);
-- statement-breakpoint
create index if not exists feed_video_conversions_pending_idx
  on public.feed_video_conversions (status, queued_at)
  where status in ('queued', 'processing');
-- statement-breakpoint
create index if not exists feed_video_conversions_originals_idx
  on public.feed_video_conversions (created_at)
  where status = 'ready' and original_deleted_at is null;
