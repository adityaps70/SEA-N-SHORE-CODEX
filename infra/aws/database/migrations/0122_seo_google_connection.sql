-- SEO round 1 (10, fallback): Admin › SEO › "Connect Google account". When Search Console will not accept the service
-- account, a Search Console owner signs in once with Google (read-only Search Console scope, offline access) and the
-- worker uses that sign-in instead.
--
-- public.seo_google_connections holds at most one row (id = 1): the Google refresh token, SEALED with AES-256-GCM
-- under a key derived from the GOOGLE_SEO_TOKEN_KEY secret (SSM; web and worker tasks). The token is never stored,
-- logged or shown unsealed. No Google account name or email is stored: only which administrator connected it, when,
-- the permission Google reports for the property, and a short error code from the last use. "Disconnect" revokes the
-- token at Google and deletes the row.
--
-- Numbered 0122: 0117 (USD) and 0118 are reserved, 0119 and 0120 are used, and 0121 belongs to another session. Needs
-- 0001 (public.profiles). The app role gets access through the default privileges of 0066.
--
-- Additive and safe to run more than once. Until it is applied the Connect button explains that the table is missing
-- and the worker uses the service account only. Reversible: drop the table.
-- statement-breakpoint
create table if not exists public.seo_google_connections (
  id smallint primary key default 1,
  sealed_refresh_token text not null,
  property text not null,
  permission_level text,
  connected_by uuid references public.profiles(id) on delete set null,
  connected_at timestamptz not null default now(),
  last_used_at timestamptz,
  last_error text,
  constraint seo_google_connections_single_row check (id = 1),
  constraint seo_google_connections_token_check check (char_length(sealed_refresh_token) between 20 and 4000),
  constraint seo_google_connections_property_check check (char_length(property) between 1 and 300),
  constraint seo_google_connections_error_check check (last_error is null or char_length(last_error) <= 200)
);
