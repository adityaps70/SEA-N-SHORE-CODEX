import { describe, expect, it } from 'vitest'
import { buildPlanBillingView, formatBillingDate } from './billing-view'
import { foundingCurrentPlan, foundingCurrentPlanLine } from './founding-member-current-plan'
import type { SubjectBilling } from './subscription-repository'
import type { AccessRecord, CheckoutRecord } from './subscription-types'
import { testPrice } from './testing/memory-billing-store'

const NOW = new Date('2027-01-05T06:00:00.000Z')
const profileId = '33333333-3333-4333-8333-333333333333'
const prices = [testPrice(), testPrice({ id: 'y', interval: 'year', amountMinor: 100000 })]
const YEAR_END = '2027-11-01T06:00:00.000Z'

const access = (overrides: Partial<AccessRecord> = {}): AccessRecord => ({
  id: 'a1', subject: { kind: 'profile', profileId }, planCode: 'creator_pro', status: 'active', billingProvider: 'cashfree',
  providerSubscriptionId: 'snss_c1', periodStartedAt: '2026-11-01T06:00:00.000Z', periodEndsAt: YEAR_END,
  cancelAtPeriodEnd: false, createdAt: '2026-11-01T06:00:00.000Z', updatedAt: '2026-11-01T06:00:00.000Z',
  ...overrides,
})
const checkout = (overrides: Partial<CheckoutRecord> = {}): CheckoutRecord => ({
  id: 'c1', subject: { kind: 'profile', profileId }, createdBy: profileId, planCode: 'creator_pro', planPriceId: 'y',
  interval: 'year', amountMinor: 100000, currency: 'INR', environment: 'sandbox', providerSubscriptionId: 'snss_c1', cfSubscriptionId: null,
  sessionId: null, status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi', startsAt: null, couponFreeUntil: null, nextChargeAt: YEAR_END,
  paidThroughAt: YEAR_END, replacesCheckoutId: null, failureReason: null, lastCheckedAt: null, lastStatusEventAt: null,
  activatedAt: '2026-11-01T06:00:00.000Z', cancelledAt: null, createdAt: '2026-11-01T06:00:00.000Z', updatedAt: '2026-11-01T06:00:00.000Z',
  ...overrides,
})
const view = (input: Partial<SubjectBilling>) =>
  buildPlanBillingView({ plan: 'creator_pro', billing: { access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [], trial: null, ...input }, prices, configured: true, now: NOW })

describe('the plan named in the Founding Member note (owner, 29 Dec 2026)', () => {
  it('a yearly member: Creator Pro yearly and the end of the paid year', () => {
    const plan = foundingCurrentPlan(view({ access: access(), accessIsCurrent: true, checkout: checkout() }))
    expect(plan).toEqual({ name: 'Creator Pro yearly', endsOn: expect.any(String) })
    expect(plan!.endsOn).toContain('2027')
    expect(foundingCurrentPlanLine(plan!)).toBe(`Your plan now: Creator Pro yearly, until ${plan!.endsOn}.`)
  })

  it('a trial member: the free trial and the day it ends', () => {
    const trialEnds = '2027-01-20T06:00:00.000Z'
    const plan = foundingCurrentPlan(view({ access: access({ status: 'trialing', billingProvider: 'trial', providerSubscriptionId: 'trial_t1', periodEndsAt: trialEnds }), accessIsCurrent: true }))
    expect(plan).toEqual({ name: 'Creator Pro free trial', endsOn: formatBillingDate(trialEnds) })
  })

  it('a plan given by the team is named as such', () => {
    const plan = foundingCurrentPlan(view({ access: access({ billingProvider: 'manual', providerSubscriptionId: null }), accessIsCurrent: true }))
    expect(plan?.name).toBe('Creator Pro (given by the Sea N Shore team)')
  })

  it('a member with no plan gets no note', () => {
    expect(foundingCurrentPlan(view({}))).toBeNull()
  })

  it('says "no end date" when there is none', () => {
    expect(foundingCurrentPlanLine({ name: 'Creator Pro (given by the Sea N Shore team)', endsOn: null })).toBe('Your plan now: Creator Pro (given by the Sea N Shore team), with no end date.')
  })
})
