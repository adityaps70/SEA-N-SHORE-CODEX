-- Opportunities: a business gives one registration of its choice: the CIN, the LLPIN, the GST number, or another
-- government registration (its type and number, for example Udyam or a partnership firm registration).
--
-- 1. Three new empty columns on public.opportunity_versions. Existing rows keep their CIN or GST number. Like those,
--    the new values are for reviewers and the organization's owners and administrators only.
-- 2. The rule "a listing sent for review has a CIN or a GST number" becomes "... has at least one registration". Every
--    row the old rule allowed still passes. The rule is replaced in one statement, so it is never missing.
--
-- An Aadhaar number (12 digits, or its 16-digit virtual ID) or a PAN is refused here too, not only by the form.
-- Code deployed before this file keeps working after it, and the new code works before it (CIN and GST number only).
alter table public.opportunity_versions
  add column if not exists llpin text null
    constraint opportunity_versions_llpin_check check (llpin ~ '^[A-Z]{3}-[0-9]{4}$');
-- statement-breakpoint
alter table public.opportunity_versions
  add column if not exists registration_type text null
    constraint opportunity_versions_registration_type_check check (char_length(btrim(registration_type)) between 1 and 60);
-- statement-breakpoint
alter table public.opportunity_versions
  add column if not exists registration_number text null
    constraint opportunity_versions_registration_number_check check (
      registration_number ~ '^[A-Z0-9][A-Z0-9 ./()-]{1,39}$'
      and regexp_replace(registration_number, '[ .-]', '', 'g') !~ '(^|[^0-9])[2-9][0-9]{11}([0-9]{4})?([^0-9]|$)'
      and regexp_replace(registration_number, '[ .-]', '', 'g') !~ '[A-Z]{3}[ABCFGHJLPT][A-Z][0-9]{4}[A-Z]([^A-Z0-9]|$)'
    );
-- statement-breakpoint
-- Needs the owner's approval: replaces one rule with a wider one (see 2 above).
alter table public.opportunity_versions
  drop constraint if exists opportunity_versions_complete_check,
  add constraint opportunity_versions_complete_check check (
    state in ('draft', 'changes_requested')
    or (char_length(btrim(title)) > 0 and char_length(btrim(summary)) > 0 and char_length(btrim(sector)) > 0
        and cardinality(regions) > 0
        and (num_nonnulls(cin, gstin, llpin) > 0 or num_nonnulls(registration_type, registration_number) = 2)
        and not_an_offer_confirmed and submitted_at is not null)
  );
