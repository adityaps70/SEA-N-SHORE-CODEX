import type { QueryResultRow } from 'pg'
import { query as databaseQuery, withTransaction as databaseTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { accessRepository } from '@/features/access/repository'
import {
  CAPABILITIES,
  PLAN_CODES,
  VERIFICATION_TYPES,
  effectiveCapabilities,
  type AccessContext,
  type Capability,
  type PlanCode,
  type VerificationType,
} from '@/features/access/policy'
import {
  ADMIN_ORGANIZATION_GRANTABLE_CAPABILITIES,
  ADMIN_PERSONAL_GRANTABLE_CAPABILITIES,
  type AdminEntitlementGrantInput,
  type AdminEntitlementSubjectType,
  type AutoPaySetupKind,
  type AutoPayStatusCheck,
  type OrganizationProGrantOutcome,
} from './membership-policy'

type AdminMembershipQuery = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>
type AdminMembershipTransaction = <T>(work: (query: AdminMembershipQuery) => Promise<T>) => Promise<T>
type LoadAccessContext = (profileId: string) => Promise<AccessContext>

type UserProfileRow = QueryResultRow & {
  profile_id: string
  persona: string | null
  profile_intents: string[] | null
  account_status: string
}

type SubscriptionRow = QueryResultRow & {
  id: string
  plan_code: string
  status: string
  billing_provider: string | null
  current_period_started_at: string | Date | null
  current_period_ends_at: string | Date | null
  cancel_at_period_end: boolean | null
  created_at: string | Date
  updated_at: string | Date
}

type VerificationRow = QueryResultRow & {
  verification_type: string
  status: string
  source: string
  submitted_at: string | Date | null
  reviewed_at: string | Date | null
  review_note: string | null
}

type VerificationAuditRow = QueryResultRow & {
  id: string
  action: string
  target_id: string
  metadata: Record<string, unknown> | string | null
  created_at: string | Date
  actor_id: string | null
  actor_name: string | null
}

type EntitlementRow = QueryResultRow & {
  id: string
  capability: string
  source: string
  reason: string | null
  expires_at: string | Date | null
  revoked_at: string | Date | null
  created_at: string | Date
  granted_by: string | null
  granted_by_name: string | null
}

type CompanyRow = QueryResultRow & {
  company_id: string
  company_name: string
  company_verified: boolean | null
}

type CompanyManagerRow = QueryResultRow & {
  profile_id: string
  full_name: string
  slug: string | null
  role: string
  approved_at: string | Date
}

type IdRow = QueryResultRow & {
  id: string
}

type RevokedGrantRow = QueryResultRow & {
  id: string
  capability: string
  profile_id: string | null
  company_id: string | null
}

function runtimeTransaction<T>(work: (query: AdminMembershipQuery) => Promise<T>) {
  return databaseTransaction(async (client: DatabaseQueryClient) => work(async (text, values) => {
    const result = await client.query(text, values)
    return result.rows
  }))
}

function iso(value: string | Date | null | undefined) {
  if (value === null || value === undefined) return null
  return value instanceof Date ? value.toISOString() : value
}

/**
 * "Give Organization Pro until <date>" (owner, 29 Dec 2026): what counts as a free plan the Sea N Shore team gave.
 * A plan row (alias `subscription`) with no payment behind it: no billing provider, or 'manual', and no provider
 * reference. Every other provider (the payment provider, 'trial', anything unknown) counts as paying.
 */
const TEAM_GIVEN_PLAN_ROW_SQL = `(subscription.status = 'active'
  and (subscription.billing_provider is null or subscription.billing_provider = 'manual')
  and subscription.provider_subscription_id is null)`

/** Grant sources that are the team's own free access. legacy_migration (access kept from before plans) is not a plan. */
const TEAM_GRANT_SOURCES: string[] = ['admin', 'support', 'promotion']

/** The latest end, or null when any of them has no end. */
function latestEnd(ends: Array<string | Date | null>): string | null {
  let latest: number | null = null
  for (const end of ends) {
    if (end === null) return null
    const time = new Date(end).getTime()
    if (latest === null || time > latest) latest = time
  }
  return latest === null ? null : new Date(latest).toISOString()
}

function asPlan(value: string | null | undefined): PlanCode {
  return PLAN_CODES.includes(value as PlanCode) ? value as PlanCode : 'free'
}

function asCapability(value: string): Capability {
  if (CAPABILITIES.includes(value as Capability)) return value as Capability
  throw new Error('admin_entitlement_capability_invalid')
}

function asVerificationType(value: string): VerificationType {
  if (VERIFICATION_TYPES.includes(value as VerificationType)) return value as VerificationType
  throw new Error('admin_verification_type_invalid')
}

function subscription(row: SubscriptionRow | undefined) {
  if (!row) return null
  return {
    id: row.id,
    plan: asPlan(row.plan_code),
    status: row.status,
    billingProvider: row.billing_provider ?? null,
    currentPeriodStartedAt: iso(row.current_period_started_at),
    currentPeriodEndsAt: iso(row.current_period_ends_at),
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    createdAt: iso(row.created_at)!,
    updatedAt: iso(row.updated_at)!,
  }
}

function entitlement(row: EntitlementRow) {
  const expiresAt = iso(row.expires_at)
  const revokedAt = iso(row.revoked_at)
  const notExpired = !expiresAt || new Date(expiresAt).getTime() > Date.now()
  return {
    id: row.id,
    capability: asCapability(row.capability),
    source: row.source,
    reason: row.reason ?? null,
    expiresAt,
    revokedAt,
    createdAt: iso(row.created_at)!,
    grantedBy: row.granted_by
      ? { id: row.granted_by, fullName: row.granted_by_name ?? 'Unknown administrator' }
      : null,
    active: revokedAt === null && notExpired,
  }
}

async function requireAdministrator(query: AdminMembershipQuery, adminId: string, lock = false) {
  const rows = await query(
    `select true as allowed
     from public.user_roles
     where user_id = $1
       and role::text = 'administrator'
     ${lock ? 'for update' : ''}
     limit 1`,
    [adminId],
  )
  if (!rows[0]) throw new Error('admin_forbidden')
}

function latestSubscriptionSql(subjectColumn: 'profile_id' | 'company_id') {
  return `select
     subscription.id,
     subscription.plan_code,
     subscription.status,
     subscription.billing_provider,
     subscription.current_period_started_at,
     subscription.current_period_ends_at,
     subscription.cancel_at_period_end,
     subscription.created_at,
     subscription.updated_at
   from public.account_subscriptions subscription
   where subscription.${subjectColumn} = $1
   order by
     case subscription.status
       when 'active' then 0
       when 'trialing' then 1
       when 'past_due' then 2
       when 'pending' then 3
       else 4
     end,
     subscription.updated_at desc,
     subscription.id desc
   limit 1`
}

function entitlementHistorySql(subjectColumn: 'profile_id' | 'company_id') {
  return `select
     grant_record.id,
     grant_record.capability,
     grant_record.source,
     grant_record.reason,
     grant_record.expires_at,
     grant_record.revoked_at,
     grant_record.created_at,
     grant_record.granted_by,
     administrator.full_name as granted_by_name
   from public.entitlement_grants grant_record
   left join public.profiles administrator on administrator.id = grant_record.granted_by
   where grant_record.${subjectColumn} = $1
   order by grant_record.created_at desc, grant_record.id desc
   limit 100`
}

export function createAdminMembershipRepository(input: {
  query?: AdminMembershipQuery
  transaction?: AdminMembershipTransaction
  loadAccessContext?: LoadAccessContext
} = {}) {
  const queryRows: AdminMembershipQuery = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))
  const transaction = input.transaction ?? runtimeTransaction
  const loadAccessContext = input.loadAccessContext ?? ((profileId) => accessRepository.getAccessContext(profileId))

  async function getUserAccessOverview(adminId: string, profileId: string) {
    await requireAdministrator(queryRows, adminId)

    const [profiles, subscriptions, verificationRows, entitlementRows, verificationAuditRows, access] = await Promise.all([
      queryRows(
        `select
           profile.id as profile_id,
           profile.persona,
           profile.profile_intents,
           profile.account_status::text as account_status
         from public.profiles profile
         where profile.id = $1
         limit 1`,
        [profileId],
      ) as Promise<UserProfileRow[]>,
      queryRows(latestSubscriptionSql('profile_id'), [profileId]) as Promise<SubscriptionRow[]>,
      queryRows(
        `select
           verification.verification_type,
           verification.status,
           verification.source,
           coalesce(verification.submitted_at, verification.created_at) as submitted_at,
           verification.reviewed_at,
           verification.review_note
         from public.feature_verifications verification
         where verification.profile_id = $1
         order by verification.verification_type asc`,
        [profileId],
      ) as Promise<VerificationRow[]>,
      queryRows(entitlementHistorySql('profile_id'), [profileId]) as Promise<EntitlementRow[]>,
      queryRows(
        `select
           audit.id,
           audit.action,
           audit.target_id,
           audit.metadata,
           audit.created_at,
           audit.actor_id,
           actor.full_name as actor_name
         from public.audit_events audit
         join public.feature_verifications verification
           on verification.id::text = audit.target_id
         left join public.profiles actor on actor.id = audit.actor_id
         where verification.profile_id = $1
           and audit.target_type = 'feature_verification'
           and audit.action like 'verification.%'
         order by audit.created_at desc, audit.id desc
         limit 100`,
        [profileId],
      ) as Promise<VerificationAuditRow[]>,
      loadAccessContext(profileId),
    ])

    const profile = profiles[0]
    if (!profile) return null

    return {
      profileId: profile.profile_id,
      persona: profile.persona ?? null,
      intents: Array.isArray(profile.profile_intents) ? profile.profile_intents : [],
      accountStatus: profile.account_status,
      plan: access.personalPlan,
      subscription: subscription(subscriptions[0]),
      effectiveCapabilities: effectiveCapabilities(access),
      verifications: verificationRows.map((row) => ({
        type: asVerificationType(row.verification_type),
        status: row.status,
        source: row.source,
        submittedAt: iso(row.submitted_at),
        reviewedAt: iso(row.reviewed_at),
        reviewNote: row.review_note ?? null,
      })),
      entitlementHistory: entitlementRows.map(entitlement),
      verificationHistory: verificationAuditRows.map((row) => {
        let metadata: Record<string, unknown> = {}
        if (row.metadata && typeof row.metadata === 'object') {
          metadata = row.metadata
        } else if (typeof row.metadata === 'string') {
          try {
            const parsed = JSON.parse(row.metadata)
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed as Record<string, unknown>
          } catch {
            metadata = {}
          }
        }
        const verificationTypeValue = typeof metadata.verificationType === 'string'
          && VERIFICATION_TYPES.includes(metadata.verificationType as VerificationType)
          ? metadata.verificationType as VerificationType
          : null
        return {
          id: row.id,
          action: row.action,
          verificationId: row.target_id,
          verificationType: verificationTypeValue,
          metadata,
          createdAt: iso(row.created_at)!,
          actor: row.actor_id
            ? { id: row.actor_id, fullName: row.actor_name ?? 'Unknown administrator' }
            : null,
        }
      }),
    }
  }

  async function getOrganizationAccessOverview(adminId: string, companyId: string) {
    await requireAdministrator(queryRows, adminId)

    const [companies, subscriptions, managerRows, entitlementRows] = await Promise.all([
      queryRows(
        `select
           company.id as company_id,
           company.name as company_name,
           coalesce(company.is_verified, false) as company_verified
         from public.companies company
         where company.id = $1
         limit 1`,
        [companyId],
      ) as Promise<CompanyRow[]>,
      queryRows(latestSubscriptionSql('company_id'), [companyId]) as Promise<SubscriptionRow[]>,
      queryRows(
        `select
           profile.id as profile_id,
           profile.full_name,
           profile.slug,
           member.role::text as role,
           member.approved_at
         from public.company_members member
         join public.profiles profile on profile.id = member.user_id
         where member.company_id = $1
           and member.approved_at is not null
           and member.role::text in (
             'owner',
             'administrator',
             'recruiter',
             'lms_manager',
             'event_manager',
             'content_manager',
             'analyst'
           )
         order by
           case member.role::text
             when 'owner' then 0
             when 'administrator' then 1
             else 2
           end,
           profile.full_name asc,
           profile.id asc`,
        [companyId],
      ) as Promise<CompanyManagerRow[]>,
      queryRows(entitlementHistorySql('company_id'), [companyId]) as Promise<EntitlementRow[]>,
    ])

    const company = companies[0]
    if (!company) return null
    const currentSubscription = subscription(subscriptions[0])
    const plan = currentSubscription
      && ['active', 'trialing', 'past_due'].includes(currentSubscription.status)
      ? currentSubscription.plan
      : 'free'

    return {
      companyId: company.company_id,
      name: company.company_name,
      verified: Boolean(company.company_verified),
      plan,
      subscription: currentSubscription,
      managers: managerRows.map((row) => ({
        profileId: row.profile_id,
        fullName: row.full_name,
        slug: row.slug ?? null,
        role: row.role,
        approvedAt: iso(row.approved_at)!,
      })),
      entitlementHistory: entitlementRows.map(entitlement),
    }
  }

  async function grantEntitlement(adminId: string, input: AdminEntitlementGrantInput) {
    const allowed = input.subjectType === 'profile'
      ? ADMIN_PERSONAL_GRANTABLE_CAPABILITIES
      : ADMIN_ORGANIZATION_GRANTABLE_CAPABILITIES
    if (!allowed.includes(input.capability as never)) {
      throw new Error('admin_entitlement_capability_forbidden')
    }

    const reason = input.reason.trim()
    if (!reason) throw new Error('admin_entitlement_reason_required')

    return transaction(async (txQuery) => {
      await requireAdministrator(txQuery, adminId, true)

      const subjectColumn = input.subjectType === 'profile' ? 'profile_id' : 'company_id'
      const rows = await txQuery(
        `insert into public.entitlement_grants (
           ${subjectColumn},
           capability,
           source,
           reason,
           granted_by,
           created_at
         )
         values ($1, $2, 'admin', $3, $4, now())
         on conflict do nothing
         returning id`,
        [input.subjectId, input.capability, reason, adminId],
      ) as IdRow[]
      const grant = rows[0]
      if (!grant) throw new Error('admin_entitlement_already_active')

      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, $2, $3, $4, $5::jsonb)`,
        [
          adminId,
          'entitlement.granted',
          input.subjectType,
          input.subjectId,
          JSON.stringify({
            grantId: grant.id,
            capability: input.capability,
            source: 'admin',
            reason,
          }),
        ],
      )

      return { grantId: grant.id }
    })
  }

  /**
   * "Give Organization Pro until <date>" (owner, 29 Dec 2026): every Organization Pro capability, exactly as the plan
   * defines them (public.plan_entitlements for organization_pro), as admin grants that end on the chosen date, with a
   * required reason, in one transaction, audited.
   *
   * Never a payment: it writes entitlement grants and one audit event, and never creates a checkout, an
   * account_subscriptions row, a trial or a mandate, and never calls payment code.
   *
   * The cases, decided inside the transaction:
   * - A free trial with auto-pay (owner, 29 Dec): a running auto-pay trial, a trial checkout whose mandate is being set
   *   up or waiting for bank approval, or a running trial next to any mandate that can still charge (being set up,
   *   waiting for approval, live, or replaced but possibly still charging, at any age). Nothing is written
   *   ('trial_auto_pay').
   * - The organization pays (owner: "warn and change nothing"): any current plan row that is neither team-given nor
   *   the no-payment trial's own row, auto-pay that is live or still being set up, or a running trial whose access is
   *   not its own row. Anything that is not clearly team-given or a no-payment trial counts as paying.
   * - Free access that may be replaced after the confirm step (owner, 29 Dec): a free plan the Sea N Shore team gave (a
   *   current 'active' Organization Pro row with no payment behind it: billing_provider null or 'manual', no provider
   *   reference; and/or live grants of Organization Pro abilities with source admin, support or promotion), and/or a
   *   running free trial with no payment details (terms 'no_payment', no checkout). Without `replaceFreePlan: true`
   *   nothing is written and what is there is returned for the confirm step, with whether the new end is sooner. With
   *   it: the team-given plan row is set to end on the date (nothing else on the row changes), the trial ends now (its
   *   plan_trials row is kept and closed, so the organization's one trial stays used; its own access row ends now), and
   *   the team grants are revoked and written again with the date, so nothing from them outlives the date.
   * - A running trial whose auto-pay was cancelled (owner, 30 Dec): its own mandate, or a plan mandate set up during the
   *   trial, is in a final state ('cancelled' or 'ended'); or whose auto-pay setup was started and not finished more
   *   than 7 days ago (a newer one counts as live). It may be replaced like the no-payment trial, but only when
   *   no payment is pending or taken in our records and the read-only check (`options.checkAutoPayStatus`) says
   *   the payment provider shows the mandate final with nothing waiting: at both steps. Waiting: 'auto_pay_payment_waiting'; no
   *   clear answer (or no check given): 'auto_pay_unchecked'; a charge taken: 'paid_plan'; an unfinished setup still
   *   waiting there: 'auto_pay_setup_pending'. Nothing is written.
   * - Nothing of the above: the dated grants are written.
   * Grants from the membership migration (legacy_migration, kept access that predates plans) are not a plan: one without
   * an end, or ending after the date, is kept as it is.
   */
  async function grantOrganizationProUntil(
    adminId: string,
    input: { companyId: string; until: string; reason: string; replaceFreePlan?: boolean },
    /** Read-only check of auto-pay setups at the payment provider, passed in by the action. Missing: unknown. */
    options: { checkAutoPayStatus?: AutoPayStatusCheck } = {},
  ): Promise<OrganizationProGrantOutcome> {
    const reason = input.reason.trim()
    if (!reason) throw new Error('admin_entitlement_reason_required')

    return transaction(async (txQuery) => {
      await requireAdministrator(txQuery, adminId, true)
      const companies = await txQuery(`select id from public.companies where id = $1 for update`, [input.companyId])
      if (!companies[0]) throw new Error('admin_entitlement_subject_invalid')

      // A running free trial. One per organization, ever (plan_trials_company_uq).
      const [trial] = await txQuery(
        `select trial.id, trial.terms, trial.checkout_id, trial.started_at, trial.ends_at
         from public.plan_trials trial
         where trial.company_id = $1 and trial.ended_at is null and trial.ends_at > now()
         for update`,
        [input.companyId],
      ) as Array<QueryResultRow & { id: string; terms: string; checkout_id: string | null; started_at: string | Date; ends_at: string | Date }>

      // Auto-pay that can still charge: `live` is the same rule as billing/live-checkout-sql.ts (a setup that was started
      // counts for 7 days). An unfinished setup older than that is asked about at the payment provider below.
      const [autoPay] = await txQuery(
        `select
           exists (
             select 1 from public.subscription_checkouts checkout
             where checkout.company_id = $1
               and checkout.trial_until > now()
               and checkout.status in ('created', 'pending_approval')
               and checkout.created_at > now() - interval '7 days'
           ) as trial_checkout,
           exists (
             select 1 from public.subscription_checkouts checkout
             where checkout.company_id = $1
               and (checkout.status in ('active', 'on_hold', 'paused')
                 or (checkout.status in ('created', 'pending_approval') and checkout.created_at > now() - interval '7 days')
                 or (checkout.status = 'replaced'
                   and coalesce(checkout.provider_status, '') not in ('CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED')
                   and checkout.updated_at > now() - interval '60 days'))
           ) as live`,
        [input.companyId],
      ) as Array<QueryResultRow & { trial_checkout: boolean; live: boolean }>
      if (!autoPay) return { changed: false, reason: 'paid_plan' }
      // An auto-pay trial whose mandate can still charge (its plan_trials row is written only once the bank approves the
      // mandate, so a trial checkout that is still being set up counts too), or any trial next to a mandate that can.
      if (autoPay.trial_checkout || (trial && autoPay.live)) return { changed: false, reason: 'trial_auto_pay' }
      if (autoPay.live) return { changed: false, reason: 'paid_plan' }

      // An auto-pay trial whose auto-pay was cancelled (owner, 30 Dec): only a mandate in a final state qualifies.
      if (trial && trial.checkout_id !== null) {
        const [own] = await txQuery(
          `select checkout.status from public.subscription_checkouts checkout where checkout.id = $1 and checkout.company_id = $2 for update`,
          [trial.checkout_id, input.companyId],
        ) as Array<QueryResultRow & { status: string }>
        if (!own || !['cancelled', 'ended'].includes(own.status)) return { changed: false, reason: 'paid_plan' }
      }

      // The trial's own access row: a no-payment trial's (billing/trials.ts: provider 'trial', reference
      // 'trial_<id>'), or an auto-pay trial's, which is its mandate's own row.
      const trialRows = !trial
        ? []
        : trial.checkout_id === null
          ? await txQuery(
            `select subscription.id from public.account_subscriptions subscription
             where subscription.company_id = $1
               and subscription.status = 'trialing'
               and (subscription.current_period_ends_at is null or subscription.current_period_ends_at > now())
               and subscription.billing_provider = 'trial'
               and subscription.provider_subscription_id = 'trial_' || $2::text
             for update`,
            [input.companyId, trial.id],
          ) as Array<QueryResultRow & { id: string }>
          : await txQuery(
            `select subscription.id from public.account_subscriptions subscription
             join public.subscription_checkouts checkout
               on checkout.id = $2 and checkout.company_id = subscription.company_id
              and checkout.provider = subscription.billing_provider
              and checkout.provider_subscription_id = subscription.provider_subscription_id
             where subscription.company_id = $1
               and subscription.status in ('trialing', 'active', 'past_due')
               and (subscription.current_period_ends_at is null or subscription.current_period_ends_at > now())
             for update of subscription`,
            [input.companyId, trial.checkout_id],
          ) as Array<QueryResultRow & { id: string }>
      // A running trial that does not give its own access is not something this can tell apart: paying.
      if (trial && !trialRows[0]) return { changed: false, reason: 'paid_plan' }

      // Paying: any other current plan row that is not a team-given one.
      const [paid] = await txQuery(
        `select exists (
           select 1 from public.account_subscriptions subscription
           where subscription.company_id = $1
             and subscription.status in ('trialing', 'active', 'past_due')
             and (subscription.current_period_ends_at is null or subscription.current_period_ends_at > now())
             and not (${TEAM_GIVEN_PLAN_ROW_SQL})
             and subscription.id is distinct from $2::uuid
         ) as current_plan`,
        [input.companyId, trialRows[0]?.id ?? null],
      ) as Array<QueryResultRow & { current_plan: boolean }>
      if (!paid || paid.current_plan) return { changed: false, reason: 'paid_plan' }

      const [expiry] = await txQuery(
        `select ((($1::date) + 1)::timestamp at time zone 'Asia/Kolkata') as expires_at`,
        [input.until],
      ) as Array<QueryResultRow & { expires_at: string | Date }>
      const expiresAt = expiry?.expires_at instanceof Date ? expiry.expires_at : new Date(String(expiry?.expires_at))
      if (!(expiresAt.getTime() > Date.now())) throw new Error('admin_pro_until_past')

      const capabilityRows = await txQuery(
        `select capability from public.plan_entitlements where plan_code = 'organization_pro' order by capability`,
      ) as Array<QueryResultRow & { capability: string }>
      const capabilities = capabilityRows.map((row) => asCapability(row.capability))
      if (!capabilities.length) throw new Error('admin_pro_plan_undefined')

      // The team-given free plan, if any.
      const freePlanRows = await txQuery(
        `select subscription.id, subscription.current_period_ends_at as ends_at
         from public.account_subscriptions subscription
         where subscription.company_id = $1
           and subscription.status in ('trialing', 'active', 'past_due')
           and (subscription.current_period_ends_at is null or subscription.current_period_ends_at > now())
           and ${TEAM_GIVEN_PLAN_ROW_SQL}
         for update`,
        [input.companyId],
      ) as Array<QueryResultRow & { id: string; ends_at: string | Date | null }>
      const freePlanGrants = await txQuery(
        `select grant_row.id, grant_row.expires_at as ends_at
         from public.entitlement_grants grant_row
         where grant_row.company_id = $1
           and grant_row.revoked_at is null
           and (grant_row.expires_at is null or grant_row.expires_at > now())
           and grant_row.source = any($2::text[])
           and grant_row.capability = any($3::text[])
         for update`,
        [input.companyId, TEAM_GRANT_SOURCES, capabilities],
      ) as Array<QueryResultRow & { id: string; ends_at: string | Date | null }>
      const teamEnds = [...freePlanRows, ...freePlanGrants].map((row) => row.ends_at)
      const trialEndsAt = trial ? new Date(trial.ends_at).toISOString() : null
      const freePlan = teamEnds.length || trial
        ? {
            plan: freePlanRows.length > 0,
            grants: freePlanGrants.length,
            endsAt: teamEnds.length ? latestEnd(teamEnds) : null,
            trialEndsAt,
            trialAutoPayCancelled: false,
            trialSetupEnded: false,
            currentEndsAt: latestEnd([...teamEnds, ...(trial ? [trial.ends_at] : [])]),
          }
        : null
      // Auto-pay setups that can no longer charge by our records, but only the payment provider can confirm it (owner,
      // 30 Dec), checked at both steps (before the confirm is shown, and here again in the confirmed request before
      // anything is written). Read only:
      // - 'cancelled': with a running trial, its own mandate, or a plan mandate set up during the trial, that is
      //   cancelled, ended or replaced;
      // - 'unfinished': a setup started and never finished (created or waiting for bank approval) more than 7 days ago,
      //   with a running trial, or a trial setup whose free-until date is still ahead.
      const setups = await txQuery(
        `select checkout.provider_subscription_id, checkout.provider_environment,
           case when checkout.status in ('created', 'pending_approval') then 'unfinished' else 'cancelled' end as kind,
           exists (select 1 from public.subscription_payments payment where payment.checkout_id = checkout.id and payment.status = 'pending') as payment_pending,
           exists (select 1 from public.subscription_payments payment where payment.checkout_id = checkout.id and payment.status = 'success' and payment.payment_type = 'CHARGE') as charged
         from public.subscription_checkouts checkout
         where checkout.company_id = $1
           and (
             ($4::boolean and checkout.status in ('cancelled', 'ended', 'replaced')
               and (checkout.id = $2::uuid or checkout.created_at >= $3::timestamptz))
             or (checkout.status in ('created', 'pending_approval') and checkout.created_at <= now() - interval '7 days'
               and ($4::boolean or checkout.trial_until > now()))
           )
         order by checkout.created_at, checkout.id
         for update of checkout`,
        [input.companyId, trial?.checkout_id ?? null, trial ? new Date(trial.started_at).toISOString() : null, Boolean(trial)],
      ) as Array<QueryResultRow & { provider_subscription_id: string; provider_environment: string; kind: AutoPaySetupKind; payment_pending: boolean; charged: boolean }>
      if (setups.length) {
        if (setups.some((row) => row.charged)) return { changed: false, reason: 'paid_plan' }
        const pending = setups.find((row) => row.payment_pending)
        if (pending) return { changed: false, reason: 'auto_pay_payment_waiting', setup: pending.kind }
        const check = options.checkAutoPayStatus
        const answer = check
          ? await check(setups.map((row) => ({ providerSubscriptionId: row.provider_subscription_id, environment: row.provider_environment, kind: row.kind })))
          : { status: 'unknown' as const, kind: setups.some((row) => row.kind === 'unfinished') ? 'unfinished' as const : 'cancelled' as const, expiresAt: null }
        if (answer.status === 'paid') return { changed: false, reason: 'paid_plan' }
        if (answer.status === 'waiting') return { changed: false, reason: 'auto_pay_payment_waiting', setup: answer.kind }
        if (answer.status === 'pending_setup') return { changed: false, reason: 'auto_pay_setup_pending', expiresAt: answer.expiresAt }
        if (answer.status !== 'clear') return { changed: false, reason: 'auto_pay_unchecked', setup: answer.kind }
        if (freePlan && trial) {
          freePlan.trialAutoPayCancelled = setups.some((row) => row.kind === 'cancelled')
          freePlan.trialSetupEnded = setups.some((row) => row.kind === 'unfinished')
        }
      }

      // The confirm step is enforced here: without the explicit flag, nothing is replaced.
      if (freePlan && input.replaceFreePlan !== true) {
        const endsSooner = freePlan.currentEndsAt !== null && expiresAt.getTime() < Date.parse(freePlan.currentEndsAt)
        return { changed: false, reason: 'confirm_replace', freePlan, newEndsAt: expiresAt.toISOString(), endsSooner }
      }

      // Replace a trial: it ends now and is kept as used (one trial per organization, ever). Only its end is written,
      // only on a trial with no auto-pay or whose own mandate is cancelled; its own access row ends now too (nothing
      // else on it changes).
      if (trial) {
        await txQuery(
          `update public.plan_trials trial
           set ends_at = now(), ended_at = now(), ended_reason = 'admin_ended', updated_at = now()
           where trial.id = $1 and trial.company_id = $2 and trial.ended_at is null
             and (trial.checkout_id is null or exists (
               select 1 from public.subscription_checkouts checkout where checkout.id = trial.checkout_id and checkout.status in ('cancelled', 'ended')))`,
          [trial.id, input.companyId],
        )
        if (trial.checkout_id === null) {
          await txQuery(
            `update public.account_subscriptions subscription
             set current_period_ends_at = now(), updated_at = now()
             where subscription.id = $1 and subscription.company_id = $2 and subscription.status = 'trialing'
               and subscription.billing_provider = 'trial' and subscription.provider_subscription_id = 'trial_' || $3::text`,
            [trialRows[0]!.id, input.companyId, trial.id],
          )
        } else {
          await txQuery(
            `update public.account_subscriptions subscription
             set current_period_ends_at = now(), updated_at = now()
             where subscription.id = $1 and subscription.company_id = $2
               and exists (select 1 from public.subscription_checkouts checkout where checkout.id = $3 and checkout.company_id = $2
                 and checkout.status in ('cancelled', 'ended')
                 and checkout.provider = subscription.billing_provider and checkout.provider_subscription_id = subscription.provider_subscription_id)`,
            [trialRows[0]!.id, input.companyId, trial.checkout_id],
          )
        }
      }

      // Replace: the team-given plan row now ends on the chosen date too. Only its end changes (no payment fields).
      for (const row of freePlanRows) {
        await txQuery(
          `update public.account_subscriptions subscription
           set current_period_ends_at = $3, cancel_at_period_end = true, updated_at = now()
           where subscription.id = $1 and subscription.company_id = $2 and subscription.status = 'active'
             and ${TEAM_GIVEN_PLAN_ROW_SQL}`,
          [row.id, input.companyId, expiresAt.toISOString()],
        )
      }

      const granted: Capability[] = []
      const kept: Capability[] = []
      let replaced = 0
      for (const capability of capabilities) {
        const existing = await txQuery(
          `select id, source, expires_at from public.entitlement_grants
           where company_id = $1 and capability = $2 and revoked_at is null
           for update`,
          [input.companyId, capability],
        ) as Array<QueryResultRow & { id: string; source: string; expires_at: string | Date | null }>
        const current = existing[0]
        if (current) {
          const end = current.expires_at === null ? null : new Date(current.expires_at).getTime()
          const live = end === null || end > Date.now()
          const teamGiven = live && TEAM_GRANT_SOURCES.includes(current.source)
          // Kept: a live grant that is not part of a team-given plan and lasts at least as long.
          if (live && !teamGiven && (end === null || end >= expiresAt.getTime())) {
            kept.push(capability)
            continue
          }
          // Replaced (one open grant each): a grant that ended, one that ends sooner, or the free plan's own grant.
          await txQuery(`update public.entitlement_grants set revoked_at = now() where id = $1`, [current.id])
          replaced += 1
        }
        await txQuery(
          `insert into public.entitlement_grants (company_id, capability, source, reason, granted_by, expires_at, created_at)
           values ($1, $2, 'admin', $3, $4, $5, now())`,
          [input.companyId, capability, reason, adminId, expiresAt.toISOString()],
        )
        granted.push(capability)
      }

      if (freePlan) {
        // One event, counts and dates only.
        await txQuery(
          `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
           values ($1, 'entitlement.organization_pro_free_plan_replaced', 'company', $2, $3::jsonb)`,
          [adminId, input.companyId, JSON.stringify({
            until: input.until,
            previousEndsAt: freePlan.currentEndsAt,
            newEndsAt: expiresAt.toISOString(),
            planRowsDated: freePlanRows.length,
            trialsEnded: trial ? 1 : 0,
            grantsReplaced: replaced,
            grantsWritten: granted.length,
            grantsKept: kept.length,
            source: 'admin',
            reason,
          })],
        )
      } else {
        await txQuery(
          `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
           values ($1, 'entitlement.organization_pro_granted', 'company', $2, $3::jsonb)`,
          [adminId, input.companyId, JSON.stringify({ until: input.until, expiresAt: expiresAt.toISOString(), granted, kept, replaced, source: 'admin', reason })],
        )
      }
      return { changed: true, until: input.until, expiresAt: expiresAt.toISOString(), granted, kept, replacedFreePlan: freePlan }
    })
  }

  async function revokeEntitlement(adminId: string, grantId: string, reasonInput: string) {
    const reason = reasonInput.trim()
    if (!reason) throw new Error('admin_entitlement_reason_required')

    return transaction(async (txQuery) => {
      await requireAdministrator(txQuery, adminId, true)

      const rows = await txQuery(
        `update public.entitlement_grants
         set revoked_at = now()
         where id = $1
           and revoked_at is null
           and source in ('admin', 'legacy_migration')
         returning id, capability, profile_id, company_id`,
        [grantId],
      ) as RevokedGrantRow[]
      const grant = rows[0]
      if (!grant) throw new Error('admin_entitlement_grant_not_found')

      const subjectType: AdminEntitlementSubjectType = grant.profile_id ? 'profile' : 'company'
      const subjectId = grant.profile_id ?? grant.company_id
      if (!subjectId) throw new Error('admin_entitlement_subject_invalid')

      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, $2, $3, $4, $5::jsonb)`,
        [
          adminId,
          'entitlement.revoked',
          subjectType,
          subjectId,
          JSON.stringify({
            grantId: grant.id,
            capability: grant.capability,
            reason,
          }),
        ],
      )

      return true
    })
  }

  return {
    getUserAccessOverview,
    getOrganizationAccessOverview,
    grantEntitlement,
    grantOrganizationProUntil,
    revokeEntitlement,
  }
}

export type AdminMembershipRepository = ReturnType<typeof createAdminMembershipRepository>

export const adminMembershipRepository = createAdminMembershipRepository()
