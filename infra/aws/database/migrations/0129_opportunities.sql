-- Opportunities, phase 1 (Dec 2026): verified organizations list franchise and partnership opportunities, Sea N Shore
-- checks each one, and members with a paid plan ask about them. No payment, no price, no offer of shares.
--
-- 1. opportunities: one row per listing: its organization, its address (slug), whether the business keeps it open,
--    paused or closed or Sea N Shore took it down, the approved version members see, how long it runs and Featured.
--    A listing expires by date in the query (expires_at); no job runs.
-- 2. opportunity_versions: what the listing says. An edit of an approved listing is a new version that goes back to
--    review while members keep seeing the approved one. At most one version of a listing is being worked on. Money is
--    in whole rupees. The registration numbers (cin, gstin) are for reviewers and the organization's owners and
--    administrators only.
-- 3. opportunity_documents: up to three private PDFs of a version (the file itself is in private storage). Members
--    see only the ones with show_to_members. The company's registration certificate is kept here too, at position 0:
--    one per version, for the reviewers only, so it can never be marked show_to_members.
-- 4. opportunity_interests: a member's request about a listing, with the notice they accepted, when, and its wording.
--    One open request per member and listing.
-- 5. opportunity_conversations: conversations opened by accepting a request, like recruiter_conversations (0091):
--    both sides may keep writing in them without being connected. A block and "Nobody" still refuse.
-- 6. opportunity_views: which members opened a listing, once each, for the business's view count.
-- 7. opportunity_reports: members' reports about a listing, shown to administrators in the listings queue.
--
-- Deletes: closing an organization deletes nothing (its listings are hidden through companies.closed_at). Rows follow
-- their organization, listing or member when one of those is really deleted; a person who only decided something is
-- cleared from the row.
--
-- Until this is applied the section stays off whatever the switch says. Needs 0116 (companies.closed_at). It does not
-- use the values added by 0128.
--
-- Additive and safe to run more than once: seven new tables, their indexes, and the column that
-- points a listing at its approved version (added after both tables exist);
-- nothing existing is changed or deleted. New tables are covered by the sea_n_shore_app default privileges (0066).
-- Reversible: drop the seven tables.
-- statement-breakpoint
create table if not exists public.opportunities (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  slug text not null unique,
  created_by uuid null references public.profiles(id) on delete set null,
  state text not null default 'open',
  featured boolean not null default false,
  term_months smallint null,
  published_at timestamptz null,
  expires_at timestamptz null,
  closed_at timestamptz null,
  taken_down_at timestamptz null,
  taken_down_by uuid null references public.profiles(id) on delete set null,
  taken_down_reason text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint opportunities_slug_check check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 100),
  constraint opportunities_state_check check (state in ('open', 'paused', 'closed', 'taken_down')),
  constraint opportunities_term_check check (term_months is null or term_months in (3, 6)),
  constraint opportunities_taken_down_check check (
    (state = 'taken_down') = (taken_down_at is not null)
    and (state <> 'taken_down' or char_length(btrim(coalesce(taken_down_reason, ''))) between 1 and 1000)
  )
);
-- statement-breakpoint
create table if not exists public.opportunity_versions (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  version_number integer not null,
  state text not null default 'draft',
  opportunity_type text not null,
  title text not null default '',
  summary text not null default '',
  sector text not null default '',
  regions text[] not null default '{}'::text[],
  contact_profile_id uuid null references public.profiles(id) on delete set null,
  track_record text not null default '',
  partner_gets text not null default '',
  joining_fee_from bigint null,
  joining_fee_to bigint null,
  setup_cost_from bigint null,
  setup_cost_to bigint null,
  yearly_cost_from bigint null,
  yearly_cost_to bigint null,
  money_note text not null default '',
  earnings_model text not null default '',
  launch_steps text not null default '',
  cin text null,
  gstin text null,
  not_an_offer_confirmed boolean not null default false,
  warnings text[] not null default '{}'::text[],
  created_by uuid null references public.profiles(id) on delete set null,
  submitted_by uuid null references public.profiles(id) on delete set null,
  submitted_at timestamptz null,
  reviewed_by uuid null references public.profiles(id) on delete set null,
  reviewed_at timestamptz null,
  review_reason text null,
  checked_registration boolean not null default false,
  checked_identity boolean not null default false,
  checked_documents boolean not null default false,
  checked_not_public_offer boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint opportunity_versions_number_unique unique (opportunity_id, version_number),
  constraint opportunity_versions_state_check check (state in ('draft', 'submitted', 'changes_requested', 'approved', 'rejected', 'superseded')),
  constraint opportunity_versions_type_check check (opportunity_type in ('franchise', 'partnership', 'dealership', 'other')),
  constraint opportunity_versions_length_check check (
    char_length(title) <= 120 and char_length(summary) <= 300 and char_length(sector) <= 60
    and cardinality(regions) <= 20 and char_length(track_record) <= 3000 and char_length(partner_gets) <= 3000
    and char_length(money_note) <= 1000 and char_length(earnings_model) <= 3000 and char_length(launch_steps) <= 3000
  ),
  constraint opportunity_versions_joining_fee_check check (joining_fee_from >= 0 and joining_fee_to >= 0 and joining_fee_from <= joining_fee_to),
  constraint opportunity_versions_setup_cost_check check (setup_cost_from >= 0 and setup_cost_to >= 0 and setup_cost_from <= setup_cost_to),
  constraint opportunity_versions_yearly_cost_check check (yearly_cost_from >= 0 and yearly_cost_to >= 0 and yearly_cost_from <= yearly_cost_to),
  constraint opportunity_versions_cin_check check (cin is null or cin ~ '^[A-Z0-9]{21}$'),
  constraint opportunity_versions_gstin_check check (gstin is null or gstin ~ '^[0-9A-Z]{15}$'),
  constraint opportunity_versions_complete_check check (
    state in ('draft', 'changes_requested')
    or (char_length(btrim(title)) > 0 and char_length(btrim(summary)) > 0 and char_length(btrim(sector)) > 0
        and cardinality(regions) > 0 and num_nonnulls(cin, gstin) > 0 and not_an_offer_confirmed and submitted_at is not null)
  ),
  constraint opportunity_versions_reason_check check (
    state not in ('changes_requested', 'rejected') or char_length(btrim(coalesce(review_reason, ''))) between 1 and 1000
  ),
  constraint opportunity_versions_checklist_check check (
    state <> 'approved' or (checked_registration and checked_identity and checked_documents and checked_not_public_offer)
  )
);
-- statement-breakpoint
alter table public.opportunities
  add column if not exists live_version_id uuid null
    constraint opportunities_live_version_fkey references public.opportunity_versions(id) on delete set null
    constraint opportunities_live_check check (
      live_version_id is null or (published_at is not null and expires_at is not null and term_months is not null)
    );
-- statement-breakpoint
create unique index if not exists opportunity_versions_one_working_idx
  on public.opportunity_versions (opportunity_id)
  where state in ('draft', 'submitted', 'changes_requested');
-- statement-breakpoint
create index if not exists opportunity_versions_queue_idx
  on public.opportunity_versions (submitted_at, id)
  where state = 'submitted';
-- statement-breakpoint
create index if not exists opportunity_versions_contact_idx
  on public.opportunity_versions (contact_profile_id)
  where contact_profile_id is not null;
-- statement-breakpoint
create index if not exists opportunities_company_idx
  on public.opportunities (company_id, created_at desc);
-- statement-breakpoint
create index if not exists opportunities_live_list_idx
  on public.opportunities (featured desc, published_at desc, id desc)
  where state = 'open' and live_version_id is not null;
-- statement-breakpoint
create index if not exists opportunities_live_version_idx
  on public.opportunities (live_version_id)
  where live_version_id is not null;
-- statement-breakpoint
create table if not exists public.opportunity_documents (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null references public.opportunity_versions(id) on delete cascade,
  kind text not null default 'document',
  position smallint not null,
  storage_path text not null,
  file_name text not null,
  size_bytes integer not null,
  show_to_members boolean not null default false,
  uploaded_by uuid null references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint opportunity_documents_position_unique unique (version_id, position),
  constraint opportunity_documents_kind_check check (kind in ('document', 'certificate')),
  constraint opportunity_documents_position_check check (position between 0 and 3 and (position = 0) = (kind = 'certificate')),
  constraint opportunity_documents_certificate_check check (kind <> 'certificate' or not show_to_members),
  constraint opportunity_documents_path_check check (storage_path ~ '^opportunity-documents/[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.pdf$'),
  constraint opportunity_documents_name_check check (char_length(btrim(file_name)) between 1 and 255),
  constraint opportunity_documents_size_check check (size_bytes between 1 and 10485760)
);
-- statement-breakpoint
create index if not exists opportunity_documents_path_idx
  on public.opportunity_documents (storage_path);
-- statement-breakpoint
create table if not exists public.opportunity_interests (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  version_id uuid null references public.opportunity_versions(id) on delete set null,
  member_profile_id uuid not null references public.profiles(id) on delete cascade,
  note text null,
  status text not null default 'waiting',
  notice_version text not null,
  notice_text text not null,
  notice_accepted_at timestamptz not null,
  decided_by uuid null references public.profiles(id) on delete set null,
  decided_at timestamptz null,
  conversation_id uuid null references public.conversations(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint opportunity_interests_status_check check (status in ('waiting', 'accepted', 'declined', 'withdrawn')),
  constraint opportunity_interests_note_check check (note is null or char_length(note) between 1 and 500),
  constraint opportunity_interests_notice_check check (char_length(notice_version) between 1 and 40 and char_length(notice_text) between 1 and 2000),
  constraint opportunity_interests_decided_check check ((status = 'waiting') = (decided_at is null))
);
-- statement-breakpoint
create unique index if not exists opportunity_interests_one_open_idx
  on public.opportunity_interests (opportunity_id, member_profile_id)
  where status in ('waiting', 'accepted');
-- statement-breakpoint
create index if not exists opportunity_interests_member_idx
  on public.opportunity_interests (member_profile_id, created_at desc);
-- statement-breakpoint
create index if not exists opportunity_interests_listing_idx
  on public.opportunity_interests (opportunity_id, status, created_at desc);
-- statement-breakpoint
create table if not exists public.opportunity_conversations (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  business_profile_id uuid not null references public.profiles(id) on delete cascade,
  member_profile_id uuid not null references public.profiles(id) on delete cascade,
  opportunity_id uuid null references public.opportunities(id) on delete set null,
  interest_id uuid null references public.opportunity_interests(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint opportunity_conversations_pair_check check (business_profile_id <> member_profile_id)
);
-- statement-breakpoint
create table if not exists public.opportunity_views (
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  viewer_profile_id uuid not null references public.profiles(id) on delete cascade,
  first_viewed_at timestamptz not null default now(),
  primary key (opportunity_id, viewer_profile_id)
);
-- statement-breakpoint
create index if not exists opportunity_views_viewer_idx
  on public.opportunity_views (viewer_profile_id);
-- statement-breakpoint
create table if not exists public.opportunity_reports (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  reporter_profile_id uuid not null references public.profiles(id) on delete cascade,
  reason text not null,
  details text null,
  status text not null default 'open',
  resolved_by uuid null references public.profiles(id) on delete set null,
  resolved_at timestamptz null,
  created_at timestamptz not null default now(),
  constraint opportunity_reports_reason_check check (reason in ('misleading', 'asks_for_shares', 'scam', 'not_the_business', 'other')),
  constraint opportunity_reports_details_check check (details is null or char_length(details) between 1 and 1000),
  constraint opportunity_reports_status_check check (status in ('open', 'resolved')),
  constraint opportunity_reports_resolved_check check ((status = 'resolved') = (resolved_at is not null))
);
-- statement-breakpoint
create unique index if not exists opportunity_reports_one_open_idx
  on public.opportunity_reports (opportunity_id, reporter_profile_id)
  where status = 'open';
-- statement-breakpoint
create index if not exists opportunity_reports_open_idx
  on public.opportunity_reports (created_at, id)
  where status = 'open';
