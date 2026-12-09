-- SEO round 1 (items 8, 9 and 10): one migration for the three new features, as the owner asked.
--
-- 1. public.guides: articles written by Sea N Shore administrators at /guides and /guides/<slug> (item 8). The body is
--    HTML from the admin editor, sanitized with an allow-list on save and again on render. Only published guides are
--    public and in the sitemap.
-- 2. public.site_visit_keys and public.site_visits: anonymous page-visit counting (item 9). No IP address, cookie or
--    account id is stored; visitor codes use a random key per day that the worker deletes after two days.
-- 3. public.seo_search_daily, public.seo_url_inspections, public.seo_pagespeed and public.seo_sync_runs: what the
--    worker copies daily from Google Search Console and weekly from PageSpeed Insights for Admin › SEO (item 10).
--
-- Numbered 0120: 0117 (USD prices) and 0118 (lifetime plan) are reserved for other sessions; 0119 is the latest
-- applied. Needs only 0001 (public.profiles). The app role gets access through the default privileges of 0066.
--
-- Additive and safe to run more than once. No existing table or row is touched. Until it is applied the app treats the
-- missing tables as "nothing yet" (guides pages empty, visits not counted, Admin › SEO on sample data).
-- Reversible: drop the seven tables.
-- statement-breakpoint
create table if not exists public.guides (
  id uuid primary key default gen_random_uuid(),
  slug text not null,
  title text not null,
  summary text not null,
  body_html text not null default '',
  cover_path text,
  cover_alt text,
  related_job_ids uuid[] not null default '{}',
  related_course_ids uuid[] not null default '{}',
  status text not null default 'draft',
  published_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint guides_slug_check check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length(slug) <= 100),
  constraint guides_title_check check (char_length(title) between 1 and 120),
  constraint guides_summary_check check (char_length(summary) between 1 and 300),
  constraint guides_body_check check (char_length(body_html) <= 200000),
  constraint guides_cover_check check (cover_path is null or cover_path ~ '^site/guides/[0-9a-f-]{36}\.(jpg|png|webp)$'),
  constraint guides_cover_alt_check check (cover_alt is null or char_length(cover_alt) <= 200),
  constraint guides_status_check check (status in ('draft', 'published')),
  constraint guides_published_check check (status = 'draft' or published_at is not null),
  constraint guides_related_check check (cardinality(related_job_ids) <= 10 and cardinality(related_course_ids) <= 10)
);
-- statement-breakpoint
create unique index if not exists guides_slug_uq on public.guides (slug);
-- statement-breakpoint
create index if not exists guides_published_idx on public.guides (published_at desc) where status = 'published';
-- statement-breakpoint
-- Item 9: anonymous page visits. One row per day (India time), page and anonymous visitor code. No IP address,
-- cookie or account id is stored. site_visit_keys holds one random key per day, used to make the visitor codes; the
-- worker deletes keys after two days, so a code can never be recomputed from an address.
create table if not exists public.site_visit_keys (
  day date primary key,
  key text not null,
  created_at timestamptz not null default now(),
  constraint site_visit_keys_key_check check (char_length(key) between 32 and 128)
);
-- statement-breakpoint
create table if not exists public.site_visits (
  day date not null,
  path text not null,
  visitor text not null,
  source text not null default 'direct',
  country text,
  device text not null,
  member boolean not null default false,
  views integer not null default 1,
  primary key (day, path, visitor),
  constraint site_visits_path_check check (char_length(path) between 1 and 200),
  constraint site_visits_visitor_check check (visitor ~ '^[0-9a-f]{20}$'),
  constraint site_visits_source_check check (char_length(source) between 1 and 100),
  constraint site_visits_country_check check (country is null or country ~ '^[A-Z]{2}$'),
  constraint site_visits_device_check check (device in ('mobile', 'tablet', 'desktop')),
  constraint site_visits_views_check check (views between 1 and 10000)
);
-- statement-breakpoint
-- Item 10: Google data for Admin › SEO.
create table if not exists public.seo_search_daily (
  day date not null,
  dimension text not null,
  key text not null default '',
  clicks integer not null default 0,
  impressions integer not null default 0,
  position numeric(7,2),
  fetched_at timestamptz not null default now(),
  primary key (day, dimension, key),
  constraint seo_search_daily_dimension_check check (dimension in ('total', 'page', 'query', 'appearance', 'country', 'device')),
  constraint seo_search_daily_key_check check (char_length(key) <= 500),
  constraint seo_search_daily_counts_check check (clicks >= 0 and impressions >= 0)
);
-- statement-breakpoint
create table if not exists public.seo_url_inspections (
  url text primary key,
  verdict text,
  coverage_state text,
  indexing_state text,
  google_canonical text,
  last_crawl_at timestamptz,
  job_posting_verdict text,
  job_posting_issues integer not null default 0,
  error text,
  inspected_at timestamptz not null default now(),
  constraint seo_url_inspections_url_check check (char_length(url) <= 1000)
);
-- statement-breakpoint
create index if not exists seo_url_inspections_inspected_idx on public.seo_url_inspections (inspected_at);
-- statement-breakpoint
create table if not exists public.seo_pagespeed (
  url text not null,
  strategy text not null,
  checked_on date not null,
  performance integer,
  lcp_ms integer,
  cls numeric(6,3),
  inp_ms integer,
  tbt_ms integer,
  primary key (url, strategy, checked_on),
  constraint seo_pagespeed_strategy_check check (strategy in ('mobile', 'desktop')),
  constraint seo_pagespeed_performance_check check (performance is null or performance between 0 and 100)
);
-- statement-breakpoint
create table if not exists public.seo_sync_runs (
  kind text primary key,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_error text,
  constraint seo_sync_runs_kind_check check (kind in ('search', 'inspection', 'pagespeed'))
);
