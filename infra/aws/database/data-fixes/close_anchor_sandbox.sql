-- Organization closure (owner, 3 Dec): close the test organization "Anchor Sandbox" that the owner created on 3 Dec
-- (India time) for the live Cashfree test. Its Cashfree subscriptions were already cancelled.
--
-- Exactly one open organization must match (that name, created on 2026-12-03 in Asia/Kolkata, not closed yet). Its
-- creator must be a platform administrator, and none of its Organization Pro checkouts may still be live at Cashfree
-- (the same rule as liveCashfreeCheckoutSql in src/features/billing/live-checkout-sql.ts: active, on hold or paused;
-- created or waiting for approval in the last 7 days; or replaced but not yet confirmed cancelled in the last 60
-- days). Cancelled, ended, failed and expired checkouts are fine. Any failed check raises an error with a fixed code
-- and no row contents, so the whole transaction rolls back and nothing changes.
--
-- Otherwise it closes the organization as the admin action does (closed_at, closed_by = its creator, the reason),
-- writes one audit_events row in the same shape as the admin action (organization.closed, actor = the creator,
-- target = the company, metadata with the reason and source = 'data_fix'), and hides its search document. Nothing
-- is deleted: memberships, jobs, courses, billing, payments, tax documents and audit history all stay.
--
-- Safe to run more than once: once closed, a second run finds no open match and the one closed match, and changes
-- nothing. The runner (scripts/aws/organization-closure-migration.sh) runs it in one transaction under an advisory
-- lock, prints counts only, and refuses to commit unless exactly one organization and one audit row changed.
-- statement-breakpoint
do $$
declare
  open_matches integer;
  closed_matches integer;
  target_id uuid;
  creator_id uuid;
  closure_reason constant text := 'Test organization for the live Cashfree test (owner request, 3 Dec)';
begin
  select count(*) into open_matches
  from public.companies c
  where c.name = 'Anchor Sandbox'
    and (c.created_at at time zone 'Asia/Kolkata')::date = date '2026-12-03'
    and c.closed_at is null;

  if open_matches = 0 then
    select count(*) into closed_matches
    from public.companies c
    where c.name = 'Anchor Sandbox'
      and (c.created_at at time zone 'Asia/Kolkata')::date = date '2026-12-03'
      and c.closed_at is not null;
    -- Already closed by an earlier run: nothing to do.
    if closed_matches = 1 then
      return;
    end if;
    raise exception 'org_closure_no_match';
  end if;
  if open_matches <> 1 then
    raise exception 'org_closure_more_than_one_match';
  end if;

  select c.id, c.created_by into target_id, creator_id
  from public.companies c
  where c.name = 'Anchor Sandbox'
    and (c.created_at at time zone 'Asia/Kolkata')::date = date '2026-12-03'
    and c.closed_at is null
  for update;

  if not exists (
    select 1 from public.user_roles platform_role
    where platform_role.user_id = creator_id and platform_role.role::text = 'administrator'
  ) then
    raise exception 'org_closure_creator_not_platform_admin';
  end if;

  if exists (
    select 1 from public.subscription_checkouts checkout
    where checkout.company_id = target_id
      and (
        checkout.status in ('active', 'on_hold', 'paused')
        or (checkout.status in ('created', 'pending_approval') and checkout.created_at > now() - interval '7 days')
        or (
          checkout.status = 'replaced'
          and coalesce(checkout.provider_status, '') not in ('CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED')
          and checkout.updated_at > now() - interval '60 days'
        )
      )
  ) then
    raise exception 'org_closure_live_cashfree_checkout';
  end if;

  update public.companies
  set closed_at = now(), closed_by = creator_id, closed_reason = closure_reason
  where id = target_id and closed_at is null;

  insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
  values (creator_id, 'organization.closed', 'company', target_id::text,
          jsonb_build_object('reason', closure_reason, 'source', 'data_fix'));

  update public.search_documents
  set visibility = 'hidden', updated_at = now()
  where kind = 'org' and entity_id = target_id;
end $$;
