// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

vi.mock('@/lib/db/client', async () => (await import('./test-app')).databaseModule)

import { APPLY_COPY } from './wording'
import { loadApplyStep } from './apply-step'
import { billingWorld } from './test-billing'
import { testApp } from './test-app'
import { opportunitiesWorld } from './test-fixtures'
import { loadYearlyPlan } from './yearly-plan'

/** Which plans let a member apply, driven through the real billing ledger against the real schema. */
const DAY = 24 * 60 * 60 * 1000
const inDays = (days: number) => new Date(Date.now() + days * DAY)
const { steps } = APPLY_COPY

let db: TestDatabase
let world: ReturnType<typeof opportunitiesWorld>
let billing: ReturnType<typeof billingWorld>
let sequence = 0
const hasPaidYearlyPlan = async (id: string) => (await loadYearlyPlan(id)).paid
/** Either way: what access.ts asks. */
const mayApply = async (id: string) => { const yearly = await loadYearlyPlan(id); return yearly.paid || yearly.approvedFromMonthly }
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
    expect(await mayApply(id)).toBe(false)
    expect((await loadApplyStep(id)).link).toBe('Get the yearly plan')
    const mandate = await billing.approve(personal(id), 'year')
    expect(await mayApply(id)).toBe(false)
    expect((await loadApplyStep(id)).text).toContain('Your yearly auto-pay is set up.')
    await billing.charge(mandate)
    expect(await hasPaidYearlyPlan(id)).toBe(true)
  })

  it('does not count a free trial of either kind, whatever is chosen for after it', async () => {
    const old = await member()
    await billing.freeTrial(old)
    expect(await mayApply(old)).toBe(false)
    expect(await loadApplyStep(old)).toEqual(steps.choose)
    for (const interval of ['month', 'year'] as const) {
      const id = await member()
      await billing.approve(personal(id), interval, { trialUntil: inDays(30) })
      expect(await mayApply(id)).toBe(false)
      expect((await loadApplyStep(id)).text).toContain(interval === 'month' ? 'You are on the free trial.' : 'Your yearly auto-pay is set up.')
    }
  })

  it('does not count a plan given by the team', async () => {
    const id = await member()
    await world.query(`insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider) values ($1, 'creator_pro', 'active', 'manual')`, [id])
    expect(await mayApply(id)).toBe(false)
    expect(await loadApplyStep(id)).toEqual(steps.other)
  })

  it('never counts Organization Pro, not even paid yearly, for its owner', async () => {
    const org = await world.organization()
    const mandate = await billing.approve({ kind: 'company', companyId: org.id }, 'year')
    await billing.charge(mandate)
    expect(await mayApply(org.owner)).toBe(false)
  })

  it('lasts for the year that was paid, also with auto-renew off, and ends when the plan is stopped', async () => {
    const id = await member()
    const mandate = await billing.pay(id, 'year')
    await billing.cancel(mandate)
    expect(await hasPaidYearlyPlan(id)).toBe(true)

    const stopped = await member()
    await billing.cancel(await billing.pay(stopped, 'year'), { endNow: true })
    expect(await mayApply(stopped)).toBe(false)
    // A new monthly plan does not bring the stopped year back.
    await billing.pay(stopped, 'month')
    expect(await mayApply(stopped)).toBe(false)
  })

  it('bridges the renewal day while the payment is on its way, not once it has failed or auto-renew is off', async () => {
    const yearAgo = new Date()
    yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1)
    const boughtAt = new Date(yearAgo.getTime() - DAY)
    const renewing = await member()
    const mandate = await billing.pay(renewing, 'year', boughtAt)
    expect(await hasPaidYearlyPlan(renewing)).toBe(true)
    await billing.charge(mandate, { status: 'FAILED' })
    expect(await mayApply(renewing)).toBe(false)
    await billing.charge(mandate)
    expect(await hasPaidYearlyPlan(renewing)).toBe(true)

    const lapsed = await member()
    await billing.pay(lapsed, 'year', new Date(boughtAt.getTime() - 5 * DAY))
    expect(await mayApply(lapsed)).toBe(false)
  })

  it('ignores a payment that was taken twice and is kept for a refund', async () => {
    const id = await member()
    await billing.pay(id, 'year')
    await world.query(`update public.subscription_payments set raw_status = 'DUPLICATE_CYCLE' where profile_id = $1`, [id])
    expect(await mayApply(id)).toBe(false)
  })
})

describe('a monthly member who switches to yearly', () => {
  const APPROVED = { paid: false, approvedFromMonthly: true }
  const NOT_YET = { paid: false, approvedFromMonthly: false }
  /** Paid for a month that ends in `endsIn` days, then approved the yearly auto-pay, charged when that month ends. */
  async function switched(endsIn = 20) {
    const id = await member()
    const monthly = await billing.pay(id, 'month', inDays(endsIn - 30))
    const [paid] = await world.query(`select period_end from public.subscription_payments where checkout_id = $1`, [monthly])
    const due = new Date(paid!.period_end as string)
    const yearly = await billing.approve(personal(id), 'year', { startsAt: due })
    return { id, monthly, yearly, due }
  }

  it('may apply from the approval, and still after the yearly payment', async () => {
    const id = await member()
    await billing.pay(id, 'month')
    expect(await loadYearlyPlan(id)).toEqual(NOT_YET)
    expect(await loadApplyStep(id)).toEqual(steps.monthly)
    const yearly = await billing.approve(personal(id), 'year', { startsAt: inDays(30) })
    expect(await loadYearlyPlan(id)).toEqual(APPROVED)
    await billing.charge(yearly)
    expect(await loadYearlyPlan(id)).toEqual({ paid: true, approvedFromMonthly: false })
  })

  it('needs a monthly payment that was really taken', async () => {
    const id = await member()
    const monthly = await billing.approve(personal(id), 'month')
    expect(await loadApplyStep(id)).toEqual(steps.monthlyUnpaid)
    await billing.charge(monthly, { status: 'FAILED' })
    await billing.approve(personal(id), 'year', { startsAt: inDays(2) })
    expect(await loadYearlyPlan(id)).toEqual(NOT_YET)
    expect(await loadApplyStep(id)).toEqual(steps.other)
  })

  it('does not count a month that was over long before the yearly approval', async () => {
    const id = await member()
    await billing.cancel(await billing.pay(id, 'month', inDays(-60)))
    await billing.approve(personal(id), 'year')
    expect(await loadYearlyPlan(id)).toEqual(NOT_YET)
  })

  it('stops when the yearly auto-pay is cancelled or paused, though the paid month still runs, and comes back if it is resumed', async () => {
    const cancelled = await switched()
    expect(await loadYearlyPlan(cancelled.id)).toEqual(APPROVED)
    await billing.cancel(cancelled.yearly)
    expect(await loadYearlyPlan(cancelled.id)).toEqual(NOT_YET)

    const paused = await switched()
    await billing.status(paused.yearly, 'CUSTOMER_PAUSED')
    expect(await loadYearlyPlan(paused.id)).toEqual(NOT_YET)
    await billing.status(paused.yearly, 'ACTIVE')
    expect(await loadYearlyPlan(paused.id)).toEqual(APPROVED)
  })

  it('stops when the yearly payment fails or the auto-pay is on hold, until the payment is taken', async () => {
    const failed = await switched()
    await billing.charge(failed.yearly, { status: 'FAILED' })
    expect(await loadYearlyPlan(failed.id)).toEqual(NOT_YET)
    await billing.charge(failed.yearly)
    expect((await loadYearlyPlan(failed.id)).paid).toBe(true)

    const held = await switched()
    await billing.status(held.yearly, 'ON_HOLD')
    expect(await loadYearlyPlan(held.id)).toEqual(NOT_YET)
  })

  it('waits the grace days for a payment that is due, and no longer', async () => {
    const { id, yearly } = await switched()
    const dueDaysAgo = (days: number) => world.query(`update public.subscription_checkouts set next_charge_at = $2::timestamptz where id = $1`, [yearly, inDays(-days)])
    await dueDaysAgo(2)
    expect(await loadYearlyPlan(id)).toEqual(APPROVED)
    await dueDaysAgo(4)
    expect(await loadYearlyPlan(id)).toEqual(NOT_YET)
  })

  it('does not count a yearly plan that starts with a coupon’s free time', async () => {
    const { id, yearly } = await switched()
    await world.query(`update public.subscription_checkouts set coupon_free_until = $2::timestamptz where id = $1`, [yearly, inDays(180)])
    expect(await loadYearlyPlan(id)).toEqual(NOT_YET)
  })

  it('tells a monthly member with auto-renew off to turn it back on with the yearly price', async () => {
    const id = await member()
    await billing.cancel(await billing.pay(id, 'month'))
    expect(await loadApplyStep(id)).toEqual(steps.monthlyEnding)
  })
})
