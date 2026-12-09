-- Guides (SEO round 1, item 8): articles written by Sea N Shore administrators at /guides and /guides/<slug>.
--
-- public.guides: one row per guide. The body is HTML from the admin editor, sanitized with an allow-list on save and
-- again on render (features/guides/guide-html.ts). The cover is a storage path under site/guides/ in the media bucket.
-- Related jobs and courses are ids; the page shows only the ones that are still live. Only published guides are public
-- and listed in the sitemap.
--
-- Numbered 0120: 0117 (USD prices) and 0118 (lifetime plan) are reserved for other sessions; 0119 is the latest applied.
-- It needs only 0001 (public.profiles).
--
-- Additive and safe to run more than once. No existing row is touched. Reversible: drop table public.guides.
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
