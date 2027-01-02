import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createAccessRepository } from '@/features/access/repository'
import { canUseCapability } from '@/features/access/policy'
import { createAdminMembershipRepository } from '@/features/admin/membership-repository'
import type { AutoPayCheckResult, AutoPaySetupKind, AutoPayStatus, AutoPayStatusCheck } from '@/features/admin/membership-policy'
import { planVisibleSql } from '@/features/billing/plan-visibility'
import { createSqlBillingStore } from '@/features/billing/subscription-store'
import { createSubscriptionRepository } from '@/features/billing/subscription-repository'
import { startTrial, trialOffer, TrialNotAvailableError } from '@/features/billing/trials'
import { buildPlanBillingView } from '@/features/billing/billing-view'
import { createLearningAdminRepository } from '../admin-repository'
import { createActiveMentor, createAdministrator, createProfile, createPublishedCourse } from '../learning-test-fixtures'
import { assertActiveCourseRoom, createPrivateTrainingAdminRepository, PrivateTrainingAdminError } from './private-training-admin-repository'
import { ActiveCourseLimitError, indiaToday } from './private-training-admin-rules'

/**
 * Company private training, part 5 (owner, 29 Dec 2026), against a real database: the admin switch with its required
 * limits and end date, the usage view, "Give Organization Pro until <date>" (never a payment; nothing changes when the
 * organization already pays) and the active course limit on publish. Placeholder names only.
 */

let db: TestDatabase
let sequence = 0

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

const deps = () => ({ query: db.query, transaction: db.transaction })
const privateAdmin = () => createPrivateTrainingAdminRepository(deps())
const membership = () => createAdminMembershipRepository({ ...deps(), loadAccessContext: async () => { throw new Error('unused') } })
const learningAdmin = () => createLearningAdminRepository(deps())

function daysFromNow(days: number) {
  return indiaToday(new Date(Date.now() + days * 86_400_000))
}

async function organization() {
  sequence += 1
  const owner = await createProfile(db.query, 'Placeholder Org Owner')
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, 'Placeholder Marine Org', $2, true) returning id`,
    [`placeholder-admin-org-${sequence}`, owner],
  )
  const companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [companyId, owner])
  return { companyId, owner }
}

const limits = (overrides: Partial<{ staffLimit: number; videoHoursLimit: number; activeCourseLimit: number; dailyInviteLimit: number; endsOn: string }> = {}) => ({
  staffLimit: 120,
  videoHoursLimit: 30,
  activeCourseLimit: 40,
  dailyInviteLimit: 300,
  endsOn: daysFromNow(90),
  ...overrides,
})

async function auditEvents(companyId: string, action: string) {
  return db.query(`select actor_id, metadata from public.audit_events where target_type = 'company' and target_id = $1 and action = $2 order by created_at, id`, [companyId, action])
}

async function billingRows(companyId: string) {
  const [row] = await db.query(
    `select
       (select count(*)::int from public.account_subscriptions where company_id = $1) as subscriptions,
       (select count(*)::int from public.subscription_checkouts where company_id = $1) as checkouts,
       (select count(*)::int from public.subscription_payments where company_id = $1) as payments,
       (select count(*)::int from public.plan_trials where company_id = $1) as trials,
       (select count(*)::int from public.entitlement_grants where company_id = $1) as grants`,
    [companyId],
  )
  return row
}

describe('the private training switch', () => {
  it('switches on with every limit and the end date, edits them and switches off, auditing each change', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    const repository = privateAdmin()

    await repository.switchOn(admin, org.companyId, limits({ endsOn: '2099-06-30' }))
    let panel = await repository.panel(admin, org.companyId)
    expect(panel?.settings).toMatchObject({ enabled: true, open: true, staffLimit: 120, videoHoursLimit: 30, activeCourseLimit: 40, dailyInviteLimit: 300 })
    // Open through the whole chosen day, India time (18:30 UTC the day before the next).
    expect(panel?.settings?.endsAt).toBe('2099-06-30T18:30:00.000Z')

    await repository.update(admin, org.companyId, limits({ staffLimit: 150, dailyInviteLimit: 500, endsOn: '2099-07-31' }))
    panel = await repository.panel(admin, org.companyId)
    expect(panel?.settings).toMatchObject({ staffLimit: 150, dailyInviteLimit: 500, endsAt: '2099-07-31T18:30:00.000Z' })

    await repository.switchOff(admin, org.companyId)
    panel = await repository.panel(admin, org.companyId)
    expect(panel?.settings).toMatchObject({ enabled: false, open: false, staffLimit: 150 })

    const events = await auditEvents(org.companyId, 'company.private_training_changed')
    expect(events.map((event) => (event.metadata as { change: string }).change)).toEqual(['switched_on', 'updated', 'switched_off'])
    expect(events.every((event) => event.actor_id === admin)).toBe(true)
    expect(events[0]!.metadata).toEqual({
      change: 'switched_on',
      old: { enabled: false, endsOn: null, staffLimit: null, videoHoursLimit: null, activeCourseLimit: null, dailyInviteLimit: null },
      new: { enabled: true, endsOn: '2099-06-30', staffLimit: 120, videoHoursLimit: 30, activeCourseLimit: 40, dailyInviteLimit: 300 },
    })
    expect(events[1]!.metadata).toMatchObject({
      old: { staffLimit: 120, dailyInviteLimit: 300, endsOn: '2099-06-30' },
      new: { staffLimit: 150, dailyInviteLimit: 500, endsOn: '2099-07-31' },
    })
    expect(events[2]!.metadata).toMatchObject({ old: { enabled: true }, new: { enabled: false, staffLimit: 150 } })
  }, 120_000)

  it('is for platform administrators only, and refuses switching on twice or editing while off', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    const repository = privateAdmin()

    await expect(repository.switchOn(org.owner, org.companyId, limits())).rejects.toMatchObject({ code: 'admin_forbidden' })
    await expect(repository.panel(org.owner, org.companyId)).rejects.toBeInstanceOf(PrivateTrainingAdminError)
    await expect(repository.update(admin, org.companyId, limits())).rejects.toMatchObject({ code: 'private_training_not_on' })
    await expect(repository.switchOff(admin, org.companyId)).rejects.toMatchObject({ code: 'private_training_not_on' })
    await repository.switchOn(admin, org.companyId, limits())
    await expect(repository.switchOn(admin, org.companyId, limits())).rejects.toMatchObject({ code: 'private_training_already_on' })
    expect(await auditEvents(org.companyId, 'company.private_training_changed')).toHaveLength(1)
  }, 120_000)

  it('keeps the database ranges: an out-of-range daily invitation limit is refused by the table too', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    await expect(privateAdmin().switchOn(admin, org.companyId, limits({ dailyInviteLimit: 501 }))).rejects.toThrow()
    expect((await privateAdmin().panel(admin, org.companyId))?.settings).toBeNull()
  }, 120_000)

  it('shows each usage number for the admin usage view', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    await privateAdmin().switchOn(admin, org.companyId, limits({ staffLimit: 5 }))
    for (let index = 0; index < 4; index += 1) {
      const profileId = await createProfile(db.query, 'Placeholder Crew Member')
      await db.query(
        `insert into public.company_training_learners (company_id, profile_id, status, consent_version, consented_at) values ($1, $2, 'active', 'company-training-v2', now())`,
        [org.companyId, profileId],
      )
    }
    const trainer = await createActiveMentor(db.query)
    const course = await createPublishedCourse(db.query, trainer)
    await db.query(`update public.learning_courses set company_id = $2, mentor_id = null, created_by_user_id = $3 where id = $1`, [course.courseId, org.companyId, org.owner])

    const panel = await privateAdmin().panel(admin, org.companyId)
    expect(panel?.usage).toEqual({ staffUsed: 4, activeCourses: 1, videoSeconds: 0, viewingSeconds: { thisMonth: 0, total: 0 } })
  }, 120_000)
})

describe('Give Organization Pro until a date', () => {
  it('grants every Organization Pro capability the plan defines, until the chosen day, in one audited step', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    const until = daysFromNow(30)

    const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until, reason: 'Placeholder pilot agreement' })
    expect(outcome.changed).toBe(true)

    const plan = await db.query(`select capability from public.plan_entitlements where plan_code = 'organization_pro' order by capability`)
    const grants = await db.query(
      `select capability, source, reason, granted_by, expires_at from public.entitlement_grants where company_id = $1 and revoked_at is null order by capability`,
      [org.companyId],
    )
    expect(grants.map((grant) => grant.capability)).toEqual(plan.map((row) => row.capability))
    expect(grants.length).toBe(14)
    for (const grant of grants) {
      expect(grant).toMatchObject({ source: 'admin', reason: 'Placeholder pilot agreement', granted_by: admin })
      expect(indiaToday(new Date(new Date(grant.expires_at as string | Date).getTime() - 1))).toBe(until)
    }
    const events = await auditEvents(org.companyId, 'entitlement.organization_pro_granted')
    expect(events).toHaveLength(1)
    expect(events[0]!.metadata).toMatchObject({ until, granted: plan.map((row) => row.capability), kept: [], replaced: 0 })

    // The organization's owner now has Organization Pro's abilities.
    const access = await createAccessRepository({ query: db.query }).getAccessContext(org.owner)
    expect(canUseCapability(access, 'course.publish', { companyId: org.companyId })).toBe(true)
    expect(canUseCapability(access, 'organization.team', { companyId: org.companyId })).toBe(true)
  }, 120_000)

  it('never creates a checkout, a subscription, a mandate or a payment', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    const before = await billingRows(org.companyId)

    await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(10), reason: 'Placeholder pilot agreement' })

    const after = await billingRows(org.companyId)
    expect(after).toEqual({ ...before, grants: 14 })
  }, 120_000)

  it('changes nothing when the organization already pays: an active plan, a trial or auto-pay not cancelled', async () => {
    const admin = await createAdministrator(db.query)
    const paying = await organization()
    await db.query(
      `insert into public.account_subscriptions (company_id, plan_code, status, billing_provider, current_period_ends_at)
       values ($1, 'organization_pro', 'active', 'cashfree', now() + interval '20 days')`,
      [paying.companyId],
    )
    const trialing = await organization()
    await db.query(
      `insert into public.account_subscriptions (company_id, plan_code, status, billing_provider, current_period_ends_at)
       values ($1, 'organization_pro', 'trialing', 'trial', now() + interval '20 days')`,
      [trialing.companyId],
    )
    const autoPay = await organization()
    const [price] = await db.query(`select id from public.plan_prices where plan_code = 'organization_pro' limit 1`)
    await db.query(
      `insert into public.subscription_checkouts (company_id, plan_code, plan_price_id, billing_interval, amount_minor, provider_environment, provider_subscription_id, status)
       values ($1, 'organization_pro', $2, 'month', 199900, 'sandbox', $3, 'pending_approval')`,
      [autoPay.companyId, price!.id, `placeholder-mandate-${sequence}`],
    )

    for (const org of [paying, trialing, autoPay]) {
      const before = await billingRows(org.companyId)
      const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(30), reason: 'Placeholder pilot agreement' })
      expect(outcome).toEqual({ changed: false, reason: 'paid_plan' })
      expect(await billingRows(org.companyId)).toEqual(before)
      expect(await auditEvents(org.companyId, 'entitlement.organization_pro_granted')).toHaveLength(0)
      // The confirm for replacing a free plan changes nothing for an organization that pays.
      const confirmed = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(30), reason: 'Placeholder pilot agreement', replaceFreePlan: true })
      expect(confirmed).toEqual({ changed: false, reason: 'paid_plan' })
      expect(await billingRows(org.companyId)).toEqual(before)
      expect(await auditEvents(org.companyId, 'entitlement.organization_pro_free_plan_replaced')).toHaveLength(0)
    }
  }, 120_000)

  it('keeps a grant without an end, and replaces one that ended', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    // Access kept by the membership migration is not a plan, so it is kept as it is. (A live team grant is a free plan:
    // see "a free plan the team gave" below.)
    await db.query(
      `insert into public.entitlement_grants (company_id, capability, source, reason) values ($1, 'job.publish', 'legacy_migration', 'Placeholder older grant')`,
      [org.companyId],
    )
    await db.query(
      `insert into public.entitlement_grants (company_id, capability, source, reason, expires_at) values ($1, 'event.publish', 'admin', 'Placeholder ended grant', now() - interval '1 day')`,
      [org.companyId],
    )

    const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(30), reason: 'Placeholder pilot agreement' })
    expect(outcome).toMatchObject({ changed: true, kept: ['job.publish'] })
    const [kept] = await db.query(`select expires_at from public.entitlement_grants where company_id = $1 and capability = 'job.publish' and revoked_at is null`, [org.companyId])
    expect(kept!.expires_at).toBeNull()
    const events = await db.query(`select expires_at, revoked_at from public.entitlement_grants where company_id = $1 and capability = 'event.publish' order by created_at`, [org.companyId])
    expect(events).toHaveLength(2)
    expect(events[0]!.revoked_at).not.toBeNull()
    expect(events[1]!.revoked_at).toBeNull()
  }, 120_000)

  it('changes nothing when a paid plan sits next to team grants, or a plan row is of a kind it cannot tell apart', async () => {
    const admin = await createAdministrator(db.query)
    // Pays, and also has an older team grant: paying wins.
    const payingWithGrant = await organization()
    await db.query(
      `insert into public.account_subscriptions (company_id, plan_code, status, billing_provider, provider_subscription_id, current_period_ends_at)
       values ($1, 'organization_pro', 'active', 'cashfree', $2, now() + interval '20 days')`,
      [payingWithGrant.companyId, `placeholder-paid-${sequence}`],
    )
    await db.query(`insert into public.entitlement_grants (company_id, capability, source, reason) values ($1, 'analytics.view', 'admin', 'Placeholder team grant')`, [payingWithGrant.companyId])
    // A plan row with an unknown provider, or a provider reference: not clearly given by the team, so treated as paying.
    const unknownProvider = await organization()
    await db.query(
      `insert into public.account_subscriptions (company_id, plan_code, status, billing_provider) values ($1, 'organization_pro', 'active', 'placeholder_provider')`,
      [unknownProvider.companyId],
    )
    const withReference = await organization()
    await db.query(
      `insert into public.account_subscriptions (company_id, plan_code, status, billing_provider, provider_subscription_id) values ($1, 'organization_pro', 'active', 'manual', $2)`,
      [withReference.companyId, `placeholder-reference-${sequence}`],
    )
    // A team-given plan row next to a running free trial that does not give its own access: not something it can tell
    // apart, so nothing changes.
    const freeWithTrial = await organization()
    await db.query(`insert into public.account_subscriptions (company_id, plan_code, status) values ($1, 'organization_pro', 'active')`, [freeWithTrial.companyId])
    await db.query(
      `insert into public.plan_trials (company_id, plan_code, started_at, ends_at) values ($1, 'organization_pro', now() - interval '1 day', now() + interval '20 days')`,
      [freeWithTrial.companyId],
    )

    for (const org of [payingWithGrant, unknownProvider, withReference, freeWithTrial]) {
      const before = await db.query(`select (select json_agg(row_to_json(s) order by s.id) from public.account_subscriptions s where s.company_id = $1) as plans, (select json_agg(row_to_json(g) order by g.id) from public.entitlement_grants g where g.company_id = $1) as grants`, [org.companyId])
      const counts = await billingRows(org.companyId)
      for (const replaceFreePlan of [false, true]) {
        await expect(membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(30), reason: 'Placeholder pilot agreement', replaceFreePlan }))
          .resolves.toEqual({ changed: false, reason: 'paid_plan' })
      }
      expect(await billingRows(org.companyId)).toEqual(counts)
      expect(await db.query(`select (select json_agg(row_to_json(s) order by s.id) from public.account_subscriptions s where s.company_id = $1) as plans, (select json_agg(row_to_json(g) order by g.id) from public.entitlement_grants g where g.company_id = $1) as grants`, [org.companyId])).toEqual(before)
    }
  }, 120_000)

  it('refuses a date that is not after today', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    await expect(membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(-2), reason: 'Placeholder pilot agreement' }))
      .rejects.toThrow('admin_pro_until_past')
    expect((await billingRows(org.companyId))?.grants).toBe(0)
  }, 120_000)

  it('ends on the date: once it has passed, the capability checks and course visibility no longer count it', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    // The organization paid before (so its courses follow its plan), and its plan has ended.
    await db.query(
      `insert into public.account_subscriptions (company_id, plan_code, status, billing_provider, current_period_ends_at)
       values ($1, 'organization_pro', 'expired', 'cashfree', now() - interval '40 days')`,
      [org.companyId],
    )
    const trainer = await createActiveMentor(db.query)
    const course = await createPublishedCourse(db.query, trainer)
    await db.query(`update public.learning_courses set company_id = $2, mentor_id = null, created_by_user_id = $3 where id = $1`, [course.courseId, org.companyId, org.owner])
    const visible = async () => {
      const [row] = await db.query(`select ${planVisibleSql('course', 'course')} as visible from public.learning_courses course where course.id = $1`, [course.courseId])
      return row!.visible
    }
    const canPublish = async () => {
      const access = await createAccessRepository({ query: db.query }).getAccessContext(org.owner)
      return canUseCapability(access, 'course.publish', { companyId: org.companyId })
    }
    expect(await visible()).toBe(false)

    await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(5), reason: 'Placeholder pilot agreement' })
    expect(await visible()).toBe(true)
    expect(await canPublish()).toBe(true)

    // The chosen day has passed.
    await db.query(`update public.entitlement_grants set expires_at = now() - interval '1 minute' where company_id = $1`, [org.companyId])
    expect(await visible()).toBe(false)
    expect(await canPublish()).toBe(false)
  }, 120_000)
})

describe('Give Organization Pro: a free plan the team gave (owner, 29 Dec 2026)', () => {
  async function teamGivenPlanRow(companyId: string, endsInDays: number | null) {
    await db.query(
      `insert into public.account_subscriptions (company_id, plan_code, status, current_period_ends_at)
       values ($1, 'organization_pro', 'active', case when $2::int is null then null else now() + make_interval(days => $2::int) end)`,
      [companyId, endsInDays],
    )
  }

  async function teamGrant(companyId: string, capability: string, endsInDays: number | null = null) {
    await db.query(
      `insert into public.entitlement_grants (company_id, capability, source, reason, expires_at)
       values ($1, $2, 'admin', 'Placeholder team grant', case when $3::int is null then null else now() + make_interval(days => $3::int) end)`,
      [companyId, capability, endsInDays],
    )
  }

  async function state(companyId: string) {
    return {
      plans: await db.query(`select id, status, billing_provider, provider_subscription_id, current_period_ends_at, cancel_at_period_end from public.account_subscriptions where company_id = $1 order by id`, [companyId]),
      grants: await db.query(`select id, capability, source, expires_at, revoked_at from public.entitlement_grants where company_id = $1 order by id`, [companyId]),
      audits: await db.query(`select id from public.audit_events where target_type = 'company' and target_id = $1`, [companyId]),
    }
  }

  async function ownerAccess(companyId: string, owner: string) {
    const access = await createAccessRepository({ query: db.query }).getAccessContext(owner)
    return {
      publish: canUseCapability(access, 'course.publish', { companyId }),
      team: canUseCapability(access, 'organization.team', { companyId }),
    }
  }

  it('without the confirm, changes nothing and returns what is there now', async () => {
    const admin = await createAdministrator(db.query)
    const withPlan = await organization()
    await teamGivenPlanRow(withPlan.companyId, null)
    const withGrants = await organization()
    await teamGrant(withGrants.companyId, 'course.publish')
    await teamGrant(withGrants.companyId, 'analytics.view', 60)
    const dated = await organization()
    await teamGivenPlanRow(dated.companyId, 50)
    await teamGrant(dated.companyId, 'job.publish', 80)

    // The new end (30 days) is earlier than the dated free plan's (80 days): endsSooner. Never for a plan with no end.
    const expected = [
      [withPlan, { plan: true, grants: 0, endsAt: null, trialEndsAt: null, trialAutoPayCancelled: false, trialSetupEnded: false, currentEndsAt: null }, false],
      [withGrants, { plan: false, grants: 2, endsAt: null, trialEndsAt: null, trialAutoPayCancelled: false, trialSetupEnded: false, currentEndsAt: null }, false],
      [dated, { plan: true, grants: 1, endsAt: expect.any(String), trialEndsAt: null, trialAutoPayCancelled: false, trialSetupEnded: false, currentEndsAt: expect.any(String) }, true],
    ] as const
    for (const [org, freePlan, endsSooner] of expected) {
      const before = await state(org.companyId)
      const counts = await billingRows(org.companyId)
      for (const replaceFreePlan of [undefined, false]) {
        const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(30), reason: 'Placeholder pilot agreement', replaceFreePlan })
        expect(outcome).toEqual({ changed: false, reason: 'confirm_replace', freePlan, newEndsAt: expect.any(String), endsSooner })
      }
      expect(await state(org.companyId)).toEqual(before)
      expect(await billingRows(org.companyId)).toEqual(counts)
    }
    // The latest end of the free plan (the grant, 80 days) is what the admin is shown.
    const outcome = await membership().grantOrganizationProUntil(admin, { companyId: dated.companyId, until: daysFromNow(30), reason: 'Placeholder pilot agreement' })
    const shownEnd = (outcome as { freePlan: { endsAt: string } }).freePlan.endsAt
    expect(Math.abs(Date.parse(shownEnd) - (Date.now() + 80 * 86_400_000))).toBeLessThan(60_000)
  }, 120_000)

  it('after the confirm, replaces the free plan with the dated one: no billing rows, one audit with counts, and access ends at the date', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    // A team-given plan row without an end, team grants without an end, and migration-kept access.
    await teamGivenPlanRow(org.companyId, null)
    await teamGrant(org.companyId, 'course.publish')
    await teamGrant(org.companyId, 'organization.team')
    await teamGrant(org.companyId, 'analytics.view', 400)
    await db.query(`insert into public.entitlement_grants (company_id, capability, source, reason) values ($1, 'job.publish', 'legacy_migration', 'Placeholder kept access')`, [org.companyId])
    const [planBefore] = await db.query(`select id, status, billing_provider, provider_subscription_id from public.account_subscriptions where company_id = $1`, [org.companyId])
    const countsBefore = await billingRows(org.companyId)
    expect(await ownerAccess(org.companyId, org.owner)).toEqual({ publish: true, team: true })

    const until = daysFromNow(20)
    const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until, reason: 'Placeholder pilot agreement', replaceFreePlan: true })
    expect(outcome).toMatchObject({ changed: true, until, kept: ['job.publish'], replacedFreePlan: { plan: true, grants: 3, endsAt: null } })
    const expiresAt = (outcome as { expiresAt: string }).expiresAt
    expect(indiaToday(new Date(Date.parse(expiresAt) - 1))).toBe(until)

    // No checkout, subscription, mandate, payment or trial was created; only grants were added (3 revoked, 13 new).
    expect(await billingRows(org.companyId)).toEqual({ ...countsBefore, grants: countsBefore!.grants + 13 })
    // The plan row is the same row, with the same status and no payment fields; it now ends on the date.
    const [planAfter] = await db.query(`select id, status, billing_provider, provider_subscription_id, current_period_ends_at, cancel_at_period_end from public.account_subscriptions where company_id = $1`, [org.companyId])
    expect(planAfter).toMatchObject({ ...planBefore, cancel_at_period_end: true })
    expect(new Date(planAfter!.current_period_ends_at as string | Date).toISOString()).toBe(expiresAt)

    // Every live grant of an Organization Pro ability now ends on the date, except the migration-kept one.
    const live = await db.query(
      `select capability, source, expires_at from public.entitlement_grants where company_id = $1 and revoked_at is null order by capability`,
      [org.companyId],
    )
    expect(live).toHaveLength(14)
    for (const grant of live) {
      if (grant.capability === 'job.publish') {
        expect(grant).toMatchObject({ source: 'legacy_migration', expires_at: null })
      } else {
        expect(grant.source).toBe('admin')
        expect(new Date(grant.expires_at as string | Date).toISOString()).toBe(expiresAt)
      }
    }
    const revoked = await db.query(`select capability from public.entitlement_grants where company_id = $1 and revoked_at is not null order by capability`, [org.companyId])
    expect(revoked.map((row) => row.capability)).toEqual(['analytics.view', 'course.publish', 'organization.team'])

    // One audit event, with dates and counts only.
    expect(await auditEvents(org.companyId, 'entitlement.organization_pro_granted')).toHaveLength(0)
    const events = await auditEvents(org.companyId, 'entitlement.organization_pro_free_plan_replaced')
    expect(events).toHaveLength(1)
    expect(events[0]!.actor_id).toBe(admin)
    expect(events[0]!.metadata).toEqual({
      until,
      previousEndsAt: null,
      newEndsAt: expiresAt,
      planRowsDated: 1,
      trialsEnded: 0,
      grantsReplaced: 3,
      grantsWritten: 13,
      grantsKept: 1,
      source: 'admin',
      reason: 'Placeholder pilot agreement',
    })

    // Until the date the organization keeps Organization Pro.
    expect(await ownerAccess(org.companyId, org.owner)).toEqual({ publish: true, team: true })

    // The chosen day has passed: nothing left over from the old free plan keeps Organization Pro alive.
    await db.query(`update public.entitlement_grants set expires_at = now() - interval '1 minute' where company_id = $1 and expires_at = $2`, [org.companyId, expiresAt])
    await db.query(`update public.account_subscriptions set current_period_ends_at = now() - interval '1 minute' where company_id = $1`, [org.companyId])
    expect(await ownerAccess(org.companyId, org.owner)).toEqual({ publish: false, team: false })
    const [leftover] = await db.query(
      `select count(*)::int as open from public.entitlement_grants
       where company_id = $1 and revoked_at is null and (expires_at is null or expires_at > now()) and source <> 'legacy_migration'`,
      [org.companyId],
    )
    expect(leftover!.open).toBe(0)
    const [plan] = await db.query(
      `select count(*)::int as current from public.account_subscriptions
       where company_id = $1 and status in ('trialing', 'active', 'past_due') and (current_period_ends_at is null or current_period_ends_at > now())`,
      [org.companyId],
    )
    expect(plan!.current).toBe(0)
  }, 120_000)

  it('replaces team grants alone (no plan row) and ends access at the date', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    await teamGrant(org.companyId, 'course.publish')
    await teamGrant(org.companyId, 'organization.team', 10)
    const countsBefore = await billingRows(org.companyId)

    const until = daysFromNow(40)
    const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until, reason: 'Placeholder pilot agreement', replaceFreePlan: true })
    expect(outcome).toMatchObject({ changed: true, kept: [], replacedFreePlan: { plan: false, grants: 2, endsAt: null } })
    expect(await billingRows(org.companyId)).toEqual({ ...countsBefore, subscriptions: 0, grants: countsBefore!.grants + 14 })
    const [event] = await auditEvents(org.companyId, 'entitlement.organization_pro_free_plan_replaced')
    expect(event!.metadata).toMatchObject({ planRowsDated: 0, grantsReplaced: 2, grantsWritten: 14, grantsKept: 0, previousEndsAt: null })

    await db.query(`update public.entitlement_grants set expires_at = now() - interval '1 minute' where company_id = $1 and revoked_at is null`, [org.companyId])
    expect(await ownerAccess(org.companyId, org.owner)).toEqual({ publish: false, team: false })
  }, 120_000)
})

describe('Give Organization Pro: free trials (owner, 29 Dec 2026)', () => {
  /** A no-payment trial exactly as billing/trials.ts startTrial writes it: the plan_trials row and its own access row. */
  async function noPaymentTrial(companyId: string, endsInDays: number) {
    const [trial] = await db.query(
      `insert into public.plan_trials (company_id, plan_code, started_at, ends_at)
       values ($1, 'organization_pro', now() - interval '3 days', now() + make_interval(days => $2::int)) returning id, ends_at`,
      [companyId, endsInDays],
    )
    const trialId = String(trial!.id)
    await db.query(
      `insert into public.account_subscriptions (company_id, plan_code, status, billing_provider, provider_subscription_id, current_period_started_at, current_period_ends_at)
       values ($1, 'organization_pro', 'trialing', 'trial', $2, now() - interval '3 days', $3)`,
      [companyId, `trial_${trialId}`, trial!.ends_at],
    )
    return { trialId, endsAt: new Date(trial!.ends_at as string | Date).toISOString() }
  }

  async function checkout(companyId: string, status: string, extra: { trialUntilDays?: number; ageDays?: number; providerStatus?: string } = {}) {
    const [price] = await db.query(`select id from public.plan_prices where plan_code = 'organization_pro' limit 1`)
    sequence += 1
    const [row] = await db.query(
      `insert into public.subscription_checkouts
         (company_id, plan_code, plan_price_id, billing_interval, amount_minor, provider_environment, provider_subscription_id, status, provider_status, trial_until, created_at, updated_at)
       values ($1, 'organization_pro', $2, 'month', 199900, 'sandbox', $3, $4, $5,
         case when $6::int is null then null else now() + make_interval(days => $6::int) end,
         now() - make_interval(days => $7::int), now() - make_interval(days => $7::int))
       returning id, provider_subscription_id`,
      [companyId, price!.id, `placeholder-trial-mandate-${sequence}`, status, extra.providerStatus ?? null, extra.trialUntilDays ?? null, extra.ageDays ?? 0],
    )
    return { id: String(row!.id), providerSubscriptionId: String(row!.provider_subscription_id) }
  }

  async function snapshot(companyId: string) {
    const [row] = await db.query(
      `select
         (select json_agg(row_to_json(s) order by s.id) from public.account_subscriptions s where s.company_id = $1) as plans,
         (select json_agg(row_to_json(t) order by t.id) from public.plan_trials t where t.company_id = $1) as trials,
         (select json_agg(row_to_json(c) order by c.id) from public.subscription_checkouts c where c.company_id = $1) as checkouts,
         (select json_agg(row_to_json(g) order by g.id) from public.entitlement_grants g where g.company_id = $1) as grants,
         (select count(*)::int from public.audit_events a where a.target_type = 'company' and a.target_id = $2) as audits`,
      [companyId, companyId],
    )
    return row
  }

  const inTx = <T,>(work: (tx: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: never[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) as never[] }) }))

  async function billingPage(companyId: string) {
    const billing = await createSubscriptionRepository({ query: (text, values) => db.query(text, values) }).getSubjectBilling({ kind: 'company', companyId })
    return buildPlanBillingView({ plan: 'organization_pro', billing, prices: [], configured: true })
  }

  async function ownerCanPublish(companyId: string, owner: string) {
    const access = await createAccessRepository({ query: db.query }).getAccessContext(owner)
    return canUseCapability(access, 'course.publish', { companyId })
  }

  it('1, 2, 4: replaces a free trial with no auto-pay after the confirm; the trial stays used; when the date passes access just ends', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    const trial = await noPaymentTrial(org.companyId, 60)
    const countsBefore = await billingRows(org.companyId)
    expect(countsBefore).toMatchObject({ subscriptions: 1, checkouts: 0, payments: 0, trials: 1 })

    // 1. Without the confirm: nothing changes, and the trial's end date is returned for the confirm step.
    const before = await snapshot(org.companyId)
    const until = daysFromNow(90)
    const asked = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until, reason: 'Placeholder pilot agreement' })
    expect(asked).toEqual({
      changed: false,
      reason: 'confirm_replace',
      freePlan: { plan: false, grants: 0, endsAt: null, trialEndsAt: trial.endsAt, trialAutoPayCancelled: false, trialSetupEnded: false, currentEndsAt: trial.endsAt },
      newEndsAt: expect.any(String),
      endsSooner: false,
    })
    expect(await snapshot(org.companyId)).toEqual(before)

    // 1. With the confirm: the trial ends now (its rows are kept) and the dated Organization Pro is given.
    const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until, reason: 'Placeholder pilot agreement', replaceFreePlan: true })
    expect(outcome).toMatchObject({ changed: true, until, replacedFreePlan: { trialEndsAt: trial.endsAt } })
    const expiresAt = (outcome as { expiresAt: string }).expiresAt
    const [trialRow] = await db.query(`select id, ends_at, ended_at, ended_reason, terms, checkout_id from public.plan_trials where company_id = $1`, [org.companyId])
    expect(trialRow).toMatchObject({ id: trial.trialId, ended_reason: 'admin_ended', terms: 'no_payment', checkout_id: null })
    expect(trialRow!.ended_at).not.toBeNull()
    expect(new Date(trialRow!.ends_at as string | Date).getTime()).toBeLessThanOrEqual(Date.now())
    const [trialAccess] = await db.query(`select status, billing_provider, provider_subscription_id, current_period_ends_at from public.account_subscriptions where company_id = $1`, [org.companyId])
    expect(trialAccess).toMatchObject({ status: 'trialing', billing_provider: 'trial', provider_subscription_id: `trial_${trial.trialId}` })
    expect(new Date(trialAccess!.current_period_ends_at as string | Date).getTime()).toBeLessThanOrEqual(Date.now())
    // Nothing was created but the grants: no checkout, subscription, mandate, payment or trial.
    expect(await billingRows(org.companyId)).toEqual({ ...countsBefore, grants: 14 })
    const [event] = await auditEvents(org.companyId, 'entitlement.organization_pro_free_plan_replaced')
    expect(event!.metadata).toEqual({
      until,
      previousEndsAt: trial.endsAt,
      newEndsAt: expiresAt,
      planRowsDated: 0,
      trialsEnded: 1,
      grantsReplaced: 0,
      grantsWritten: 14,
      grantsKept: 0,
      source: 'admin',
      reason: 'Placeholder pilot agreement',
    })
    expect(await ownerCanPublish(org.companyId, org.owner)).toBe(true)

    // 2. The organization has used its one free trial: the real start path refuses another, and no trial is offered.
    const refusal = await inTx((tx) => startTrial(createSqlBillingStore(tx as never), {
      subject: { kind: 'company', companyId: org.companyId },
      actor: { type: 'member', profileId: org.owner },
      now: new Date(),
    })).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(TrialNotAvailableError)
    expect((refusal as TrialNotAvailableError).code).toBe('already_used')
    const usedTrial = await inTx((tx) => createSqlBillingStore(tx as never).getTrial({ kind: 'company', companyId: org.companyId }))
    const settings = { earlyAccessProfileIds: [], earlyAccessCompanyIds: [], testTrialDays: null, trialsOutsideIndia: false }
    // The auto-pay trial (from 1 Jan 2027) is refused too.
    expect(trialOffer({ subject: { kind: 'company', companyId: org.companyId }, now: new Date('2027-03-01T00:00:00.000Z'), settings, outsideIndia: false, trial: usedTrial, currentAccess: null }))
      .toEqual({ kind: 'none', reason: 'already_used' })
    expect(await billingRows(org.companyId)).toEqual({ ...countsBefore, grants: 14 })

    // 4. The chosen day has passed: access simply ends. Nothing is charged and no auto-pay starts.
    await db.query(`update public.entitlement_grants set expires_at = now() - interval '1 minute' where company_id = $1 and revoked_at is null`, [org.companyId])
    expect(await ownerCanPublish(org.companyId, org.owner)).toBe(false)
    const [left] = await db.query(
      `select
         (select count(*)::int from public.account_subscriptions where company_id = $1 and status in ('trialing', 'active', 'past_due')
            and (current_period_ends_at is null or current_period_ends_at > now())) as current_plans,
         (select count(*)::int from public.plan_trials where company_id = $1 and ended_at is null) as live_trials`,
      [org.companyId],
    )
    expect(left).toEqual({ current_plans: 0, live_trials: 0 })
    expect(await billingRows(org.companyId)).toMatchObject({ subscriptions: 1, checkouts: 0, payments: 0, trials: 1 })
    // The billing page: the free plan, the company can choose a paid plan itself, nothing pending, no trial offered.
    const page = await billingPage(org.companyId)
    expect(page).toMatchObject({ state: 'free', pending: null, actions: { choosePlan: true, chooseStartsOn: null } })
    expect(page.trial.canStart).toBe(false)
  }, 120_000)

  it('3: changes nothing for a trial with auto-pay, also one still waiting for bank approval, with or without the confirm', async () => {
    const admin = await createAdministrator(db.query)

    // A running auto-pay trial: an approved mandate, its plan_trials row and the mandate's own access row.
    const running = await organization()
    const mandate = await checkout(running.companyId, 'active', { trialUntilDays: 20 })
    await db.query(
      `insert into public.plan_trials (company_id, plan_code, started_at, ends_at, terms, checkout_id)
       values ($1, 'organization_pro', now() - interval '3 days', now() + interval '20 days', 'mandate', $2)`,
      [running.companyId, mandate.id],
    )
    await db.query(
      `insert into public.account_subscriptions (company_id, plan_code, status, billing_provider, provider_subscription_id, current_period_ends_at)
       values ($1, 'organization_pro', 'active', 'cashfree', $2, now() + interval '20 days')`,
      [running.companyId, mandate.providerSubscriptionId],
    )
    // An auto-pay trial whose mandate is waiting for bank approval (no plan_trials row until it is approved).
    const waiting = await organization()
    await checkout(waiting.companyId, 'pending_approval', { trialUntilDays: 31 })
    // A no-payment trial whose organization chose a plan: a mandate being set up in the last 7 days (an older one is
    // asked about at Cashfree: see part B below).
    const trialWithPlan = await organization()
    await noPaymentTrial(trialWithPlan.companyId, 30)
    await checkout(trialWithPlan.companyId, 'pending_approval', { ageDays: 6 })
    // A no-payment trial next to a replaced mandate that may still charge.
    const trialWithReplaced = await organization()
    await noPaymentTrial(trialWithReplaced.companyId, 30)
    await checkout(trialWithReplaced.companyId, 'replaced', { providerStatus: 'ACTIVE', ageDays: 5 })

    for (const org of [running, waiting, trialWithPlan, trialWithReplaced]) {
      const before = await snapshot(org.companyId)
      for (const replaceFreePlan of [undefined, true]) {
        await expect(membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(30), reason: 'Placeholder pilot agreement', replaceFreePlan }))
          .resolves.toEqual({ changed: false, reason: 'trial_auto_pay' })
      }
      expect(await snapshot(org.companyId)).toEqual(before)
    }
  }, 120_000)

  /**
   * Owner, 30 Dec: an auto-pay trial whose auto-pay was cancelled. The mandate's own access row runs to the free-until
   * date with cancel at period end (as after "turn off auto-pay"). Cashfree is never called here: the read-only check is
   * passed in.
   */
  async function cancelledAutoPayTrial(companyId: string, options: { checkoutStatus?: string } = {}) {
    const mandate = await checkout(companyId, options.checkoutStatus ?? 'cancelled', { trialUntilDays: 20 })
    const [trial] = await db.query(
      `insert into public.plan_trials (company_id, plan_code, started_at, ends_at, terms, checkout_id)
       values ($1, 'organization_pro', now() - interval '3 days', now() + interval '20 days', 'mandate', $2) returning id, ends_at`,
      [companyId, mandate.id],
    )
    const [access] = await db.query(
      `insert into public.account_subscriptions (company_id, plan_code, status, billing_provider, provider_subscription_id, current_period_ends_at, cancel_at_period_end)
       values ($1, 'organization_pro', 'active', 'cashfree', $2, $3, true) returning id`,
      [companyId, mandate.providerSubscriptionId, trial!.ends_at],
    )
    return { trialId: String(trial!.id), endsAt: new Date(trial!.ends_at as string | Date).toISOString(), accessId: String(access!.id), checkoutId: mandate.id }
  }

  /** A mocked read-only check: a bare status is about a cancelled auto-pay; an object says the kind and expiry too. */
  type Answer = AutoPayStatus | Partial<AutoPayCheckResult> & { status: AutoPayStatus }
  const checker = (...answers: Answer[]) => {
    const calls: Array<Array<{ providerSubscriptionId: string; environment: string; kind: AutoPaySetupKind }>> = []
    let index = 0
    const check: AutoPayStatusCheck = async (setups) => {
      calls.push(setups)
      const answer = answers[Math.min(index, answers.length - 1)]!
      index += 1
      return typeof answer === 'string' ? { status: answer, kind: 'cancelled', expiresAt: null } : { kind: 'cancelled', expiresAt: null, ...answer }
    }
    return { check, calls }
  }

  it('A: replaces a trial whose auto-pay was cancelled once Cashfree shows nothing waiting, checking at both steps; the trial stays used', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    const trial = await cancelledAutoPayTrial(org.companyId)
    const countsBefore = await billingRows(org.companyId)
    const before = await snapshot(org.companyId)
    const until = daysFromNow(40)
    const cashfree = checker('clear', 'clear')

    const asked = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until, reason: 'Placeholder pilot agreement' }, { checkAutoPayStatus: cashfree.check })
    expect(asked).toMatchObject({
      changed: false,
      reason: 'confirm_replace',
      freePlan: { plan: false, grants: 0, trialEndsAt: trial.endsAt, trialAutoPayCancelled: true, currentEndsAt: trial.endsAt },
      endsSooner: false,
    })
    expect(await snapshot(org.companyId)).toEqual(before)
    expect(cashfree.calls).toHaveLength(1)
    expect(cashfree.calls[0]).toEqual([{ providerSubscriptionId: expect.any(String), environment: 'sandbox', kind: 'cancelled' }])

    const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until, reason: 'Placeholder pilot agreement', replaceFreePlan: true }, { checkAutoPayStatus: cashfree.check })
    expect(outcome).toMatchObject({ changed: true, replacedFreePlan: { trialAutoPayCancelled: true } })
    // Checked again inside the confirmed request.
    expect(cashfree.calls).toHaveLength(2)

    const [trialRow] = await db.query(`select ended_reason, ended_at, terms, checkout_id from public.plan_trials where company_id = $1`, [org.companyId])
    expect(trialRow).toMatchObject({ ended_reason: 'admin_ended', terms: 'mandate', checkout_id: trial.checkoutId })
    expect(trialRow!.ended_at).not.toBeNull()
    // The mandate's own access row ends now; its status and payment fields are unchanged.
    const [access] = await db.query(`select id, status, billing_provider, cancel_at_period_end, current_period_ends_at from public.account_subscriptions where company_id = $1`, [org.companyId])
    expect(access).toMatchObject({ id: trial.accessId, status: 'active', billing_provider: 'cashfree', cancel_at_period_end: true })
    expect(new Date(access!.current_period_ends_at as string | Date).getTime()).toBeLessThanOrEqual(Date.now())
    const [mandate] = await db.query(`select status from public.subscription_checkouts where id = $1`, [trial.checkoutId])
    expect(mandate!.status).toBe('cancelled')
    expect(await billingRows(org.companyId)).toEqual({ ...countsBefore, grants: 14 })
    expect(await ownerCanPublish(org.companyId, org.owner)).toBe(true)

    // The organization has used its one free trial.
    const refusal = await inTx((tx) => startTrial(createSqlBillingStore(tx as never), {
      subject: { kind: 'company', companyId: org.companyId },
      actor: { type: 'member', profileId: org.owner },
      now: new Date(),
    })).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(TrialNotAvailableError)
    expect((refusal as TrialNotAvailableError).code).toBe('already_used')

    // After the date: access just ends, nothing charged, no auto-pay.
    await db.query(`update public.entitlement_grants set expires_at = now() - interval '1 minute' where company_id = $1 and revoked_at is null`, [org.companyId])
    expect(await ownerCanPublish(org.companyId, org.owner)).toBe(false)
    expect(await billingRows(org.companyId)).toMatchObject({ checkouts: 1, payments: 0, trials: 1 })
  }, 120_000)

  it('A: changes nothing when Cashfree shows a payment waiting, cannot be checked, or the answer changes before the confirm', async () => {
    const admin = await createAdministrator(db.query)
    const cases = [
      { label: 'payment waiting', answers: ['waiting'] as const, first: { reason: 'auto_pay_payment_waiting', setup: 'cancelled' } },
      { label: 'cashfree error', answers: ['unknown'] as const, first: { reason: 'auto_pay_unchecked', setup: 'cancelled' } },
      { label: 'a charge went through', answers: ['paid'] as const, first: { reason: 'paid_plan' } },
    ]
    for (const entry of cases) {
      const org = await organization()
      await cancelledAutoPayTrial(org.companyId)
      const before = await snapshot(org.companyId)
      const cashfree = checker(...entry.answers)
      for (const replaceFreePlan of [undefined, true]) {
        const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan }, { checkAutoPayStatus: cashfree.check })
        expect(outcome, entry.label).toEqual({ changed: false, ...entry.first })
      }
      expect(await snapshot(org.companyId), entry.label).toEqual(before)
    }

    // Without a check at all: never replaced (safe side).
    const unchecked = await organization()
    await cancelledAutoPayTrial(unchecked.companyId)
    await expect(membership().grantOrganizationProUntil(admin, { companyId: unchecked.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan: true }))
      .resolves.toEqual({ changed: false, reason: 'auto_pay_unchecked', setup: 'cancelled' })

    // Clear when the confirm is shown, a payment waiting by the time the admin confirms: nothing changes.
    const raced = await organization()
    await cancelledAutoPayTrial(raced.companyId)
    const before = await snapshot(raced.companyId)
    const cashfree = checker('clear', 'waiting')
    await expect(membership().grantOrganizationProUntil(admin, { companyId: raced.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement' }, { checkAutoPayStatus: cashfree.check }))
      .resolves.toMatchObject({ reason: 'confirm_replace', freePlan: { trialAutoPayCancelled: true } })
    await expect(membership().grantOrganizationProUntil(admin, { companyId: raced.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan: true }, { checkAutoPayStatus: cashfree.check }))
      .resolves.toEqual({ changed: false, reason: 'auto_pay_payment_waiting', setup: 'cancelled' })
    expect(cashfree.calls).toHaveLength(2)
    expect(await snapshot(raced.companyId)).toEqual(before)
  }, 120_000)

  it('A: our own records win before Cashfree is asked: a pending payment blocks, a charge taken is paying', async () => {
    const admin = await createAdministrator(db.query)
    for (const [status, type, outcome] of [['pending', 'CHARGE', { reason: 'auto_pay_payment_waiting', setup: 'cancelled' }], ['success', 'CHARGE', { reason: 'paid_plan' }]] as const) {
      const org = await organization()
      const trial = await cancelledAutoPayTrial(org.companyId)
      sequence += 1
      await db.query(
        `insert into public.subscription_payments (checkout_id, company_id, provider, provider_payment_id, payment_type, amount_minor, currency, status, scheduled_for)
         values ($1, $2, 'cashfree', $3, $4, 199900, 'INR', $5, now() + interval '20 days')`,
        [trial.checkoutId, org.companyId, `placeholder-payment-${sequence}`, type, status],
      )
      const before = await snapshot(org.companyId)
      const cashfree = checker('clear')
      await expect(membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan: true }, { checkAutoPayStatus: cashfree.check }))
        .resolves.toEqual({ changed: false, ...outcome })
      expect(cashfree.calls).toHaveLength(0)
      expect(await snapshot(org.companyId)).toEqual(before)
    }
  }, 120_000)

  it('A: a no-payment trial with a plan mandate set up during it and cancelled is checked with Cashfree too', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    await noPaymentTrial(org.companyId, 30)
    await checkout(org.companyId, 'cancelled')
    const waiting = checker('waiting')
    await expect(membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement' }, { checkAutoPayStatus: waiting.check }))
      .resolves.toEqual({ changed: false, reason: 'auto_pay_payment_waiting', setup: 'cancelled' })
    const clear = checker('clear')
    await expect(membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement' }, { checkAutoPayStatus: clear.check }))
      .resolves.toMatchObject({ reason: 'confirm_replace', freePlan: { trialAutoPayCancelled: true } })
  }, 120_000)

  it('A: an auto-pay trial whose mandate is still live is not a cancelled one: blocked with the auto-pay message, Cashfree not asked', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    await cancelledAutoPayTrial(org.companyId, { checkoutStatus: 'paused' })
    const cashfree = checker('clear')
    await expect(membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan: true }, { checkAutoPayStatus: cashfree.check }))
      .resolves.toEqual({ changed: false, reason: 'trial_auto_pay' })
    expect(cashfree.calls).toHaveLength(0)
  }, 120_000)

  /**
   * Owner, 30 Dec (part B): a running trial with an auto-pay setup that was started and never finished. Up to 7 days
   * old it counts as live; older, Cashfree is asked (mocked here) at both steps.
   */
  async function trialWithUnfinishedSetup(companyId: string, status: 'created' | 'pending_approval', ageDays: number) {
    const trial = await noPaymentTrial(companyId, 30)
    const setup = await checkout(companyId, status, { ageDays })
    return { ...trial, setupId: setup.id }
  }

  it('B: replaces a trial whose unfinished auto-pay setup Cashfree shows has ended with nothing waiting; the trial stays used', async () => {
    const admin = await createAdministrator(db.query)
    for (const status of ['created', 'pending_approval'] as const) {
      const org = await organization()
      const trial = await trialWithUnfinishedSetup(org.companyId, status, 10)
      const countsBefore = await billingRows(org.companyId)
      const before = await snapshot(org.companyId)
      const until = daysFromNow(40)
      const cashfree = checker({ status: 'clear', kind: 'unfinished' }, { status: 'clear', kind: 'unfinished' })

      const asked = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until, reason: 'Placeholder pilot agreement' }, { checkAutoPayStatus: cashfree.check })
      expect(asked, status).toMatchObject({
        changed: false,
        reason: 'confirm_replace',
        freePlan: { trialEndsAt: trial.endsAt, trialAutoPayCancelled: false, trialSetupEnded: true, currentEndsAt: trial.endsAt },
      })
      expect(await snapshot(org.companyId), status).toEqual(before)
      expect(cashfree.calls, status).toEqual([[{ providerSubscriptionId: expect.any(String), environment: 'sandbox', kind: 'unfinished' }]])

      const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until, reason: 'Placeholder pilot agreement', replaceFreePlan: true }, { checkAutoPayStatus: cashfree.check })
      expect(outcome, status).toMatchObject({ changed: true, replacedFreePlan: { trialSetupEnded: true } })
      // Checked again inside the confirmed request.
      expect(cashfree.calls, status).toHaveLength(2)

      const [trialRow] = await db.query(`select ended_reason, ended_at from public.plan_trials where company_id = $1`, [org.companyId])
      expect(trialRow, status).toMatchObject({ ended_reason: 'admin_ended' })
      expect(trialRow!.ended_at, status).not.toBeNull()
      // The unfinished setup itself is not touched: our records follow Cashfree on their own.
      const [setup] = await db.query(`select status from public.subscription_checkouts where id = $1`, [trial.setupId])
      expect(setup!.status, status).toBe(status)
      expect(await billingRows(org.companyId), status).toEqual({ ...countsBefore, grants: 14 })
      expect(await ownerCanPublish(org.companyId, org.owner), status).toBe(true)

      // The organization has used its one free trial.
      const refusal = await inTx((tx) => startTrial(createSqlBillingStore(tx as never), {
        subject: { kind: 'company', companyId: org.companyId },
        actor: { type: 'member', profileId: org.owner },
        now: new Date(),
      })).catch((error: unknown) => error)
      expect(refusal, status).toBeInstanceOf(TrialNotAvailableError)
      expect((refusal as TrialNotAvailableError).code, status).toBe('already_used')
    }
  }, 120_000)

  it('B: changes nothing while Cashfree shows the setup still waiting (with or without its expiry), or gives no clear answer', async () => {
    const admin = await createAdministrator(db.query)
    const cases = [
      { label: 'waiting, with expiry', answer: { status: 'pending_setup', kind: 'unfinished', expiresAt: '2099-01-05T10:00:00.000Z' }, outcome: { reason: 'auto_pay_setup_pending', expiresAt: '2099-01-05T10:00:00.000Z' } },
      { label: 'waiting, no expiry', answer: { status: 'pending_setup', kind: 'unfinished', expiresAt: null }, outcome: { reason: 'auto_pay_setup_pending', expiresAt: null } },
      { label: 'no clear answer', answer: { status: 'unknown', kind: 'unfinished' }, outcome: { reason: 'auto_pay_unchecked', setup: 'unfinished' } },
      { label: 'payment waiting', answer: { status: 'waiting', kind: 'unfinished' }, outcome: { reason: 'auto_pay_payment_waiting', setup: 'unfinished' } },
      { label: 'a charge went through', answer: { status: 'paid', kind: 'unfinished' }, outcome: { reason: 'paid_plan' } },
    ] as const
    for (const entry of cases) {
      const org = await organization()
      await trialWithUnfinishedSetup(org.companyId, 'pending_approval', 10)
      const before = await snapshot(org.companyId)
      const cashfree = checker(entry.answer)
      for (const replaceFreePlan of [undefined, true]) {
        const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan }, { checkAutoPayStatus: cashfree.check })
        expect(outcome, entry.label).toEqual({ changed: false, ...entry.outcome })
      }
      expect(cashfree.calls, entry.label).toHaveLength(2)
      expect(await snapshot(org.companyId), entry.label).toEqual(before)
    }

    // Without a check at all: never replaced (safe side).
    const unchecked = await organization()
    await trialWithUnfinishedSetup(unchecked.companyId, 'created', 10)
    await expect(membership().grantOrganizationProUntil(admin, { companyId: unchecked.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan: true }))
      .resolves.toEqual({ changed: false, reason: 'auto_pay_unchecked', setup: 'unfinished' })

    // An auto-pay trial set up more than 7 days ago and never approved (no trial row yet): Cashfree is asked too.
    const trialSetup = await organization()
    await checkout(trialSetup.companyId, 'pending_approval', { trialUntilDays: 20, ageDays: 10 })
    const asked = checker({ status: 'pending_setup', kind: 'unfinished' })
    await expect(membership().grantOrganizationProUntil(admin, { companyId: trialSetup.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement' }, { checkAutoPayStatus: asked.check }))
      .resolves.toEqual({ changed: false, reason: 'auto_pay_setup_pending', expiresAt: null })
    expect(asked.calls).toEqual([[{ providerSubscriptionId: expect.any(String), environment: 'sandbox', kind: 'unfinished' }]])
  }, 120_000)

  it('B: a setup 7 days old or less still counts as live: the auto-pay block, Cashfree not asked', async () => {
    const admin = await createAdministrator(db.query)
    for (const [status, ageDays] of [['created', 0], ['pending_approval', 6]] as const) {
      const org = await organization()
      await trialWithUnfinishedSetup(org.companyId, status, ageDays)
      const before = await snapshot(org.companyId)
      const cashfree = checker({ status: 'clear', kind: 'unfinished' })
      for (const replaceFreePlan of [undefined, true]) {
        await expect(membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan }, { checkAutoPayStatus: cashfree.check }))
          .resolves.toEqual({ changed: false, reason: 'trial_auto_pay' })
      }
      expect(cashfree.calls, status).toHaveLength(0)
      expect(await snapshot(org.companyId), status).toEqual(before)
    }
    // An auto-pay trial being set up in the last 7 days: the same.
    const trialSetup = await organization()
    await checkout(trialSetup.companyId, 'created', { trialUntilDays: 20, ageDays: 3 })
    const cashfree = checker({ status: 'clear', kind: 'unfinished' })
    await expect(membership().grantOrganizationProUntil(admin, { companyId: trialSetup.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan: true }, { checkAutoPayStatus: cashfree.check }))
      .resolves.toEqual({ changed: false, reason: 'trial_auto_pay' })
    expect(cashfree.calls).toHaveLength(0)
  }, 120_000)

  it('B: ended when the confirm is shown, still waiting (or unclear) by the time the admin confirms: nothing changes', async () => {
    const admin = await createAdministrator(db.query)
    for (const second of [{ status: 'pending_setup', kind: 'unfinished', expiresAt: '2099-01-05T10:00:00.000Z' }, { status: 'unknown', kind: 'unfinished' }] as const) {
      const org = await organization()
      await trialWithUnfinishedSetup(org.companyId, 'pending_approval', 10)
      const before = await snapshot(org.companyId)
      const cashfree = checker({ status: 'clear', kind: 'unfinished' }, second)
      await expect(membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement' }, { checkAutoPayStatus: cashfree.check }))
        .resolves.toMatchObject({ reason: 'confirm_replace', freePlan: { trialSetupEnded: true } })
      const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan: true }, { checkAutoPayStatus: cashfree.check })
      expect(outcome, second.status).toMatchObject({ changed: false, reason: second.status === 'unknown' ? 'auto_pay_unchecked' : 'auto_pay_setup_pending' })
      expect(cashfree.calls, second.status).toHaveLength(2)
      expect(await snapshot(org.companyId), second.status).toEqual(before)
    }
  }, 120_000)

  it('B: our own records win before Cashfree is asked: a pending payment blocks, a charge taken is paying', async () => {
    const admin = await createAdministrator(db.query)
    for (const [status, outcome] of [['pending', { reason: 'auto_pay_payment_waiting', setup: 'unfinished' }], ['success', { reason: 'paid_plan' }]] as const) {
      const org = await organization()
      const trial = await trialWithUnfinishedSetup(org.companyId, 'pending_approval', 10)
      sequence += 1
      await db.query(
        `insert into public.subscription_payments (checkout_id, company_id, provider, provider_payment_id, payment_type, amount_minor, currency, status, scheduled_for)
         values ($1, $2, 'cashfree', $3, 'CHARGE', 199900, 'INR', $4, now() + interval '20 days')`,
        [trial.setupId, org.companyId, `placeholder-payment-${sequence}`, status],
      )
      const before = await snapshot(org.companyId)
      const cashfree = checker({ status: 'clear', kind: 'unfinished' })
      await expect(membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(40), reason: 'Placeholder pilot agreement', replaceFreePlan: true }, { checkAutoPayStatus: cashfree.check }))
        .resolves.toEqual({ changed: false, ...outcome })
      expect(cashfree.calls).toHaveLength(0)
      expect(await snapshot(org.companyId)).toEqual(before)
    }
  }, 120_000)

  it('5: says when the new end date is earlier than the trial it replaces, and still replaces it after the confirm', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    const trial = await noPaymentTrial(org.companyId, 60)

    const sooner = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(20), reason: 'Placeholder pilot agreement' })
    expect(sooner).toMatchObject({ changed: false, reason: 'confirm_replace', endsSooner: true, freePlan: { currentEndsAt: trial.endsAt } })
    expect(Date.parse((sooner as { newEndsAt: string }).newEndsAt)).toBeLessThan(Date.parse(trial.endsAt))
    const later = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(61), reason: 'Placeholder pilot agreement' })
    expect(later).toMatchObject({ changed: false, reason: 'confirm_replace', endsSooner: false })

    const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(20), reason: 'Placeholder pilot agreement', replaceFreePlan: true })
    expect(outcome).toMatchObject({ changed: true })
    const [trialRow] = await db.query(`select ended_reason from public.plan_trials where company_id = $1`, [org.companyId])
    expect(trialRow!.ended_reason).toBe('admin_ended')
  }, 120_000)

  it('replaces a free trial and a team grant together, as one event', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    const trial = await noPaymentTrial(org.companyId, 40)
    await db.query(`insert into public.entitlement_grants (company_id, capability, source, reason) values ($1, 'analytics.view', 'admin', 'Placeholder team grant')`, [org.companyId])

    const asked = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(20), reason: 'Placeholder pilot agreement' })
    // The team grant has no end, so there is no earlier-date warning.
    expect(asked).toMatchObject({ reason: 'confirm_replace', endsSooner: false, freePlan: { plan: false, grants: 1, endsAt: null, trialEndsAt: trial.endsAt, currentEndsAt: null } })
    await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(20), reason: 'Placeholder pilot agreement', replaceFreePlan: true })
    const events = await auditEvents(org.companyId, 'entitlement.organization_pro_free_plan_replaced')
    expect(events).toHaveLength(1)
    expect(events[0]!.metadata).toMatchObject({ trialsEnded: 1, grantsReplaced: 1, grantsWritten: 14, previousEndsAt: null })
    expect(await billingRows(org.companyId)).toMatchObject({ subscriptions: 1, checkouts: 0, payments: 0, trials: 1 })
  }, 120_000)
})

describe('the active course limit on publish', () => {
  async function submittedCourse(org: { companyId: string; owner: string }, status = 'submitted') {
    const trainer = await createActiveMentor(db.query)
    const course = await createPublishedCourse(db.query, trainer)
    await db.query(
      `update public.learning_courses set company_id = $2, mentor_id = null, created_by_user_id = $3, status = $4,
         published_at = case when $4 = 'published' then now() end
       where id = $1`,
      [course.courseId, org.companyId, org.owner, status],
    )
    return course.courseId
  }

  async function withLimit(limit: number) {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    await privateAdmin().switchOn(admin, org.companyId, limits({ activeCourseLimit: limit }))
    return { admin, org }
  }

  it('refuses approving a new course at the limit with the plain message, and never unpublishes anything', async () => {
    const { admin, org } = await withLimit(2)
    const first = await submittedCourse(org, 'published')
    const second = await submittedCourse(org, 'published')
    const third = await submittedCourse(org)

    const refusal = await learningAdmin().reviewCourse(admin, third, 'approved', null).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(ActiveCourseLimitError)
    expect((refusal as ActiveCourseLimitError).userMessage).toBe(
      'Your organization has 2 published courses, its limit. Archive a course or ask Sea N Shore to raise the limit.',
    )
    const statuses = await db.query(`select id, status from public.learning_courses where id = any($1::uuid[])`, [[first, second, third]])
    expect(Object.fromEntries(statuses.map((row) => [row.id, row.status]))).toEqual({ [first]: 'published', [second]: 'published', [third]: 'submitted' })

    // Archived courses don't count: archiving one makes room.
    await learningAdmin().reviewCourse(admin, first, 'archived', null)
    await expect(learningAdmin().reviewCourse(admin, third, 'approved', null)).resolves.toMatchObject({ status: 'published' })
    // Unarchiving is a new publish too.
    await expect(learningAdmin().reviewCourse(admin, first, 'published', null)).rejects.toBeInstanceOf(ActiveCourseLimitError)
  }, 120_000)

  it('lets the reviewer send a course back or archive one at the limit, and leaves organizations without private training alone', async () => {
    const { admin, org } = await withLimit(1)
    await submittedCourse(org, 'published')
    const waiting = await submittedCourse(org)
    await expect(learningAdmin().reviewCourse(admin, waiting, 'changes_requested', 'Placeholder note')).resolves.toMatchObject({ status: 'changes_requested' })

    const plain = await organization()
    await submittedCourse(plain, 'published')
    const another = await submittedCourse(plain)
    await expect(learningAdmin().reviewCourse(admin, another, 'approved', null)).resolves.toMatchObject({ status: 'published' })
  }, 120_000)

  it('does not limit an organization whose private training has ended', async () => {
    const { admin, org } = await withLimit(1)
    await db.query(`update public.company_private_training set ends_at = now() - interval '1 day' where company_id = $1`, [org.companyId])
    await submittedCourse(org, 'published')
    const another = await submittedCourse(org)
    await expect(learningAdmin().reviewCourse(admin, another, 'approved', null)).resolves.toMatchObject({ status: 'published' })
  }, 120_000)

  it('treats a course that is already published as no new course', async () => {
    const { org } = await withLimit(1)
    const live = await submittedCourse(org, 'published')
    await submittedCourse(org, 'published')
    await db.transaction(async (tx) => {
      await expect(assertActiveCourseRoom(tx, live)).resolves.toBeUndefined()
    })
  }, 120_000)
})
