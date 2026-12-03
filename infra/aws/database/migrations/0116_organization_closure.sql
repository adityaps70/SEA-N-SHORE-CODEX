-- Organization closure (owner, 3 Dec): a platform administrator can close an organization. A closed organization is
-- hidden from every public listing, search and page (its page is not found), and its workspace is closed: its members
-- see "This organization has been closed" and every workspace action is refused. Nothing is deleted: the company row,
-- its memberships, jobs, courses, billing, payments, tax documents and audit history all stay.
--
-- 1. public.companies.closed_at: when it was closed (null = open).
-- 2. public.companies.closed_by: the administrator who closed it (kept null if that profile is later deleted).
-- 3. public.companies.closed_reason: the short reason the administrator gave (1-500 characters, trimmed).
-- A row is either open (all three null) or closed (closed_at and closed_reason set).
--
-- Additive and safe to run more than once. No existing row is rewritten (every organization stays open).
-- Reversible: drop the two constraints and the three columns.
-- statement-breakpoint
alter table public.companies
  add column if not exists closed_at timestamptz null,
  add column if not exists closed_by uuid null references public.profiles(id) on delete set null,
  add column if not exists closed_reason text null;
-- statement-breakpoint
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'companies_closed_reason_check' and conrelid = 'public.companies'::regclass
  ) then
    alter table public.companies add constraint companies_closed_reason_check check (
      closed_reason is null
      or (closed_reason = btrim(closed_reason) and char_length(closed_reason) between 1 and 500)
    );
  end if;
end $$;
-- statement-breakpoint
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'companies_closure_check' and conrelid = 'public.companies'::regclass
  ) then
    alter table public.companies add constraint companies_closure_check check (
      (closed_at is null and closed_by is null and closed_reason is null)
      or (closed_at is not null and closed_reason is not null)
    );
  end if;
end $$;
