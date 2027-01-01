import { describe, expect, it } from 'vitest'
import type { CashfreeSubscriptionPayment } from './cashfree-subscriptions'
import { applyCancellation, applyMandatePayment, applyMandateUpdate, expireAllLapsedAccess, paymentListTime } from './subscription-ledger'
import { createMemoryBillingStore, testPrice } from './testing/memory-billing-store'
import { chargePaymentIdFor, chargeRetryPaymentIdFor } from './billing-config'
import { adminPaymentStatus } from './billing-view'
import { DUPLICATE_CYCLE_RAW_STATUS } from './subscription-types'

const profileId = '33333333-3333-4333-8333-333333333333'
const subject = { kind: 'profile' as const, profileId }
const monthly = testPrice()
const yearly = testPrice({ id: '44444444-4444-4444-8444-444444444444', interval: 'year', amountMinor: 100000 })

const T0 = new Date('2026-10-01T06:00:00.000Z')
const days = (n: number, from = T0) => new Date(from.getTime() + n * 86_400_000)

function charge(overrides: Partial<CashfreeSubscriptionPayment> = {}): CashfreeSubscriptionPayment {
  return {
    paymentId: 'cfpay_1',
    cfPaymentId: '900001',
    paymentType: 'CHARGE',
    status: 'SUCCESS',
    amountMinor: 10000,
    currency: 'INR',
    scheduledFor: null,
    initiatedAt: days(2).toISOString(),
    completedAt: null,
    failureReason: null,
    ...overrides,
  }
}

function setup() {
  const memory = createMemoryBillingStore(() => T0)
  const checkout = memory.seedCheckout({ price: monthly, subject })
  return { ...memory, checkout }
}

describe('mandate approval', () => {
  it('turns Creator Pro on until the first charge + grace, once, however often it is reported', async () => {
    const { store, checkout, currentRows, audits } = setup()
    const update = { providerStatus: 'ACTIVE', occurredAt: T0, nextScheduleDate: days(2), paymentMethod: 'upi' }

    const first = await applyMandateUpdate(store, checkout.id, update, T0)
    expect(first?.changed).toBe(true)
    expect(first?.checkout.status).toBe('active')
    expect(first?.checkout.paymentMethod).toBe('upi')
    expect(first?.access).toMatchObject({ status: 'active', billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, cancelAtPeriodEnd: false })
    // First charge in 2 days + 3 days grace = 5 days.
    expect(first?.access?.periodEndsAt).toBe(days(5).toISOString())

    // Webhook retry, return page and poll all report ACTIVE again.
    await applyMandateUpdate(store, checkout.id, update, T0)
    await applyMandateUpdate(store, checkout.id, { ...update, fromApi: true }, days(0.01))
    expect(currentRows(subject)).toHaveLength(1)
    expect(audits.filter((entry) => entry.action === 'access_started')).toHaveLength(1)
    expect(audits.filter((entry) => entry.action === 'mandate_active')).toHaveLength(1)
  })

  it('never gives more than a few days before the first successful charge', async () => {
    const { store, checkout } = setup()
    const result = await applyMandateUpdate(store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: T0, nextScheduleDate: days(40) }, T0)
    expect(result?.access?.periodEndsAt).toBe(days(8).toISOString())
  })

  it('records bank approval pending and a failed approval without granting anything', async () => {
    const { store, checkout, currentRows } = setup()
    const pending = await applyMandateUpdate(store, checkout.id, { providerStatus: 'BANK_APPROVAL_PENDING', occurredAt: T0 }, T0)
    expect(pending?.checkout.status).toBe('pending_approval')
    const failed = await applyMandateUpdate(store, checkout.id, { providerStatus: 'INITIALIZED', authorizationStatus: 'FAILED', occurredAt: days(0.1), failureReason: 'No action performed by customer' }, days(0.1))
    expect(failed?.checkout.status).toBe('failed')
    expect(failed?.checkout.failureReason).toBe('No action performed by customer')
    expect(currentRows(subject)).toHaveLength(0)
  })

  it('ignores a webhook older than the last one applied', async () => {
    const { store, checkout } = setup()
    await applyMandateUpdate(store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: days(0.2) }, days(0.2))
    const stale = await applyMandateUpdate(store, checkout.id, { providerStatus: 'BANK_APPROVAL_PENDING', occurredAt: days(0.1) }, days(0.3))
    expect(stale?.changed).toBe(false)
    expect(stale?.note).toBe('stale_event')
    expect((await store.getCheckout(checkout.id))?.status).toBe('active')
  })
})

describe('renewal charges', () => {
  it('extends the plan one month from the charge date, exactly once per payment', async () => {
    const { store, checkout, audits } = setup()
    await applyMandateUpdate(store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: T0, nextScheduleDate: days(2) }, T0)
    const paid = await applyMandatePayment(store, checkout.id, { payment: charge(), occurredAt: days(2) }, days(2))
    expect(paid?.payment).toMatchObject({ status: 'success', amountMinor: 10000, periodStart: days(2).toISOString(), periodEnd: '2026-11-03T06:00:00.000Z' })
    expect(paid?.checkout).toMatchObject({ paidThroughAt: '2026-11-03T06:00:00.000Z', nextChargeAt: '2026-11-03T06:00:00.000Z' })
    // Auto-renewing: access runs 3 days past the paid-through date.
    expect(paid?.access).toMatchObject({ status: 'active', periodStartedAt: days(2).toISOString(), periodEndsAt: '2026-11-06T06:00:00.000Z' })

    const replay = await applyMandatePayment(store, checkout.id, { payment: charge(), occurredAt: days(2) }, days(2.1))
    expect(replay?.changed).toBe(false)
    expect(audits.filter((entry) => entry.action === 'payment_success')).toHaveLength(1)
    expect(audits.filter((entry) => entry.action === 'period_paid')).toHaveLength(1)
  })

  it('starts a new period at the paid-through date when Cashfree charges early', async () => {
    const { store, checkout } = setup()
    await applyMandatePayment(store, checkout.id, { payment: charge({ initiatedAt: T0.toISOString() }), occurredAt: T0 }, T0)
    const second = await applyMandatePayment(store, checkout.id, {
      payment: charge({ paymentId: 'cfpay_2', cfPaymentId: '900002', initiatedAt: '2026-10-30T06:00:00.000Z' }),
      occurredAt: new Date('2026-10-30T06:00:00.000Z'),
    }, new Date('2026-10-30T06:00:00.000Z'))
    expect(second?.payment.periodStart).toBe('2026-11-01T06:00:00.000Z')
    expect(second?.payment.periodEnd).toBe('2026-12-01T06:00:00.000Z')
  })

  it('creates access from a charge even when the ACTIVE webhook was missed', async () => {
    const { store, checkout, currentRows } = setup()
    const paid = await applyMandatePayment(store, checkout.id, { payment: charge(), occurredAt: days(2) }, days(2))
    expect(paid?.checkout.status).toBe('active')
    expect(currentRows(subject)).toHaveLength(1)
    expect(paid?.access?.status).toBe('active')
  })

  it('moves to past due with a 3-day grace on a failed renewal, and back to active when a retry succeeds', async () => {
    const { store, checkout } = setup()
    await applyMandatePayment(store, checkout.id, { payment: charge({ initiatedAt: T0.toISOString() }), occurredAt: T0 }, T0)
    const renewalAt = new Date('2026-11-01T06:00:00.000Z')
    const failed = await applyMandatePayment(store, checkout.id, {
      payment: charge({ paymentId: 'cfpay_2', cfPaymentId: '900002', status: 'FAILED', initiatedAt: renewalAt.toISOString(), failureReason: 'Insufficient funds' }),
      occurredAt: renewalAt,
    }, renewalAt)
    expect(failed?.payment).toMatchObject({ status: 'failed', failureReason: 'Insufficient funds' })
    expect(failed?.access).toMatchObject({ status: 'past_due', periodEndsAt: '2026-11-04T06:00:00.000Z' })

    const retryAt = new Date('2026-11-02T08:00:00.000Z')
    const retried = await applyMandatePayment(store, checkout.id, {
      payment: charge({ paymentId: 'cfpay_3', cfPaymentId: '900003', initiatedAt: retryAt.toISOString() }),
      occurredAt: retryAt,
    }, retryAt)
    expect(retried?.access).toMatchObject({ status: 'active' })
    expect(retried?.payment.periodStart).toBe(retryAt.toISOString())
  })

  it('does not mark a plan past due for a failure reported after a later success', async () => {
    const { store, checkout } = setup()
    const failedAt = new Date('2026-11-01T06:00:00.000Z')
    await applyMandatePayment(store, checkout.id, { payment: charge({ initiatedAt: T0.toISOString() }), occurredAt: T0 }, T0)
    await applyMandatePayment(store, checkout.id, { payment: charge({ paymentId: 'p3', cfPaymentId: '3', initiatedAt: '2026-11-01T09:00:00.000Z' }), occurredAt: failedAt }, failedAt)
    const late = await applyMandatePayment(store, checkout.id, {
      payment: charge({ paymentId: 'p2', cfPaymentId: '2', status: 'FAILED', initiatedAt: failedAt.toISOString() }),
      occurredAt: failedAt,
    }, new Date('2026-11-01T10:00:00.000Z'))
    expect(late?.access?.status).toBe('active')
  })

  it('never downgrades a payment that was already recorded as successful', async () => {
    const { store, checkout } = setup()
    await applyMandatePayment(store, checkout.id, { payment: charge(), occurredAt: days(2) }, days(2))
    const flipped = await applyMandatePayment(store, checkout.id, { payment: charge({ status: 'FAILED' }), occurredAt: days(2) }, days(2.1))
    expect(flipped?.changed).toBe(false)
    expect(flipped?.payment.status).toBe('success')
  })

  it('records the mandate approval payment without counting it as a paid month', async () => {
    const { store, checkout, currentRows } = setup()
    const auth = await applyMandatePayment(store, checkout.id, { payment: charge({ paymentType: 'AUTH', amountMinor: 100 }), occurredAt: T0 }, T0)
    expect(auth?.payment).toMatchObject({ paymentType: 'AUTH', status: 'success' })
    expect(auth?.checkout.paidThroughAt).toBeNull()
    expect(currentRows(subject)).toHaveLength(0)
  })

  it('does not extend the plan for a charge below its price', async () => {
    const { store, checkout, currentRows } = setup()
    const short = await applyMandatePayment(store, checkout.id, { payment: charge({ amountMinor: 5000 }), occurredAt: days(2) }, days(2))
    expect(short?.note).toBe('amount_mismatch')
    expect(currentRows(subject)).toHaveLength(0)
  })

  it('treats ON_HOLD as a failed renewal', async () => {
    const { store, checkout } = setup()
    await applyMandatePayment(store, checkout.id, { payment: charge({ initiatedAt: T0.toISOString() }), occurredAt: T0 }, T0)
    const holdAt = new Date('2026-11-01T07:00:00.000Z')
    const held = await applyMandateUpdate(store, checkout.id, { providerStatus: 'ON_HOLD', occurredAt: holdAt }, holdAt)
    expect(held?.checkout.status).toBe('on_hold')
    expect(held?.access).toMatchObject({ status: 'past_due', periodEndsAt: '2026-11-04T07:00:00.000Z' })
  })
})

describe('cancelling', () => {
  it('keeps access until the paid-through date and never charges again', async () => {
    const { store, checkout, audits } = setup()
    await applyMandatePayment(store, checkout.id, { payment: charge({ initiatedAt: T0.toISOString() }), occurredAt: T0 }, T0)
    const cancelled = await applyCancellation(store, checkout.id, { now: days(10), actor: { type: 'member', profileId }, reason: 'member_cancelled' })
    expect(cancelled?.checkout.status).toBe('cancelled')
    expect(cancelled?.access).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, periodEndsAt: '2026-11-01T06:00:00.000Z' })

    // Cashfree's CANCELLED webhook arrives afterwards: nothing more changes.
    const webhook = await applyMandateUpdate(store, checkout.id, { providerStatus: 'CANCELLED', occurredAt: days(10.01) }, days(10.01))
    expect(webhook?.changed).toBe(false)
    expect(audits.filter((entry) => entry.action === 'auto_renew_cancelled')).toHaveLength(1)
  })

  it('ends access now when nothing was paid yet', async () => {
    const { store, checkout, currentRows } = setup()
    await applyMandateUpdate(store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: T0 }, T0)
    const cancelled = await applyMandateUpdate(store, checkout.id, { providerStatus: 'CUSTOMER_CANCELLED', occurredAt: days(1) }, days(1))
    expect(cancelled?.access).toMatchObject({ status: 'cancelled', periodEndsAt: days(1).toISOString() })
    expect(currentRows(subject)).toHaveLength(0)
  })

  it('an admin can end access immediately', async () => {
    const { store, checkout } = setup()
    await applyMandatePayment(store, checkout.id, { payment: charge({ initiatedAt: T0.toISOString() }), occurredAt: T0 }, T0)
    const ended = await applyCancellation(store, checkout.id, { now: days(3), actor: { type: 'admin', profileId: 'admin' }, endNow: true, reason: 'admin_cancelled' })
    expect(ended?.access).toMatchObject({ status: 'cancelled', periodEndsAt: days(3).toISOString() })
  })

  it('pausing stops auto-renew and resuming turns it back on', async () => {
    const { store, checkout } = setup()
    await applyMandatePayment(store, checkout.id, { payment: charge({ initiatedAt: T0.toISOString() }), occurredAt: T0 }, T0)
    const paused = await applyMandateUpdate(store, checkout.id, { providerStatus: 'CUSTOMER_PAUSED', occurredAt: days(5) }, days(5))
    expect(paused?.access).toMatchObject({ cancelAtPeriodEnd: true, periodEndsAt: '2026-11-01T06:00:00.000Z' })
    const resumed = await applyMandateUpdate(store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: days(6) }, days(6))
    expect(resumed?.access).toMatchObject({ cancelAtPeriodEnd: false, periodEndsAt: '2026-11-04T06:00:00.000Z' })
  })

  it('expires plans whose paid period and grace are over', async () => {
    const { store, checkout, currentRows } = setup()
    await applyMandatePayment(store, checkout.id, { payment: charge({ initiatedAt: T0.toISOString() }), occurredAt: T0 }, T0)
    expect(await expireAllLapsedAccess(store, days(20))).toBe(0)
    expect(await expireAllLapsedAccess(store, new Date('2026-11-05T00:00:00.000Z'))).toBe(1)
    expect(currentRows(subject)).toHaveLength(0)
    expect(await expireAllLapsedAccess(store, new Date('2026-11-06T00:00:00.000Z'))).toBe(0)
  })
})

describe('switching to yearly', () => {
  it('moves the one current plan to the new mandate, keeps the paid-through date and retires the old mandate', async () => {
    const memory = createMemoryBillingStore(() => T0)
    const { store, currentRows } = memory
    const monthlyCheckout = memory.seedCheckout({ price: monthly, subject })
    await applyMandatePayment(store, monthlyCheckout.id, { payment: charge({ initiatedAt: T0.toISOString() }), occurredAt: T0 }, T0)

    const yearlyCheckout = memory.seedCheckout({ price: yearly, subject, startsAt: new Date('2026-11-01T06:00:00.000Z') })
    const switched = await applyMandateUpdate(store, yearlyCheckout.id, { providerStatus: 'ACTIVE', occurredAt: days(5), nextScheduleDate: new Date('2026-11-01T06:00:00.000Z') }, days(5))
    expect(currentRows(subject)).toHaveLength(1)
    expect(switched?.access).toMatchObject({ providerSubscriptionId: yearlyCheckout.providerSubscriptionId, cancelAtPeriodEnd: false, periodEndsAt: '2026-11-04T06:00:00.000Z' })
    expect(switched?.checkout.paidThroughAt).toBe('2026-11-01T06:00:00.000Z')
    expect(switched?.followUps).toEqual([{ kind: 'cancel_mandate', providerSubscriptionId: monthlyCheckout.providerSubscriptionId, checkoutId: monthlyCheckout.id }])
    expect((await store.getCheckout(monthlyCheckout.id))?.status).toBe('replaced')

    // The old mandate's CANCELLED webhook does not touch the plan.
    const oldCancelled = await applyMandateUpdate(store, monthlyCheckout.id, { providerStatus: 'CANCELLED', occurredAt: days(5.1) }, days(5.1))
    expect(oldCancelled?.access).toBeNull()
    expect((await store.getCheckout(monthlyCheckout.id))?.status).toBe('replaced')

    // The first yearly charge on the renewal date starts a year from the paid-through date.
    const renewal = new Date('2026-11-01T06:00:00.000Z')
    const yearlyPaid = await applyMandatePayment(store, yearlyCheckout.id, {
      payment: charge({ paymentId: 'y1', cfPaymentId: '800001', amountMinor: 100000, initiatedAt: renewal.toISOString() }),
      occurredAt: renewal,
    }, renewal)
    expect(yearlyPaid?.payment).toMatchObject({ periodStart: renewal.toISOString(), periodEnd: '2027-11-01T06:00:00.000Z' })
    expect(currentRows(subject)).toHaveLength(1)
  })

  it('keeps money taken on a replaced mandate on record without extending the plan twice', async () => {
    const memory = createMemoryBillingStore(() => T0)
    const { store, audits } = memory
    const monthlyCheckout = memory.seedCheckout({ price: monthly, subject })
    await applyMandatePayment(store, monthlyCheckout.id, { payment: charge({ initiatedAt: T0.toISOString() }), occurredAt: T0 }, T0)
    const yearlyCheckout = memory.seedCheckout({ price: yearly, subject })
    await applyMandateUpdate(store, yearlyCheckout.id, { providerStatus: 'ACTIVE', occurredAt: days(5) }, days(5))
    const late = await applyMandatePayment(store, monthlyCheckout.id, {
      payment: charge({ paymentId: 'late', cfPaymentId: 'late', initiatedAt: '2026-11-01T06:00:00.000Z' }),
      occurredAt: new Date('2026-11-01T06:00:00.000Z'),
    }, new Date('2026-11-01T06:00:00.000Z'))
    expect(late?.note).toBe('replaced_mandate_charged')
    expect(audits.some((entry) => entry.action === 'charge_on_replaced_mandate')).toBe(true)
  })

  it('links a mandate to a plan the Sea N Shore team gave, without shortening it', async () => {
    const memory = createMemoryBillingStore(() => T0)
    const manual = memory.seedAccess({
      subject,
      planCode: 'creator_pro',
      status: 'active',
      billingProvider: null,
      providerSubscriptionId: null,
      periodStartedAt: '2026-09-01T00:00:00.000Z',
      periodEndsAt: '2026-10-20T00:00:00.000Z',
      cancelAtPeriodEnd: false,
    })
    const checkout = memory.seedCheckout({ price: monthly, subject, startsAt: new Date('2026-10-20T00:00:00.000Z') })
    const linked = await applyMandateUpdate(memory.store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: T0 }, T0)
    expect(linked?.access?.id).toBe(manual.id)
    expect(linked?.access).toMatchObject({ billingProvider: 'cashfree', providerSubscriptionId: checkout.providerSubscriptionId, periodEndsAt: '2026-10-23T00:00:00.000Z' })
    expect(linked?.checkout.paidThroughAt).toBe('2026-10-20T00:00:00.000Z')
    expect(memory.currentRows(subject)).toHaveLength(1)
  })
})

describe('organizations', () => {
  it('keeps Organization Pro on the organization, not the person who paid', async () => {
    const memory = createMemoryBillingStore(() => T0)
    const companyId = '55555555-5555-4555-8555-555555555555'
    const orgPrice = testPrice({ id: '66666666-6666-4666-8666-666666666666', planCode: 'organization_pro', amountMinor: 200000 })
    const checkout = memory.seedCheckout({ price: orgPrice, subject: { kind: 'company', companyId } })
    const paid = await applyMandatePayment(memory.store, checkout.id, { payment: charge({ amountMinor: 200000 }), occurredAt: days(2) }, days(2))
    expect(paid?.access).toMatchObject({ subject: { kind: 'company', companyId }, planCode: 'organization_pro', status: 'active' })
    expect(memory.locks).toContain(`company:${companyId}`)
  })
})

describe('plan coupons, Part B: the amount rule for each charge (owner 1 Dec)', () => {
  // 20% off ₹100 a month for the first 2 payments, charged by Sea N Shore on an ON_DEMAND mandate.
  function merchantSetup() {
    const memory = createMemoryBillingStore(() => T0)
    const checkout = memory.seedCheckout({ price: monthly, subject, chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: 2 })
    return { ...memory, checkout }
  }
  const pay = (n: number, amountMinor: number | null, at: Date) => charge({ paymentId: `p${n}`, cfPaymentId: `90000${n}`, amountMinor, initiatedAt: at.toISOString() })

  it('accepts the discounted price for payments 1..N and the full price after; anything less stays a mismatch', async () => {
    const { store, checkout, audits, currentRows } = merchantSetup()
    const first = await applyMandatePayment(store, checkout.id, { payment: pay(1, 8000, T0), occurredAt: T0 }, T0)
    expect(first?.note).toBeUndefined()
    expect(first?.payment).toMatchObject({ status: 'success', amountMinor: 8000, periodStart: T0.toISOString(), periodEnd: '2026-11-01T06:00:00.000Z' })
    expect(currentRows(subject)).toHaveLength(1)

    // Payment 2 below its (discounted) price: never extends the plan.
    const nov = new Date('2026-11-01T06:00:00.000Z')
    const short = await applyMandatePayment(store, checkout.id, { payment: pay(2, 7999, nov), occurredAt: nov }, nov)
    expect(short?.note).toBe('amount_mismatch')
    expect(audits.find((entry) => entry.action === 'charge_amount_mismatch')?.details).toMatchObject({ amountMinor: 7999, expectedAmountMinor: 8000, cycle: 2 })
  })

  it('refuses the discounted price once the discount is over (payment N+1), and accepts the full price', async () => {
    const { store, checkout, audits } = merchantSetup()
    const dates = ['2026-10-01T06:00:00.000Z', '2026-11-01T06:00:00.000Z', '2026-12-01T06:00:00.000Z'].map((value) => new Date(value))
    await applyMandatePayment(store, checkout.id, { payment: pay(1, 8000, dates[0]!), occurredAt: dates[0]! }, dates[0]!)
    await applyMandatePayment(store, checkout.id, { payment: pay(2, 8000, dates[1]!), occurredAt: dates[1]! }, dates[1]!)
    const third = await applyMandatePayment(store, checkout.id, { payment: pay(3, 8000, dates[2]!), occurredAt: dates[2]! }, dates[2]!)
    expect(third?.note).toBe('amount_mismatch')
    expect(audits.filter((entry) => entry.action === 'charge_amount_mismatch').at(-1)?.details).toMatchObject({ expectedAmountMinor: 10000, cycle: 3 })
    // The mismatched (successful) payment still counts as payment 3; payment 4 at the full price pays the next period.
    const jan = new Date('2027-01-01T06:00:00.000Z')
    const fourth = await applyMandatePayment(store, checkout.id, { payment: pay(4, 10000, jan), occurredAt: jan }, jan)
    expect(fourth?.note).toBeUndefined()
    expect(fourth?.checkout.paidThroughAt).toBe('2027-02-01T06:00:00.000Z')
  })

  it('records the amount actually charged on the row the job reserved (receipts show it)', async () => {
    const { store, checkout } = merchantSetup()
    const reserved = await store.insertPayment({
      checkoutId: checkout.id, subject, providerPaymentId: `sc${checkout.id.replace(/-/g, '')}1`, cfPaymentId: null, paymentType: 'CHARGE', amountMinor: 8000,
      currency: 'INR', status: 'pending', rawStatus: 'PENDING', failureReason: null, periodStart: null, periodEnd: null, scheduledFor: T0.toISOString(), paidAt: null,
    })
    // Cashfree leaves the amount out: the reserved (discounted) amount is the one that was charged.
    const paid = await applyMandatePayment(store, checkout.id, {
      payment: charge({ paymentId: reserved.providerPaymentId, cfPaymentId: 'cf1', amountMinor: null, initiatedAt: T0.toISOString() }), occurredAt: T0,
    }, T0)
    expect(paid?.note).toBeUndefined()
    expect(paid?.payment).toMatchObject({ id: reserved.id, status: 'success', amountMinor: 8000, cfPaymentId: 'cf1' })
    // Cashfree reports a different amount: the row shows what was actually charged.
    const second = await store.insertPayment({ ...reserved, providerPaymentId: `sc${checkout.id.replace(/-/g, '')}2`, cfPaymentId: null })
    const nov = new Date('2026-11-01T06:00:00.000Z')
    const more = await applyMandatePayment(store, checkout.id, {
      payment: charge({ paymentId: second.providerPaymentId, cfPaymentId: 'cf2', amountMinor: 9000, initiatedAt: nov.toISOString() }), occurredAt: nov,
    }, nov)
    expect(more?.payment).toMatchObject({ id: second.id, amountMinor: 9000, status: 'success' })
  })

  it('on approval ignores Cashfree’s schedule and makes the first charge due now, with access like any new mandate', async () => {
    const { store, checkout } = merchantSetup()
    const result = await applyMandateUpdate(store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: T0, nextScheduleDate: days(40) }, T0)
    expect(result?.checkout.nextChargeAt).toBe(T0.toISOString())
    expect(result?.access?.periodEndsAt).toBe(days(4).toISOString())
  })

  it('keeps the rule of an auto checkout unchanged: the full plan price, whatever else the row holds', async () => {
    const memory = createMemoryBillingStore(() => T0)
    // An 'auto' row can never hold discount figures (migration 0115's check); even if it did, they are ignored.
    const checkout = memory.seedCheckout({ price: monthly, subject, chargeMode: 'auto', couponAmountMinor: 8000, couponPayments: 2 })
    const short = await applyMandatePayment(memory.store, checkout.id, { payment: charge({ amountMinor: 8000 }), occurredAt: days(2) }, days(2))
    expect(short?.note).toBe('amount_mismatch')
    expect(memory.audits.find((entry) => entry.action === 'charge_amount_mismatch')?.details).not.toHaveProperty('expectedAmountMinor')
    const full = await applyMandatePayment(memory.store, checkout.id, { payment: charge({ paymentId: 'p2', cfPaymentId: '2', amountMinor: 10000 }), occurredAt: days(2) }, days(2))
    expect(full?.note).toBeUndefined()
    // A missing amount is the plan price, as before.
    const other = memory.seedCheckout({ price: monthly, subject: { kind: 'profile', profileId: '55555555-5555-4555-8555-555555555555' } })
    const noAmount = await applyMandatePayment(memory.store, other.id, { payment: charge({ paymentId: 'p3', cfPaymentId: '3', amountMinor: null }), occurredAt: days(2) }, days(2))
    expect(noAmount?.payment.amountMinor).toBe(10000)
    // Cashfree's schedule still sets the next charge of an auto mandate.
    const third = memory.seedCheckout({ price: monthly, subject: { kind: 'profile', profileId: '66666666-6666-4666-8666-666666666666' } })
    const approved = await applyMandateUpdate(memory.store, third.id, { providerStatus: 'ACTIVE', occurredAt: T0, nextScheduleDate: days(2) }, T0)
    expect(approved?.checkout.nextChargeAt).toBe(days(2).toISOString())
  })
})

describe('plan coupons, Part B: one success per payment number (owner 2 Dec)', () => {
  const checkoutId = '0f7e5b1c-1111-4111-8111-111111111111'
  function merchantSetup() {
    const memory = createMemoryBillingStore(() => T0)
    const checkout = memory.seedCheckout({ id: checkoutId, price: monthly, subject, chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: 2 })
    return { ...memory, checkout }
  }
  const at = (iso: string) => new Date(iso)
  const ours = (cycle: number, retry: boolean, status: string, amountMinor: number | null, when: Date) => charge({
    paymentId: retry ? chargeRetryPaymentIdFor(checkoutId, cycle) : chargePaymentIdFor(checkoutId, cycle),
    cfPaymentId: `cf${cycle}${retry ? 'r' : ''}`, status, amountMinor, initiatedAt: when.toISOString(),
  })

  it('records a second success for the same payment number (first attempt and retry both taken) without a second period', async () => {
    const { store, checkout, audits } = merchantSetup()
    await applyMandatePayment(store, checkout.id, { payment: ours(1, false, 'SUCCESS', 8000, T0), occurredAt: T0 }, T0)
    const nov = at('2026-11-01T06:00:00.000Z')
    await applyMandatePayment(store, checkout.id, { payment: ours(2, true, 'SUCCESS', 8000, nov), occurredAt: nov }, nov)
    const paidThrough = (await store.getCheckout(checkout.id))!.paidThroughAt
    expect(paidThrough).toBe('2026-12-01T06:00:00.000Z')

    // The first attempt at payment 2 is reported as taken as well.
    const late = at('2026-11-02T06:00:00.000Z')
    const duplicate = await applyMandatePayment(store, checkout.id, { payment: ours(2, false, 'SUCCESS', 8000, late), occurredAt: late }, late)
    expect(duplicate?.note).toBe('duplicate_cycle_charge')
    expect(duplicate?.payment).toMatchObject({ status: 'success', amountMinor: 8000, rawStatus: DUPLICATE_CYCLE_RAW_STATUS })
    expect((await store.getCheckout(checkout.id))!.paidThroughAt).toBe(paidThrough)
    const audit = audits.find((entry) => entry.action === 'duplicate_cycle_charge')
    expect(audit?.details).toMatchObject({ paymentId: duplicate?.payment.id, amountMinor: 8000, cycle: 2 })
    expect(JSON.stringify(audit)).not.toMatch(/@|full_name|Meera/)
    expect(adminPaymentStatus(duplicate!.payment)).toEqual({ label: 'Paid twice: refund', tone: 'warning' })
    expect(adminPaymentStatus({ status: 'success', rawStatus: 'SUCCESS' })).toEqual({ label: 'Paid', tone: 'success' })
    // A replay changes nothing, and the duplicate never counts as a paid payment.
    await expect(applyMandatePayment(store, checkout.id, { payment: ours(2, false, 'SUCCESS', 8000, late), occurredAt: late }, late)).resolves.toMatchObject({ changed: false })
    await expect(store.countSuccessfulCharges(checkout.id, null)).resolves.toBe(2)
  })

  it('after a retry was taken, the next normal success is the next payment number (here the first at the full price)', async () => {
    const { store, checkout, audits } = merchantSetup()
    await applyMandatePayment(store, checkout.id, { payment: ours(1, false, 'SUCCESS', 8000, T0), occurredAt: T0 }, T0)
    const nov = at('2026-11-01T06:00:00.000Z')
    await applyMandatePayment(store, checkout.id, { payment: ours(2, false, 'FAILED', 8000, nov), occurredAt: nov }, nov)
    const retryAt = at('2026-11-02T08:00:00.000Z')
    const retried = await applyMandatePayment(store, checkout.id, { payment: ours(2, true, 'SUCCESS', 8000, retryAt), occurredAt: retryAt }, retryAt)
    expect(retried?.note).toBeUndefined()
    // Payment 3 is past the 2 discounted payments: the discounted amount is refused, the plan price accepted.
    const dec = at('2026-12-02T08:00:00.000Z')
    const short = await applyMandatePayment(store, checkout.id, { payment: ours(3, false, 'SUCCESS', 8000, dec), occurredAt: dec }, dec)
    expect(short?.note).toBe('amount_mismatch')
    expect(audits.filter((entry) => entry.action === 'charge_amount_mismatch').at(-1)?.details).toMatchObject({ cycle: 3, expectedAmountMinor: 10000 })
    expect(audits.some((entry) => entry.action === 'duplicate_cycle_charge')).toBe(false)
  })

  it('accepts payment 3 at the plan price after a retried payment 2', async () => {
    const { store, checkout } = merchantSetup()
    await applyMandatePayment(store, checkout.id, { payment: ours(1, false, 'SUCCESS', 8000, T0), occurredAt: T0 }, T0)
    const nov = at('2026-11-01T06:00:00.000Z')
    await applyMandatePayment(store, checkout.id, { payment: ours(2, false, 'FAILED', 8000, nov), occurredAt: nov }, nov)
    await applyMandatePayment(store, checkout.id, { payment: ours(2, true, 'SUCCESS', 8000, at('2026-11-02T08:00:00.000Z')), occurredAt: at('2026-11-02T08:00:00.000Z') }, at('2026-11-02T08:00:00.000Z'))
    const dec = at('2026-12-02T08:00:00.000Z')
    const third = await applyMandatePayment(store, checkout.id, { payment: ours(3, false, 'SUCCESS', 10000, dec), occurredAt: dec }, dec)
    expect(third?.note).toBeUndefined()
    expect(third?.checkout.paidThroughAt).toBe('2027-01-02T08:00:00.000Z')
    await expect(store.countSuccessfulCharges(checkout.id, null)).resolves.toBe(3)
  })
})

describe('auto-pay free trials (owner 10 Dec)', () => {
  const trialUntil = days(31).toISOString()
  function trialSetup() {
    const memory = createMemoryBillingStore(() => T0)
    const checkout = memory.seedCheckout({ price: monthly, subject, startsAt: new Date(trialUntil), trialUntil })
    return { ...memory, checkout }
  }

  it('approval writes the one mandate trial and covers the plan to the trial end like coupon free time', async () => {
    const { store, checkout, trials, audits } = trialSetup()
    const result = await applyMandateUpdate(store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: T0, nextScheduleDate: days(31) }, T0)
    expect([...trials.values()]).toEqual([expect.objectContaining({ terms: 'mandate', checkoutId: checkout.id, startedAt: T0.toISOString(), endsAt: trialUntil, startedBy: profileId })])
    expect(result?.checkout).toMatchObject({ paidThroughAt: trialUntil, nextChargeAt: trialUntil })
    // Auto-pay on: the trial end + RENEWAL_GRACE_DAYS, like any plan paid through that date.
    expect(result?.access).toMatchObject({ status: 'active', billingProvider: 'cashfree', periodEndsAt: days(34).toISOString() })
    expect(audits.filter((entry) => entry.action === 'trial_started')).toHaveLength(1)
  })

  it('cancelled during the trial: access ends exactly at the trial end (no grace), nothing charged', async () => {
    const { store, checkout, payments } = trialSetup()
    await applyMandateUpdate(store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: T0 }, T0)
    const cancelled = await applyCancellation(store, checkout.id, { now: days(5), actor: { type: 'member', profileId }, reason: 'member_cancelled' })
    expect(cancelled?.access).toMatchObject({ status: 'active', cancelAtPeriodEnd: true, periodEndsAt: trialUntil })
    expect(payments.size).toBe(0)
    expect(await expireAllLapsedAccess(store, days(31))).toBe(1)
  })

  it('when the subject already has a trial (a race), writes no second one and carries on', async () => {
    const { store, checkout, trials, audits } = trialSetup()
    const other = await store.insertTrial({ subject, planCode: 'creator_pro', startedBy: profileId, startedAt: T0.toISOString(), endsAt: days(30).toISOString(), terms: 'mandate', checkoutId: '00000000-0000-4000-8000-0000000000ff' })
    const result = await applyMandateUpdate(store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: T0 }, T0)
    expect([...trials.values()]).toEqual([other])
    expect(audits.filter((entry) => entry.action === 'trial_already_used')).toEqual([expect.objectContaining({ subjectId: other.id, details: expect.objectContaining({ checkoutId: checkout.id }) })])
    // The mandate's first charge is fixed at Cashfree on the free-until date, so the plan is still covered until then.
    expect(result?.checkout.paidThroughAt).toBe(trialUntil)
  })

  it('a checkout without trialUntil never writes a trial', async () => {
    const memory = createMemoryBillingStore(() => T0)
    const checkout = memory.seedCheckout({ price: monthly, subject })
    await applyMandateUpdate(memory.store, checkout.id, { providerStatus: 'ACTIVE', occurredAt: T0, nextScheduleDate: days(2) }, T0)
    expect(memory.trials.size).toBe(0)
  })
})

describe('the date a charge was taken (owner 16 Dec)', () => {
  const due = new Date('2026-10-10T00:30:00.000Z')

  it('dates a success by Cashfree\'s completion time, else the event time, never the request date or before it', async () => {
    const requested = charge({ initiatedAt: '2026-10-08T00:30:00.000Z', scheduledFor: due.toISOString() })
    const completed = setup()
    const byCompletion = await applyMandatePayment(completed.store, completed.checkout.id, { payment: { ...requested, completedAt: '2026-10-10T03:00:00.000Z' }, occurredAt: new Date('2026-10-10T03:05:00.000Z') }, due)
    expect(byCompletion?.payment).toMatchObject({ paidAt: '2026-10-10T03:00:00.000Z', periodStart: due.toISOString() })
    const evented = setup()
    const byEvent = await applyMandatePayment(evented.store, evented.checkout.id, { payment: requested, occurredAt: new Date('2026-10-10T03:05:00.000Z') }, due)
    expect(byEvent?.payment).toMatchObject({ paidAt: '2026-10-10T03:05:00.000Z', periodStart: due.toISOString(), periodEnd: '2026-11-10T00:30:00.000Z' })
    // An event time before the request was made is not believed.
    const muddled = setup()
    const early = await applyMandatePayment(muddled.store, muddled.checkout.id, { payment: requested, occurredAt: new Date('2026-10-07T00:00:00.000Z') }, due)
    expect(early?.payment.paidAt).toBe('2026-10-08T00:30:00.000Z')
  })

  it('reads a payments-list entry (no event time) as taken on its completion time, else its due date, the request date last', () => {
    const fallback = new Date('2026-10-20T00:00:00.000Z')
    expect(paymentListTime(charge({ completedAt: '2026-10-10T03:00:00.000Z', scheduledFor: due.toISOString() }), fallback)).toEqual(new Date('2026-10-10T03:00:00.000Z'))
    expect(paymentListTime(charge({ scheduledFor: due.toISOString(), initiatedAt: '2026-10-08T00:30:00.000Z' }), fallback)).toEqual(due)
    expect(paymentListTime(charge({ initiatedAt: '2026-10-08T00:30:00.000Z' }), fallback)).toEqual(new Date('2026-10-08T00:30:00.000Z'))
    expect(paymentListTime(charge({ initiatedAt: null }), fallback)).toEqual(fallback)
  })

  it('starts the period at the due date when taken on it, at the charge when it came more than a day late, never before paid-through', async () => {
    // Taken late in its due day: the first period starts at the due date.
    const onTime = setup()
    const first = await applyMandatePayment(onTime.store, onTime.checkout.id, { payment: charge({ initiatedAt: '2026-10-09T00:30:00.000Z', scheduledFor: due.toISOString() }), occurredAt: new Date('2026-10-10T17:00:00.000Z') }, due)
    expect(first?.payment).toMatchObject({ paidAt: '2026-10-10T17:00:00.000Z', periodStart: due.toISOString() })
    // A renewal taken hours after paid-through continues from it: no drift.
    const renewal = await applyMandatePayment(onTime.store, onTime.checkout.id, {
      payment: charge({ paymentId: 'r2', cfPaymentId: 'r2', initiatedAt: '2026-11-09T00:30:00.000Z', scheduledFor: '2026-11-10T00:30:00.000Z' }), occurredAt: new Date('2026-11-10T12:00:00.000Z'),
    }, new Date('2026-11-10T12:00:00.000Z'))
    expect(renewal?.payment).toMatchObject({ periodStart: '2026-11-10T00:30:00.000Z', periodEnd: '2026-12-10T00:30:00.000Z' })
    expect(renewal?.checkout.paidThroughAt).toBe('2026-12-10T00:30:00.000Z')
    // Taken three days after its due date (and after paid-through lapsed): starts when the money moved.
    const late = await applyMandatePayment(onTime.store, onTime.checkout.id, {
      payment: charge({ paymentId: 'r3', cfPaymentId: 'r3', initiatedAt: '2026-12-09T00:30:00.000Z', scheduledFor: '2026-12-10T00:30:00.000Z' }), occurredAt: new Date('2026-12-13T05:00:00.000Z'),
    }, new Date('2026-12-13T05:00:00.000Z'))
    expect(late?.payment).toMatchObject({ paidAt: '2026-12-13T05:00:00.000Z', periodStart: '2026-12-13T05:00:00.000Z' })
  })
})

describe('waiting access before the first charge of a plain purchase (owner 31 Dec)', () => {
  // A plain purchase created after the first charge date fix: its checkout_created audit row carries the date sent.
  function newPlain(at = T0, sent = days(1, at)) {
    const memory = createMemoryBillingStore(() => at)
    const checkout = memory.seedCheckout({ price: yearly, subject, nextChargeAt: sent.toISOString(), firstChargeTimeSent: sent.toISOString() })
    return { ...memory, checkout, sent }
  }
  const active = (at: Date, nextScheduleDate: Date | null, fromApi = true) => ({ providerStatus: 'ACTIVE', occurredAt: at, nextScheduleDate, paymentMethod: 'upi', fromApi })

  it('gives the waiting days once: a later re-read of the same mandate (daily reconcile, webhook) never starts them again', async () => {
    const { store, checkout, currentRows, audits } = newPlain()
    const first = await applyMandateUpdate(store, checkout.id, active(T0, days(1)), T0)
    // Cashfree's date (T+1) + 3 days of grace.
    expect(first?.access?.periodEndsAt).toBe(days(4).toISOString())
    expect(first?.checkout.nextChargeAt).toBe(days(1).toISOString())

    // Within the window nothing changes; after it, no fresh window (today's rule would give another 8 days each time).
    expect((await applyMandateUpdate(store, checkout.id, active(days(2), days(1)), days(2)))?.access?.periodEndsAt).toBe(days(4).toISOString())
    for (const at of [days(5), days(6), days(26), days(60)]) {
      await expireAllLapsedAccess(store, at)
      const again = await applyMandateUpdate(store, checkout.id, active(at, days(1)), at)
      expect(again).toMatchObject({ access: null, note: 'waiting_access_already_given' })
      expect(currentRows(subject)).toHaveLength(0)
    }
    expect(audits.filter((entry) => entry.action === 'access_started')).toHaveLength(1)
    expect(audits.filter((entry) => entry.action === 'access_restored')).toHaveLength(0)

    // Cashfree's first charge succeeds late: the normal paid-through rules give the year (+ grace) from then.
    const paid = await applyMandatePayment(store, checkout.id, { payment: charge({ amountMinor: 100000, scheduledFor: days(1).toISOString(), initiatedAt: days(60).toISOString(), completedAt: days(61).toISOString() }), occurredAt: days(61) }, days(61))
    // Taken on 1 Dec 2026 (60 days late): a year from then, + 3 days of grace while auto-renew is on.
    expect(paid?.checkout.paidThroughAt).toBe('2027-12-01T06:00:00.000Z')
    expect(paid?.access).toMatchObject({ status: 'active', periodEndsAt: '2027-12-04T06:00:00.000Z' })
  })

  it('still covers a bank account (eNACH) mandate approved after 9 PM: Cashfree’s T+4/T+5 date plus 3 days of grace', async () => {
    // Started 22:00 IST: the date sent is T+2. Approved 23:30 IST the same day; Cashfree's eNACH date is T+5.
    const startedAt = new Date('2027-01-05T16:30:00.000Z')
    const { store, checkout, sent } = newPlain(startedAt, new Date('2027-01-07T16:45:00.000Z'))
    expect(sent.toISOString()).toBe('2027-01-07T16:45:00.000Z')
    const approvedAt = new Date('2027-01-05T18:00:00.000Z')
    const cashfreeDate = new Date('2027-01-10T16:45:00.000Z')
    const result = await applyMandateUpdate(store, checkout.id, { ...active(approvedAt, cashfreeDate), paymentMethod: 'enach' }, approvedAt)
    expect(Date.parse(result!.access!.periodEndsAt!)).toBeGreaterThanOrEqual(cashfreeDate.getTime() + 3 * 86_400_000)
    expect(result?.access?.periodEndsAt).toBe('2027-01-13T16:45:00.000Z')

    // The bank approves two days later instead, with T+4 counted from then: still covered.
    const slow = newPlain(startedAt, new Date('2027-01-07T16:45:00.000Z'))
    const bankApproved = new Date('2027-01-07T04:30:00.000Z')
    const slowDate = new Date('2027-01-11T04:30:00.000Z')
    const slowResult = await applyMandateUpdate(slow.store, slow.checkout.id, { ...active(bankApproved, slowDate), paymentMethod: 'enach' }, bankApproved)
    expect(slowResult?.access?.periodEndsAt).toBe('2027-01-14T04:30:00.000Z')
  })

  it('a late approval (after the date sent has passed) can never become a free period, whatever date Cashfree reports', async () => {
    const { store, checkout, audits, payments, currentRows } = newPlain()
    // Worst case: Cashfree answers with a first charge one whole year away.
    const approvedAt = days(5)
    const result = await applyMandateUpdate(store, checkout.id, active(approvedAt, days(366)), approvedAt)
    expect(result?.access?.periodEndsAt).toBe(days(13).toISOString())
    expect(result?.checkout.nextChargeAt).toBe(days(366).toISOString())
    expect(audits.filter((entry) => entry.action === 'first_charge_moved_by_cashfree')).toHaveLength(1)
    expect(audits.find((entry) => entry.action === 'first_charge_moved_by_cashfree')?.details).toMatchObject({ firstChargeTimeSent: days(1).toISOString(), nextScheduleDate: days(366).toISOString() })
    await expireAllLapsedAccess(store, days(14))
    expect(await applyMandateUpdate(store, checkout.id, active(days(14), days(366)), days(14))).toMatchObject({ access: null })
    expect(currentRows(subject)).toHaveLength(0)
    expect(audits.filter((entry) => entry.action === 'first_charge_moved_by_cashfree')).toHaveLength(1)
    // The ledger never raises a charge itself.
    expect(payments.size).toBe(0)

    // Cashfree keeps the date that has passed: the usual minimum (4 days from approval), once.
    const kept = newPlain()
    const keptResult = await applyMandateUpdate(kept.store, kept.checkout.id, active(days(5), days(1)), days(5))
    expect(keptResult?.access?.periodEndsAt).toBe(days(9).toISOString())
  })

  it('leaves every mandate created before the fix on today’s rule, including the rolling waiting days', async () => {
    // Before the fix: no first charge date, Cashfree schedules the yearly charge a year after approval.
    const memory = createMemoryBillingStore(() => T0)
    const old = memory.seedCheckout({ price: yearly, subject })
    const first = await applyMandateUpdate(memory.store, old.id, active(T0, days(365)), T0)
    expect(first?.access?.periodEndsAt).toBe(days(8).toISOString())
    expect(first?.checkout.nextChargeAt).toBe(days(365).toISOString())
    await expireAllLapsedAccess(memory.store, days(9))
    const again = await applyMandateUpdate(memory.store, old.id, active(days(9), days(365)), days(9))
    expect(again?.access?.periodEndsAt).toBe(days(17).toISOString())
    expect(again?.checkout).toMatchObject({ status: 'active', nextChargeAt: days(365).toISOString(), cancelledAt: null })
    expect(memory.payments.size).toBe(0)
    expect(memory.audits.some((entry) => entry.action === 'first_charge_moved_by_cashfree')).toBe(false)
  })

  it('trials and coupon free time still use their paid-through date, never the once-only rule', async () => {
    const memory = createMemoryBillingStore(() => T0)
    const coupon = memory.seedCheckout({ price: monthly, subject, startsAt: days(60), couponFreeUntil: days(60).toISOString() })
    const result = await applyMandateUpdate(memory.store, coupon.id, active(T0, days(60)), T0)
    expect(result?.access?.periodEndsAt).toBe(days(63).toISOString())
    expect(result?.checkout.paidThroughAt).toBe(days(60).toISOString())
  })
})
