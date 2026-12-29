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
    }
  }, 120_000)

  it('keeps a grant without an end, and replaces one that ended', async () => {
    const admin = await createAdministrator(db.query)
    const org = await organization()
    await db.query(
      `insert into public.entitlement_grants (company_id, capability, source, reason) values ($1, 'job.publish', 'admin', 'Placeholder older grant')`,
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
