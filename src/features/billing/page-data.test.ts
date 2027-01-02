import { describe, expect, it, vi } from 'vitest'
import { loadCheckoutNotice, loadPlanBillingView } from './page-data'
import type { SubjectBilling, SubscriptionRepository } from './subscription-repository'
import { testPrice } from './testing/memory-billing-store'

vi.mock('@/features/admin/mfa-gate', () => ({ canUsePlatformAdminAuthority: async () => false }))

const subject = { kind: 'profile' as const, profileId: '33333333-3333-4333-8333-333333333333' }
const NOW = new Date('2027-01-09T04:30:00.000Z')
const billing: SubjectBilling = { access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [], trial: null }

function repository() {
  return {
    getSubjectBilling: vi.fn(async () => billing),
    listActivePrices: vi.fn(async () => [testPrice({ amountMinor: 9900 }), testPrice({ id: 'y', interval: 'year', amountMinor: 99900 })]),
    getActivePrice: vi.fn(async () => null),
  } as unknown as SubscriptionRepository
}

const service = { isConfigured: async () => ({ configured: true as const, environment: 'sandbox' as const }) }

describe('loadPlanBillingView: the free trial on offer (auto-pay trials, PR 4)', () => {
  it('asks for the subject’s offer with the billing state it already read, and shows it', async () => {
    const repo = repository()
    const loadOffer = vi.fn(async () => ({ offer: { kind: 'mandate' as const, endsAt: new Date('2027-02-09T04:30:00.000Z') }, refundWindow48h: false }))
    const view = await loadPlanBillingView(subject, { repository: repo, service, now: NOW, loadOffer })
    expect(loadOffer).toHaveBeenCalledWith(subject, { now: NOW, billing })
    expect(repo.getSubjectBilling).toHaveBeenCalledTimes(1)
    expect(view.trial.offer).toMatchObject({ kind: 'mandate', freeUntil: '9 Feb 2027', cancelBy: '7 Feb 2027', buttonLabel: 'Start your 1-month free trial' })
  })

  it('shows outside India as no trial, with the neutral line', async () => {
    const view = await loadPlanBillingView(subject, { repository: repository(), service, now: NOW, loadOffer: async () => ({ offer: { kind: 'none', reason: 'outside_india' }, refundWindow48h: false }) })
    expect(view.trial).toMatchObject({ canStart: false, offer: { kind: 'none', reason: 'outside_india' } })
    expect(view.actions.choosePlan).toBe(true)
  })

  it('falls back to the switch-date rules when the offer cannot be loaded', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const after = await loadPlanBillingView(subject, { repository: repository(), service, now: NOW, loadOffer: async () => { throw new Error('down') } })
    expect(after.trial.offer).toMatchObject({ kind: 'mandate', freeUntil: '9 Feb 2027' })
    const before = await loadPlanBillingView(subject, { repository: repository(), service, now: new Date('2026-12-13T06:00:00.000Z'), loadOffer: async () => { throw new Error('down') } })
    expect(before.trial.offer).toEqual({ kind: 'no_payment' })
    expect(error).toHaveBeenCalledWith('billing_trial_offer_unavailable', { message: 'down' })
    error.mockRestore()
  })
})

describe('loadCheckoutNotice: the banner after returning from Cashfree (owner 31 Dec, rule 4)', () => {
  it('a new payment method set aside because the earlier payment went through says so, word for word', async () => {
    const checkoutId = '0f7e5b1c-1111-4111-8111-000000000002'
    const setAside = { id: checkoutId, subject, planCode: 'creator_pro', status: 'replaced', activatedAt: null, replacesCheckoutId: '0f7e5b1c-1111-4111-8111-000000000001', nextChargeAt: null }
    const repo = { getCheckout: vi.fn(async () => setAside) } as unknown as SubscriptionRepository
    await expect(loadCheckoutNotice(checkoutId, subject, repo)).resolves.toEqual({
      checkoutId,
      notice: {
        state: 'active',
        title: 'Creator Pro continues',
        message: 'Your earlier payment went through, so your plan continues and you were not charged again. You can change your payment method now; the new one will start when this period ends.',
      },
    })
    const usual = { getCheckout: vi.fn(async () => ({ ...setAside, activatedAt: '2026-12-01T00:00:00.000Z' })) } as unknown as SubscriptionRepository
    await expect(loadCheckoutNotice(checkoutId, subject, usual)).resolves.toMatchObject({ notice: { state: 'closed' } })
  })
})
