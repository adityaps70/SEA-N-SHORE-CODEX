import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createAccessRepository } from '@/features/access/repository'
import { canUseCapability } from '@/features/access/policy'
import { createAdminMembershipRepository } from '@/features/admin/membership-repository'
import { planVisibleSql } from '@/features/billing/plan-visibility'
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
    // A team-given plan row next to a running free trial: the trial is the organization's own, so nothing changes.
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

    const expected = [
      [withPlan, { plan: true, grants: 0, endsAt: null }],
      [withGrants, { plan: false, grants: 2, endsAt: null }],
      [dated, { plan: true, grants: 1, endsAt: expect.any(String) }],
    ] as const
    for (const [org, freePlan] of expected) {
      const before = await state(org.companyId)
      const counts = await billingRows(org.companyId)
      for (const replaceFreePlan of [undefined, false]) {
        const outcome = await membership().grantOrganizationProUntil(admin, { companyId: org.companyId, until: daysFromNow(30), reason: 'Placeholder pilot agreement', replaceFreePlan })
        expect(outcome).toEqual({ changed: false, reason: 'confirm_replace', freePlan })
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
