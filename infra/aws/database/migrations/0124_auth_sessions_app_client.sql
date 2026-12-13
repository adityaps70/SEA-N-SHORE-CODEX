-- Mobile app (owner and Architecture, 13 Dec 2026): a sign-in from the app's own Cognito client lasts until 180 days
-- pass without the app being opened (seafarers can be offline for weeks); the website stays at 30. The session check
-- reads which client a sign-in came from in its access token, so the 180 days apply without this column. The column
-- lets Settings > Account keep listing an app sign-in, so it can be signed out, for as long as it can still be used:
-- auth_sessions.app_client is true for a row created from the app's client, false for every other row.
--
-- Number 0124 is PROVISIONAL until the owner confirms it. Needs 0088 (public.auth_sessions).
-- The 0111 trigger on auth_sessions notifies only on revoked_at, reuse_detected_at and profile_id, so this column
-- sends no cache clears.
--
-- Until it is applied the code keeps working: app sign-ins are written without the flag, still last 180 days, and are
-- listed in Settings > Account for 30 days after their last use (as before).
--
-- Additive only: one column with a constant default (a catalog change; no row is rewritten). Safe to run more than
-- once. Reversible: drop the column (the code falls back as above when it is missing).
-- statement-breakpoint
alter table public.auth_sessions
  add column if not exists app_client boolean not null default false;
