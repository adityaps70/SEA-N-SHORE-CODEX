// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

vi.mock('@/lib/db/client', async () => (await import('./test-app')).databaseModule)

import { APPLY_COPY } from './wording'
import { loadApplyStep } from './apply-step'
import { billingWorld } from './test-billing'
import { testApp } from './test-app'
import { opportunitiesWorld } from './test-fixtures'
import { hasPaidYearlyPlan } from './yearly-plan'

/** Which plans count as "paid yearly", driven through the real billing ledger against the real schema. */
const DAY = 24 * 60 * 60 * 1000
const inDays = (days: number) => new Date(Date.now() + days * DAY)
const { steps } = APPLY_COPY

let db: TestDatabase
let world: ReturnType<typeof opportunitiesWorld>
let billing: ReturnType<typeof billingWorld>
let sequence = 0
const member = () => world.profile(`Plan member ${sequence += 1}`)
const personal = (profileId: string) => ({ kind: 'profile', profileId }) as const

beforeAll(async () => {
  db = await createTestDatabase()
  testApp.use(db)
  world = opportunitiesWorld(db)
  billing = billingWorld(db)
}, 120_000)
afterAll(async () => { await db.close() })

describe('a paid yearly plan', () => {
  it('counts from the first yearly payment, not from the approval', async () => {
    const id = await member()
    expect(await hasPaidYearlyPlan(id)).toBe(false)
    expect((await loadApplyStep(id)).link).toBe('Get the yearly plan')
    const mandate = await billing.approve(personal(id), 'year')
    expect(await hasPaidYearlyPlan(id)).toBe(false)
    expect((await loadApplyStep(id)).text).toContain('Your yearly auto-pay is set up.')
    await billing.charge(mandate)
    expect(await hasPaidYearlyPlan(id)).toBe(true)
  })

  it('does not count a monthly plan, nor its switch to yearly until the yearly payment is taken', async () => {
    const id = await member()
    await billing.pay(id, 'month')
    expect(await hasPaidYearlyPlan(id)).toBe(false)
    expect(await loadApplyStep(id)).toEqual(steps.monthly)
    const yearly = await billing.approve(personal(id), 'year', { startsAt: inDays(30) })
    expect(await hasPaidYearlyPlan(id)).toBe(false)
    expect((await loadApplyStep(id)).text).toMatch(/^Your yearly auto-pay is set up\. .* due on \d/)
    await billing.charge(yearly, { at: inDays(30) })
    expect(await hasPaidYearlyPlan(id)).toBe(true)
  })

  it('does not count a free trial of either kind, whatever is chosen for after it', async () => {
    const old = await member()
    await billing.freeTrial(old)
    expect(await hasPaidYearlyPlan(old)).toBe(false)
    expect(await loadApplyStep(old)).toEqual(steps.choose)
    for (const interval of ['month', 'year'] as const) {
      const id = await member()
      await billing.approve(personal(id), interval, { trialUntil: inDays(30) })
      expect(await hasPaidYearlyPlan(id)).toBe(false)
      expect((await loadApplyStep(id)).text).toContain(interval === 'month' ? 'You are on the free trial.' : 'Your yearly auto-pay is set up.')
    }
  })

  it('does not count a plan given by the team', async () => {
    const id = await member()
    await world.query(`insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider) values ($1, 'creator_pro', 'active', 'manual')`, [id])
    expect(await hasPaidYearlyPlan(id)).toBe(false)
    expect(await loadApplyStep(id)).toEqual(steps.other)
  })

  it('never counts Organization Pro, not even paid yearly, for its owner', async () => {
    const org = await world.organization()
    const mandate = await billing.approve({ kind: 'company', companyId: org.id }, 'year')
    await billing.charge(mandate)
    expect(await hasPaidYearlyPlan(org.owner)).toBe(false)
  })

  it('lasts for the year that was paid, also with auto-renew off, and ends when the plan is stopped', async () => {
    const id = await member()
    const mandate = await billing.pay(id, 'year')
    await billing.cancel(mandate)
    expect(await hasPaidYearlyPlan(id)).toBe(true)

    const stopped = await member()
    await billing.cancel(await billing.pay(stopped, 'year'), { endNow: true })
    expect(await hasPaidYearlyPlan(stopped)).toBe(false)
    // A new monthly plan does not bring the stopped year back.
    await billing.pay(stopped, 'month')
    expect(await hasPaidYearlyPlan(stopped)).toBe(false)
  })

  it('bridges the renewal day while the payment is on its way, not once it has failed or auto-renew is off', async () => {
    const yearAgo = new Date()
    yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1)
    const boughtAt = new Date(yearAgo.getTime() - DAY)
    const renewing = await member()
    const mandate = await billing.pay(renewing, 'year', boughtAt)
    expect(await hasPaidYearlyPlan(renewing)).toBe(true)
    await billing.charge(mandate, { status: 'FAILED' })
    expect(await hasPaidYearlyPlan(renewing)).toBe(false)
    await billing.charge(mandate)
    expect(await hasPaidYearlyPlan(renewing)).toBe(true)

    const lapsed = await member()
    await billing.pay(lapsed, 'year', new Date(boughtAt.getTime() - 5 * DAY))
    expect(await hasPaidYearlyPlan(lapsed)).toBe(false)
  })

  it('ignores a payment that was taken twice and is kept for a refund', async () => {
    const id = await member()
    await billing.pay(id, 'year')
    await world.query(`update public.subscription_payments set raw_status = 'DUPLICATE_CYCLE' where profile_id = $1`, [id])
    expect(await hasPaidYearlyPlan(id)).toBe(false)
  })
})
