import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  user: { id: '33333333-3333-4333-8333-333333333333', cognitoSub: 'sub', email: 'meera@example.com' },
  access: null as unknown,
  startCheckout: vi.fn(),
  refreshCheckout: vi.fn(),
  cancelAutoRenew: vi.fn(),
  restartCheckout: vi.fn(),
  previewCoupon: vi.fn(),
  getCheckout: vi.fn(),
  revalidatePath: vi.fn(),
  isPlatformAdmin: vi.fn(async () => false),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: async () => mocks.user }))
vi.mock('@/features/admin/mfa-gate', () => ({ canUsePlatformAdminAuthority: mocks.isPlatformAdmin }))
vi.mock('@/features/access/server', () => ({ getAccessContext: async () => mocks.access }))
vi.mock('./repository', () => ({ billingRepository: { getOrganizationBillingOverview: async () => ({ company: { name: 'Sea Academy' } }) } }))
vi.mock('./subscription-repository', () => ({ subscriptionRepository: { getCheckout: mocks.getCheckout } }))
vi.mock('./subscription-service', async (importOriginal) => {
  const original = await importOriginal() as Record<string, unknown>
  return {
    ...original,
    subscriptionService: {
      startCheckout: mocks.startCheckout,
      refreshCheckout: mocks.refreshCheckout,
      cancelAutoRenew: mocks.cancelAutoRenew,
      restartCheckout: mocks.restartCheckout,
      previewCoupon: mocks.previewCoupon,
    },
  }
})

import { cancelAutoRenewAction, checkPlanCheckoutAction, previewPlanCouponAction, reopenPlanCheckoutAction, restartPlanCheckoutAction, startPlanCheckoutAction } from './actions'
import { AlreadySubscribedError, FoundingMemberOrderOpenError, PlanChangeNotNowError, BillingGatewayError, BillingNotConfiguredError, ContactDetailsRequiredError, CouponRefusedError, NothingToCancelError, PlanPriceUnavailableError } from './subscription-service'
import { autoPaySetupLines } from './checkout-messages'
import { TrialNotAvailableError } from './trials'

const companyId = '55555555-5555-4555-8555-555555555555'
const checkoutId = '0f7e5b1c-1111-4111-8111-111111111111'

function accessWith(role: string | null, verified = true, accountActive = true) {
  return {
    personalPlan: 'free',
    personalEntitlements: [],
    verifications: [],
    accountActive,
    organizationMemberships: role ? [{ companyId, plan: 'free', role, verified, entitlements: [] }] : [],
  }
}

function checkoutRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: checkoutId, subject: { kind: 'profile', profileId: mocks.user.id }, planCode: 'creator_pro', interval: 'month', amountMinor: 10000,
    status: 'created', nextChargeAt: null, paidThroughAt: null, ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.access = accessWith(null)
})

describe('starting a plan checkout', () => {
  it('starts Creator Pro for the signed-in member only', async () => {
    mocks.startCheckout.mockResolvedValue({ checkoutId, subscriptionSessionId: 'sub_session_1', mode: 'sandbox', amountMinor: 10000, interval: 'month', startsAt: null })
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })).resolves.toEqual({ ok: true, checkoutId, subscriptionSessionId: 'sub_session_1', mode: 'sandbox', firstCharge: null, coupon: null })
    expect(mocks.startCheckout).toHaveBeenCalledWith(expect.objectContaining({ subject: { kind: 'profile', profileId: mocks.user.id }, interval: 'month' }))
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/settings/billing')
  })

  it('returns the scheduled first charge (amount and date) when Cashfree will take the ₹1 check (owner 30 Nov)', async () => {
    mocks.startCheckout.mockResolvedValue({ checkoutId, subscriptionSessionId: 's', mode: 'sandbox', amountMinor: 99900, interval: 'year', startsAt: '2027-01-31T18:30:00.000Z' })
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'year' }))
      .resolves.toMatchObject({ ok: true, firstCharge: { amountLabel: '₹999', on: '1 Feb 2027' } })
  })

  it('owner 31 Dec: a new auto-pay refused while the current one may still take a payment says why, plainly', async () => {
    const messages: Record<string, string> = {}
    for (const code of ['payment_due', 'payment_in_progress', 'payment_unconfirmed'] as const) {
      mocks.startCheckout.mockRejectedValueOnce(new PlanChangeNotNowError(code))
      const result = await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'year' })
      expect(result.ok).toBe(false)
      messages[code] = result.ok ? '' : result.error
    }
    expect(messages).toEqual({
      payment_due: 'Your plan’s next payment is due within 3 days. So that you’re never charged twice, you can make this change once that payment has gone through. Nothing new was set up.',
      payment_in_progress: 'A payment on your current auto-pay is still being processed. So that you’re never charged twice, please try again once it has gone through or failed. Nothing new was set up.',
      payment_unconfirmed: 'We couldn’t check your current auto-pay just now. Nothing new was set up and no money was taken. Please try again in a few minutes.',
    })
  })

  it('Founding Member review (1 Jan 2027): no Creator Pro auto-pay while a Founding Member payment is open or paid, said plainly', async () => {
    const messages: Record<string, string> = {}
    for (const code of ['open', 'paid'] as const) {
      mocks.startCheckout.mockRejectedValueOnce(new FoundingMemberOrderOpenError(code))
      const result = await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })
      expect(result.ok).toBe(false)
      messages[code] = result.ok ? '' : result.error
    }
    expect(messages).toEqual({
      open: 'Your Founding Member payment is still open. Finish it, or wait about 30 minutes for it to close, before setting up Creator Pro. Nothing new was set up.',
      paid: 'You’ve paid for the Founding Member plan, which includes Creator Pro for life, so there is nothing to set up here. If that payment is being refunded, you can set up Creator Pro once the refund is complete. Nothing new was set up.',
    })
  })

  it('owner 31 Dec: a plain purchase is told "on or after" the first charge date sent, with the ₹1 check', async () => {
    mocks.startCheckout.mockResolvedValue({ checkoutId, subscriptionSessionId: 's', mode: 'sandbox', amountMinor: 99900, interval: 'year', startsAt: null, firstChargeAt: '2027-01-06T06:15:00.000Z' })
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'year' }))
      .resolves.toMatchObject({ ok: true, firstCharge: { amountLabel: '₹999', on: '6 Jan 2027', onOrAfter: true, limitLabel: '₹999', per: 'per year' } })
  })

  it('lets only an owner or administrator buy Organization Pro, and only for a verified organization', async () => {
    mocks.access = accessWith('recruiter')
    const recruiter = await startPlanCheckoutAction({ target: { kind: 'organization', companyId }, interval: 'year' })
    expect(recruiter).toEqual({ ok: false, error: 'Only the organization’s owner or an administrator can manage its plan.' })

    mocks.access = accessWith('owner', false)
    const unverified = await startPlanCheckoutAction({ target: { kind: 'organization', companyId }, interval: 'year' })
    expect(unverified.ok).toBe(false)
    expect(!unverified.ok && unverified.error).toContain('once your organization is verified')

    mocks.access = accessWith(null)
    const stranger = await startPlanCheckoutAction({ target: { kind: 'organization', companyId }, interval: 'year' })
    expect(stranger.ok).toBe(false)
    expect(mocks.startCheckout).not.toHaveBeenCalled()

    mocks.access = accessWith('administrator')
    mocks.startCheckout.mockResolvedValue({ checkoutId, subscriptionSessionId: 's', mode: 'production', amountMinor: 2000000, interval: 'year', startsAt: null })
    await expect(startPlanCheckoutAction({ target: { kind: 'organization', companyId }, interval: 'year' })).resolves.toMatchObject({ ok: true })
    expect(mocks.startCheckout).toHaveBeenCalledWith(expect.objectContaining({ subject: { kind: 'company', companyId }, label: 'Sea Academy' }))
  })

  it('refuses restricted accounts and bad input', async () => {
    mocks.access = accessWith(null, true, false)
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })).resolves.toMatchObject({ ok: false })
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'week' as 'month' })).resolves.toEqual({ ok: false, error: 'Choose monthly, half-yearly or yearly, then try again.' })
    expect(mocks.startCheckout).not.toHaveBeenCalled()
  })

  it('turns every failure into a clear message', async () => {
    mocks.startCheckout.mockRejectedValueOnce(new BillingNotConfiguredError())
    const off = await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })
    expect(!off.ok && off.error).toContain('Nothing can be charged until it is ready')

    mocks.startCheckout.mockRejectedValueOnce(new ContactDetailsRequiredError({ phone: true, email: false }))
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })).resolves.toMatchObject({ ok: false, needsContact: { phone: true, email: false } })

    mocks.startCheckout.mockRejectedValueOnce(new AlreadySubscribedError('same_plan_renewing'))
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })).resolves.toEqual({ ok: false, error: 'You already have this plan on auto-renew. Nothing new was set up.' })

    mocks.startCheckout.mockRejectedValueOnce(new BillingGatewayError('Plan limit reached.'))
    const gateway = await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })
    expect(!gateway.ok && gateway.error).toBe('Our payment partner couldn’t start auto-pay just now (Plan limit reached). No money was taken. Please try again in a few minutes.')

    mocks.startCheckout.mockRejectedValueOnce(new BillingGatewayError('Profile is inactive', 'subscriptions_unavailable'))
    const unavailable = await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })
    expect(!unavailable.ok && unavailable.error).toBe('Auto-pay isn’t available yet. We’re finishing setup with our payment provider — please try again later or contact info@beaufortmarine.in.')

    mocks.startCheckout.mockRejectedValueOnce(new Error('boom'))
    const unknown = await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })
    expect(!unknown.ok && unknown.error).toContain('No money was taken')
  })
})

describe('checking a checkout', () => {
  it('answers from the server state for the owner of the checkout', async () => {
    mocks.getCheckout.mockResolvedValue(checkoutRecord())
    mocks.refreshCheckout.mockResolvedValue(checkoutRecord({ status: 'active', nextChargeAt: '2026-10-03T06:00:00.000Z' }))
    const result = await checkPlanCheckoutAction(checkoutId)
    expect(result).toMatchObject({ state: 'active', title: 'Creator Pro is active' })
  })

  it('rule 4 (owner 31 Dec): a new payment method set aside because the earlier payment went through says so, word for word', async () => {
    mocks.getCheckout.mockResolvedValue(checkoutRecord())
    mocks.refreshCheckout.mockResolvedValue(checkoutRecord({ status: 'replaced', activatedAt: null, replacesCheckoutId: '44444444-4444-4444-8444-444444444444' }))
    await expect(checkPlanCheckoutAction(checkoutId)).resolves.toEqual({
      state: 'active',
      title: 'Creator Pro continues',
      message: 'Your earlier payment went through, so your plan continues and you were not charged again. You can change your payment method now; the new one will start when this period ends.',
    })
    // A mandate replaced the usual way (it was active before) keeps the usual "closed" answer.
    mocks.refreshCheckout.mockResolvedValue(checkoutRecord({ status: 'replaced', activatedAt: '2026-09-01T06:00:00.000Z', replacesCheckoutId: null }))
    await expect(checkPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ state: 'closed' })
  })

  it('"Use a different payment method" asks the server for the same plan on a new mandate (owner 31 Dec)', async () => {
    await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month', paymentMethodChange: true })
    expect(mocks.startCheckout).toHaveBeenLastCalledWith(expect.objectContaining({ interval: 'month', paymentMethodChange: true }))
    await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })
    expect(mocks.startCheckout.mock.calls.at(-1)![0]).not.toHaveProperty('paymentMethodChange')
  })

  it('never reveals someone else’s checkout', async () => {
    mocks.getCheckout.mockResolvedValue(checkoutRecord({ subject: { kind: 'profile', profileId: '99999999-9999-4999-8999-999999999999' } }))
    await expect(checkPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ state: 'unknown' })
    expect(mocks.refreshCheckout).not.toHaveBeenCalled()

    mocks.getCheckout.mockResolvedValue(checkoutRecord({ subject: { kind: 'company', companyId } }))
    mocks.access = accessWith('member')
    await expect(checkPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ state: 'unknown', title: 'You can’t view this plan' })
    await expect(checkPlanCheckoutAction('not-a-uuid')).resolves.toMatchObject({ state: 'unknown' })
  })

  it('keeps waiting (without error) when Cashfree cannot be reached', async () => {
    mocks.getCheckout.mockResolvedValue(checkoutRecord())
    mocks.refreshCheckout.mockRejectedValue(new Error('provider_unreachable'))
    await expect(checkPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ state: 'unknown' })
  })
})

describe('cancelling auto-renew', () => {
  it('reports the last day of access', async () => {
    mocks.cancelAutoRenew.mockResolvedValue({ changed: true, followUps: [], checkout: checkoutRecord({ status: 'cancelled', paidThroughAt: '2026-11-01T06:00:00.000Z' }), access: { status: 'active', periodEndsAt: '2026-11-01T06:00:00.000Z' } })
    const result = await cancelAutoRenewAction({ target: { kind: 'personal' } })
    expect(result.ok && result.message).toMatch(/^Auto-renew is off\. Creator Pro stays active until .+, and nothing more will be charged\.$/)
  })

  it('checks the organization role on the server and explains failures', async () => {
    mocks.access = accessWith('event_manager')
    await expect(cancelAutoRenewAction({ target: { kind: 'organization', companyId } })).resolves.toMatchObject({ ok: false })
    expect(mocks.cancelAutoRenew).not.toHaveBeenCalled()

    mocks.cancelAutoRenew.mockRejectedValueOnce(new NothingToCancelError())
    await expect(cancelAutoRenewAction({ target: { kind: 'personal' } })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('already off') })
    mocks.cancelAutoRenew.mockRejectedValueOnce(new BillingGatewayError(null))
    await expect(cancelAutoRenewAction({ target: { kind: 'personal' } })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('auto-renew is still on') })
  })
})

describe('an unfinished auto-pay setup (owner 30 Nov)', () => {
  it('"Start again" cancels only the member’s own setup and explains what happened', async () => {
    mocks.getCheckout.mockResolvedValue(checkoutRecord())
    mocks.restartCheckout.mockResolvedValue({ outcome: 'cancelled', checkout: checkoutRecord({ status: 'cancelled' }) })
    await expect(restartPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ ok: true, state: 'restarted', title: 'The unfinished setup was cancelled' })
    expect(mocks.restartCheckout).toHaveBeenCalledWith({ checkoutId, actorProfileId: mocks.user.id })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/settings/billing')

    mocks.restartCheckout.mockResolvedValue({ outcome: 'active', checkout: checkoutRecord({ status: 'active' }) })
    await expect(restartPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ ok: true, state: 'active' })

    mocks.restartCheckout.mockClear()
    mocks.getCheckout.mockResolvedValue(checkoutRecord({ subject: { kind: 'profile', profileId: '99999999-9999-4999-8999-999999999999' } }))
    await expect(restartPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ ok: false })
    await expect(restartPlanCheckoutAction('not-a-uuid')).resolves.toMatchObject({ ok: false })
    expect(mocks.restartCheckout).not.toHaveBeenCalled()
  })

  it('"Start again" changes nothing when Cashfree does not confirm the cancellation', async () => {
    mocks.getCheckout.mockResolvedValue(checkoutRecord())
    mocks.restartCheckout.mockRejectedValue(new BillingGatewayError(null))
    const result = await restartPlanCheckoutAction(checkoutId)
    expect(!result.ok && result.error).toContain('nothing was changed')
  })

  it('"Reopen Cashfree window" returns the saved session of the member’s own unfinished setup only', async () => {
    mocks.getCheckout.mockResolvedValue(checkoutRecord({ sessionId: 'sub_session_9', environment: 'sandbox', startsAt: '2027-01-31T18:30:00.000Z', amountMinor: 9900 }))
    await expect(reopenPlanCheckoutAction(checkoutId)).resolves.toEqual({
      ok: true, checkoutId, subscriptionSessionId: 'sub_session_9', mode: 'sandbox', firstCharge: { amountLabel: '₹99', on: '1 Feb 2027', limitLabel: '₹99', per: 'per month' },
    })
    mocks.getCheckout.mockResolvedValue(checkoutRecord({ sessionId: 'sub_session_9', environment: 'sandbox', status: 'cancelled' }))
    await expect(reopenPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ ok: false })
    mocks.getCheckout.mockResolvedValue(checkoutRecord({ sessionId: 'sub_session_9', environment: 'sandbox', subject: { kind: 'profile', profileId: '99999999-9999-4999-8999-999999999999' } }))
    await expect(reopenPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ ok: false })
  })

  it('owner 31 Dec: reopens a plain purchase while its first charge date is ahead, never after it has passed', async () => {
    const ahead = new Date(Date.now() + 86_400_000).toISOString()
    mocks.getCheckout.mockResolvedValue(checkoutRecord({ sessionId: 'sub_session_9', environment: 'sandbox', startsAt: null, nextChargeAt: ahead, amountMinor: 9900 }))
    await expect(reopenPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ ok: true, firstCharge: { amountLabel: '₹99', onOrAfter: true } })
    mocks.getCheckout.mockResolvedValue(checkoutRecord({ sessionId: 'sub_session_9', environment: 'sandbox', startsAt: null, nextChargeAt: new Date(Date.now() - 60_000).toISOString() }))
    await expect(reopenPlanCheckoutAction(checkoutId)).resolves.toEqual({ ok: false, error: 'This setup can’t be reopened any more. Select “Start again” to set up auto-pay afresh.' })
    // A setup from before the fix (no date) reopens as before, with no notice.
    mocks.getCheckout.mockResolvedValue(checkoutRecord({ sessionId: 'sub_session_9', environment: 'sandbox', startsAt: null, nextChargeAt: null }))
    await expect(reopenPlanCheckoutAction(checkoutId)).resolves.toMatchObject({ ok: true, firstCharge: null })
  })
})

describe('plan coupons (owner 30 Nov)', () => {
  it('previews a code with the date and plan price the checkout will use', async () => {
    mocks.previewCoupon.mockResolvedValue({
      ok: true, firstChargeAt: '2027-02-28T18:30:00.000Z',
      terms: { code: 'WELCOME3', label: '3 extra months free', freeUntil: new Date('2027-02-28T18:30:00.000Z'), amountMinor: 9900 },
    })
    await expect(previewPlanCouponAction({ target: { kind: 'personal' }, interval: 'month', code: 'welcome3' })).resolves.toEqual({
      ok: true, code: 'WELCOME3', label: '3 extra months free',
      line: '3 extra months free: free until 1 Mar 2027, then ₹99 per month.',
      firstCharge: { amountLabel: '₹99', on: '1 Mar 2027', limitLabel: '₹99', per: 'per month' },
    })
    expect(mocks.previewCoupon).toHaveBeenCalledWith({ subject: { kind: 'profile', profileId: mocks.user.id }, interval: 'month', code: 'welcome3' })
  })

  it('explains a refused code, and refuses a preview for someone who may not buy', async () => {
    mocks.previewCoupon.mockResolvedValue({ ok: false, refusal: 'already_used' })
    await expect(previewPlanCouponAction({ target: { kind: 'personal' }, interval: 'month', code: 'ONCE' }))
      .resolves.toEqual({ ok: false, error: 'You’ve already used this code the most times allowed.' })
    mocks.access = accessWith('recruiter')
    await expect(previewPlanCouponAction({ target: { kind: 'organization', companyId }, interval: 'year', code: 'ONCE' })).resolves.toMatchObject({ ok: false })
  })

  it('passes the code to the checkout and reports a refusal without setting anything up', async () => {
    mocks.startCheckout.mockResolvedValue({ checkoutId, subscriptionSessionId: 's', mode: 'sandbox', amountMinor: 9900, interval: 'month', startsAt: '2027-02-28T18:30:00.000Z', coupon: { code: 'WELCOME3', label: '3 extra months free', freeUntil: '2027-02-28T18:30:00.000Z' } })
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month', couponCode: 'WELCOME3' }))
      .resolves.toMatchObject({ ok: true, firstCharge: { amountLabel: '₹99', on: '1 Mar 2027' }, coupon: { code: 'WELCOME3', label: '3 extra months free' } })
    expect(mocks.startCheckout).toHaveBeenCalledWith(expect.objectContaining({ couponCode: 'WELCOME3' }))

    mocks.startCheckout.mockRejectedValue(new CouponRefusedError('wrong_interval'))
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'year', couponCode: 'MONTHLY' }))
      .resolves.toEqual({ ok: false, error: 'This code isn’t for yearly billing. Choose another payment interval.', couponRefused: true })
  })

  it('Part B: previews a percentage off with the discounted price, singular or plural, and from when after a trial', async () => {
    const terms = { code: 'TWENTY', label: '20% off the first 3 yearly payments', freeUntil: new Date('2026-10-01T06:00:00.000Z'), amountMinor: 99900, discount: { percentOff: 20, amountMinor: 79900, payments: 3 } }
    mocks.previewCoupon.mockResolvedValue({ ok: true, firstChargeAt: null, terms })
    await expect(previewPlanCouponAction({ target: { kind: 'personal' }, interval: 'year', code: 'twenty' })).resolves.toEqual({
      ok: true, code: 'TWENTY', label: '20% off the first 3 yearly payments', discount: true,
      line: '20% off: ₹799 for your first 3 yearly payments, then ₹999 a year.',
      firstCharge: { amountLabel: '₹799', on: null, discounted: true, discountPayments: 3, limitLabel: '₹999', per: 'per year' },
    })
    mocks.previewCoupon.mockResolvedValue({ ok: true, firstChargeAt: '2027-02-28T18:30:00.000Z', terms: { ...terms, discount: { ...terms.discount, payments: 1 } } })
    await expect(previewPlanCouponAction({ target: { kind: 'personal' }, interval: 'year', code: 'twenty' })).resolves.toMatchObject({
      line: '20% off: ₹799 for your first yearly payment from 1 Mar 2027, then ₹999 a year.',
      firstCharge: { amountLabel: '₹799', on: '1 Mar 2027', discounted: true },
    })
  })

  it('Part B: tells the member before Cashfree opens that ₹1 is a check and the first payment is the discounted price', async () => {
    mocks.startCheckout.mockResolvedValue({
      checkoutId, subscriptionSessionId: 's', mode: 'sandbox', amountMinor: 99900, interval: 'year', startsAt: null,
      coupon: { code: 'TWENTY', label: '20% off the first 3 yearly payments', freeUntil: '2026-10-01T06:00:00.000Z' },
      chargeMode: 'merchant', couponAmountMinor: 79900, couponPayments: 3,
    })
    const started = await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'year', couponCode: 'TWENTY' })
    expect(started).toMatchObject({ ok: true, firstCharge: { amountLabel: '₹799', on: null, discounted: true, discountPayments: 3, limitLabel: '₹999', per: 'per year' } })
    // Owner (7 Dec): the three lines say the ₹1 check, the full price as the UPI limit, and the discounted first payment.
    expect(started.ok && started.firstCharge && autoPaySetupLines(started.firstCharge)).toEqual([
      'Cashfree takes ₹1 now to check your auto-pay. It’s refunded in 3–5 working days.',
      'Your UPI app will show up to ₹999 per year (the full price). We only take ₹799 for the first 3 payments and email you before each one.',
      'Your first real payment of ₹799 is taken about a day after you approve auto-pay.',
      'Paying from a bank account? There’s no ₹1 check. Your bank takes a few working days to approve the auto-pay. We’ll email you once it’s approved, and your first payment is taken after that.',
    ])
  })
})

describe('admin-only daily test prices (owner 2 Dec)', () => {
  const started = { checkoutId, subscriptionSessionId: 's', mode: 'sandbox', amountMinor: 1000, interval: 'day', startsAt: null, coupon: null }

  it('lets only a platform administrator use the daily test price, checked on the server for every checkout and preview', async () => {
    mocks.startCheckout.mockResolvedValue(started)
    mocks.isPlatformAdmin.mockResolvedValue(false)
    await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'day' })
    expect(mocks.startCheckout).toHaveBeenLastCalledWith(expect.objectContaining({ interval: 'day', allowAdminOnlyPrices: false }))
    expect(mocks.isPlatformAdmin).toHaveBeenCalledWith(mocks.user.id)

    mocks.isPlatformAdmin.mockResolvedValue(true)
    await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'day' })
    expect(mocks.startCheckout).toHaveBeenLastCalledWith(expect.objectContaining({ interval: 'day', allowAdminOnlyPrices: true }))

    mocks.previewCoupon.mockResolvedValue({ ok: false, refusal: 'not_found' })
    await previewPlanCouponAction({ target: { kind: 'personal' }, interval: 'day', code: 'HALF2' })
    expect(mocks.previewCoupon).toHaveBeenLastCalledWith(expect.objectContaining({ interval: 'day', allowAdminOnlyPrices: true }))
    mocks.isPlatformAdmin.mockResolvedValue(false)
    await previewPlanCouponAction({ target: { kind: 'personal' }, interval: 'day', code: 'HALF2' })
    expect(mocks.previewCoupon).toHaveBeenLastCalledWith(expect.objectContaining({ allowAdminOnlyPrices: false }))
  })

  it('never asks about administrators for member intervals, and never allows a test price there', async () => {
    mocks.isPlatformAdmin.mockClear()
    mocks.startCheckout.mockResolvedValue({ ...started, interval: 'month', amountMinor: 9900 })
    await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })
    expect(mocks.startCheckout).toHaveBeenLastCalledWith(expect.objectContaining({ interval: 'month', allowAdminOnlyPrices: false }))
    expect(mocks.isPlatformAdmin).not.toHaveBeenCalled()
    // A refused test price reads as an unavailable plan.
    mocks.startCheckout.mockRejectedValue(new PlanPriceUnavailableError())
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'day' })).resolves.toMatchObject({ ok: false, error: expect.stringContaining('isn’t available') })
  })
})

describe('auto-pay free trials (PR 4)', () => {
  // A trial started on 9 Jan 2027 at 10:00 IST is free until 9 Feb 2027, 10:00 IST (the service fixes it).
  const TRIAL_UNTIL = '2027-02-09T04:30:00.000Z'

  afterEach(() => vi.useRealTimers())

  it('starts the trial checkout with the same authorization and returns the dates it fixed', async () => {
    mocks.startCheckout.mockResolvedValue({ checkoutId, subscriptionSessionId: 's', mode: 'sandbox', amountMinor: 9900, interval: 'month', startsAt: TRIAL_UNTIL, coupon: null, trialUntil: TRIAL_UNTIL })
    const result = await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month', trial: true })
    expect(result).toMatchObject({
      ok: true,
      firstCharge: { amountLabel: '₹99', on: '9 Feb 2027', limitLabel: '₹99', per: 'per month' },
      trial: { trialEndsOn: '9 Feb 2027', firstChargeOn: '9 Feb 2027', cancelBy: '7 Feb 2027' },
    })
    expect(mocks.startCheckout).toHaveBeenCalledWith(expect.objectContaining({ subject: { kind: 'profile', profileId: mocks.user.id }, interval: 'month', trial: true }))
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/settings/billing')
  })

  it('names the later first payment and its cancel-by day when a free-time coupon follows the trial', async () => {
    mocks.startCheckout.mockResolvedValue({
      checkoutId, subscriptionSessionId: 's', mode: 'sandbox', amountMinor: 9900, interval: 'month', startsAt: '2027-03-09T04:30:00.000Z',
      coupon: { code: 'WELCOME1', label: '1 extra month free', freeUntil: '2027-03-09T04:30:00.000Z' }, trialUntil: TRIAL_UNTIL,
    })
    await expect(startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month', trial: true, couponCode: 'WELCOME1' }))
      .resolves.toMatchObject({ ok: true, trial: { trialEndsOn: '9 Feb 2027', firstChargeOn: '9 Mar 2027', cancelBy: '7 Mar 2027' } })
  })

  it('never passes `trial` for a plain checkout', async () => {
    mocks.startCheckout.mockResolvedValue({ checkoutId, subscriptionSessionId: 's', mode: 'sandbox', amountMinor: 9900, interval: 'month', startsAt: null })
    const result = await startPlanCheckoutAction({ target: { kind: 'personal' }, interval: 'month' })
    expect(result).not.toHaveProperty('trial')
    expect(mocks.startCheckout.mock.calls[0]![0]).not.toHaveProperty('trial')
  })

  it('checks the organization role and verification before a trial checkout, like any checkout', async () => {
    mocks.access = accessWith('recruiter')
    await expect(startPlanCheckoutAction({ target: { kind: 'organization', companyId }, interval: 'month', trial: true }))
      .resolves.toEqual({ ok: false, error: 'Only the organization’s owner or an administrator can manage its plan.' })
    mocks.access = accessWith('owner', false)
    await expect(startPlanCheckoutAction({ target: { kind: 'organization', companyId }, interval: 'month', trial: true })).resolves.toMatchObject({ ok: false })
    expect(mocks.startCheckout).not.toHaveBeenCalled()

    mocks.access = accessWith('owner')
    mocks.startCheckout.mockResolvedValue({ checkoutId, subscriptionSessionId: 's', mode: 'sandbox', amountMinor: 199900, interval: 'month', startsAt: TRIAL_UNTIL, coupon: null, trialUntil: TRIAL_UNTIL })
    await expect(startPlanCheckoutAction({ target: { kind: 'organization', companyId }, interval: 'month', trial: true })).resolves.toMatchObject({ ok: true })
    expect(mocks.startCheckout).toHaveBeenCalledWith(expect.objectContaining({ subject: { kind: 'company', companyId }, trial: true }))
  })

  it('maps every trial refusal to a plain message and asks the page to refresh the offer', async () => {
    const refusal = async (code: TrialNotAvailableError['code'], target: { kind: 'personal' } | { kind: 'organization'; companyId: string } = { kind: 'personal' }) => {
      mocks.startCheckout.mockRejectedValueOnce(new TrialNotAvailableError(code))
      return startPlanCheckoutAction({ target, interval: 'month', trial: true })
    }
    await expect(refusal('already_used')).resolves.toEqual({ ok: false, trialRefused: true, error: 'You have already used your free trial, so you can’t start another. You can still choose a paid plan.' })
    await expect(refusal('plan_current')).resolves.toEqual({ ok: false, trialRefused: true, error: 'A plan is already active here, so there is nothing to try for free.' })
    await expect(refusal('outside_india')).resolves.toEqual({ ok: false, trialRefused: true, error: 'Free trials are open to members who live in India or hold Indian nationality, and to organizations based in India. You can still choose a paid plan.' })
    await expect(refusal('mandate_not_offered')).resolves.toEqual({ ok: false, trialRefused: true, error: 'The free trial with auto-pay isn’t open yet. Refresh the page to see the current offer.' })
    await expect(refusal('mandate_required')).resolves.toEqual({ ok: false, trialRefused: true, error: 'This free trial can’t be started here any more. Refresh the page to see the current offer.' })

    mocks.access = accessWith('owner')
    await expect(refusal('already_used', { kind: 'organization', companyId })).resolves.toMatchObject({ error: 'This organization has already used its free trial, so it can’t start another. You can still choose a paid plan.' })
    await expect(refusal('outside_india', { kind: 'organization', companyId })).resolves.toMatchObject({ error: 'Free trials are open to organizations based in India. You can still choose a paid plan.' })
  })

  it('previews a coupon on the trial checkout with the combined free-until date, and maps a trial refusal', async () => {
    mocks.previewCoupon.mockResolvedValueOnce({
      ok: true, firstChargeAt: '2027-03-09T04:30:00.000Z',
      terms: { code: 'WELCOME1', label: '1 extra month free', freeUntil: new Date('2027-03-09T04:30:00.000Z'), amountMinor: 9900 },
    })
    const preview = await previewPlanCouponAction({ target: { kind: 'personal' }, interval: 'month', code: 'welcome1', trial: true })
    expect(preview).toMatchObject({ ok: true, firstCharge: { amountLabel: '₹99', on: '9 Mar 2027' }, trial: { trialEndsOn: null, firstChargeOn: '9 Mar 2027', cancelBy: '7 Mar 2027' } })
    expect(mocks.previewCoupon).toHaveBeenCalledWith(expect.objectContaining({ trial: true, code: 'welcome1' }))

    mocks.previewCoupon.mockRejectedValueOnce(new TrialNotAvailableError('already_used'))
    await expect(previewPlanCouponAction({ target: { kind: 'personal' }, interval: 'month', code: 'WELCOME1', trial: true }))
      .resolves.toMatchObject({ ok: false, trialRefused: true, error: expect.stringContaining('already used your free trial') })
  })

  it('turning auto-renew off during the trial: not charged on or before the cancel-by day, the payment may still come after it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const trialCheckout = checkoutRecord({ status: 'cancelled', trialUntil: TRIAL_UNTIL, couponFreeUntil: null, paidThroughAt: TRIAL_UNTIL })
    mocks.cancelAutoRenew.mockResolvedValue({ changed: true, followUps: [], checkout: trialCheckout, access: { status: 'active', periodEndsAt: TRIAL_UNTIL } })

    vi.setSystemTime(new Date('2027-02-07T18:00:00.000Z')) // 7 Feb 2027, 23:30 IST: the cancel-by day
    await expect(cancelAutoRenewAction({ target: { kind: 'personal' } }))
      .resolves.toEqual({ ok: true, message: 'Auto-renew is off. You won’t be charged. Pro stays on until 9 Feb 2027.' })

    vi.setSystemTime(new Date('2027-02-07T18:31:00.000Z')) // 8 Feb 2027, 00:01 IST
    await expect(cancelAutoRenewAction({ target: { kind: 'personal' } }))
      .resolves.toEqual({ ok: true, message: 'Auto-renew is off. The first payment on 9 Feb 2027 may still be taken, because it was already sent to your bank. Pro stays on until 9 Feb 2027.' })

    // After the first payment the trial is over: the usual message.
    vi.setSystemTime(new Date('2027-02-20T06:00:00.000Z'))
    mocks.cancelAutoRenew.mockResolvedValue({ changed: true, followUps: [], checkout: { ...trialCheckout, paidThroughAt: '2027-03-09T04:30:00.000Z' }, access: { status: 'active', periodEndsAt: '2027-03-09T04:30:00.000Z' } })
    await expect(cancelAutoRenewAction({ target: { kind: 'personal' } }))
      .resolves.toEqual({ ok: true, message: 'Auto-renew is off. Creator Pro stays active until 9 Mar 2027, and nothing more will be charged.' })
  })
})
