import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  startCheckout: vi.fn(),
  confirmCheckout: vi.fn(),
  refund: vi.fn(),
  requireAwsUser: vi.fn(async () => ({ id: '11111111-1111-4111-8111-111111111111', email: 'placeholder@example.invalid' })),
  loadCheckoutCustomer: vi.fn(async (user: { id: string }, phone?: string) => ({ customer: { id: user.id, email: null, phone: phone ?? '+919999999999', name: null }, invalidPhone: false })),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/payments/customer-contact', async (original) => ({ ...(await original<object>()), loadCheckoutCustomer: mocks.loadCheckoutCustomer }))
vi.mock('./founding-member-runtime', () => ({ foundingMemberService: { startCheckout: mocks.startCheckout, confirmCheckout: mocks.confirmCheckout, refund: mocks.refund } }))

const { startFoundingMemberCheckoutAction, confirmFoundingMemberPaymentAction, requestFoundingMemberRefundAction } = await import('./founding-member-actions')
const { FoundingOfferClosedError } = await import('./founding-member')
const { LifetimeRefundRefusedError } = await import('./founding-member-repository')
const { FOUNDING_MEMBER_TERMS, FOUNDING_MEMBER_TERMS_DRAFT, FOUNDING_MEMBER_TERMS_VERSION } = await import('./founding-member-terms')

const ORDER = '22222222-2222-4222-8222-222222222222'
const valid = { billing: { stateCode: '27' }, termsVersion: FOUNDING_MEMBER_TERMS_VERSION, termsAccepted: true as const }

beforeEach(() => {
  mocks.startCheckout.mockReset()
  mocks.confirmCheckout.mockReset()
  mocks.refund.mockReset()
})

describe('the Founding Member terms (approved by the owner, 1 Jan 2027)', () => {
  it('are the final v2 wording as version 2027-01-v1, with no draft note', () => {
    expect(FOUNDING_MEMBER_TERMS_VERSION).toBe('2027-01-v1')
    expect(FOUNDING_MEMBER_TERMS_DRAFT).toBe(false)
    expect(FOUNDING_MEMBER_TERMS).toHaveLength(5)
    expect(FOUNDING_MEMBER_TERMS[0]).toBe('You pay ₹50,000 once, GST included. There are no renewals and no further charges for this plan.')
  })
})

describe('startFoundingMemberCheckoutAction', () => {
  it('refuses until the terms box is ticked, without starting anything', async () => {
    await expect(startFoundingMemberCheckoutAction({ ...valid, termsAccepted: false })).resolves.toEqual({ ok: false, error: 'Tick the box to accept the Founding Member terms before you pay.' })
    await expect(startFoundingMemberCheckoutAction({ billing: { stateCode: '27' }, termsVersion: FOUNDING_MEMBER_TERMS_VERSION })).resolves.toMatchObject({ ok: false })
    expect(mocks.startCheckout).not.toHaveBeenCalled()
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('passes the member, billing and terms version on, and returns only the browser checkout', async () => {
    mocks.startCheckout.mockResolvedValueOnce({ orderId: ORDER, client: { provider: 'cashfree', providerOrderId: 'pln_x', paymentSessionId: 's', mode: 'sandbox' }, amountMinor: 5_000_000, currency: 'INR' })
    const result = await startFoundingMemberCheckoutAction({ ...valid, phone: '98765 43210' })
    expect(mocks.startCheckout).toHaveBeenCalledWith(expect.objectContaining({ profileId: '11111111-1111-4111-8111-111111111111', billing: { stateCode: '27' }, termsVersion: FOUNDING_MEMBER_TERMS_VERSION }))
    expect(result).toMatchObject({ ok: true, checkout: { orderId: ORDER, client: { provider: 'cashfree' } } })
  })

  it('says plainly when the plan is sold out or the member already has it', async () => {
    mocks.startCheckout.mockRejectedValueOnce(new FoundingOfferClosedError('sold_out'))
    await expect(startFoundingMemberCheckoutAction(valid)).resolves.toEqual({ ok: false, error: 'Every Founding Member place is taken. The plan is sold out.' })
    mocks.startCheckout.mockRejectedValueOnce(new FoundingOfferClosedError('switched_off'))
    await expect(startFoundingMemberCheckoutAction(valid)).resolves.toEqual({ ok: false, error: 'The Founding Member plan is not on sale right now.' })
  })
})

describe('confirmFoundingMemberPaymentAction', () => {
  it('reports a started plan as paid and anything else as not paid', async () => {
    mocks.confirmCheckout.mockResolvedValueOnce({ state: 'active', order: {} })
    await expect(confirmFoundingMemberPaymentAction({ orderId: ORDER })).resolves.toMatchObject({ ok: true, state: 'paid' })
    mocks.confirmCheckout.mockResolvedValueOnce({ state: 'processing', order: {} })
    await expect(confirmFoundingMemberPaymentAction({ orderId: ORDER })).resolves.toMatchObject({ ok: false, state: 'processing' })
    mocks.confirmCheckout.mockResolvedValueOnce(null)
    await expect(confirmFoundingMemberPaymentAction({ orderId: ORDER })).resolves.toMatchObject({ ok: false, state: 'error' })
  })
})

describe('requestFoundingMemberRefundAction', () => {
  it('asks for the member own refund inside the window', async () => {
    mocks.refund.mockResolvedValueOnce({ state: 'refunded', order: {} })
    await expect(requestFoundingMemberRefundAction(ORDER)).resolves.toMatchObject({ ok: true })
    expect(mocks.refund).toHaveBeenCalledWith(expect.objectContaining({ orderId: ORDER, memberProfileId: '11111111-1111-4111-8111-111111111111', actor: { type: 'member', profileId: '11111111-1111-4111-8111-111111111111' } }))
  })

  it('explains a refund after 7 days, and refuses a bad id without calling anything', async () => {
    mocks.refund.mockRejectedValueOnce(new LifetimeRefundRefusedError('window_closed'))
    await expect(requestFoundingMemberRefundAction(ORDER)).resolves.toEqual({ ok: false, error: 'The 7 days for a refund have passed, so this payment cannot be refunded.' })
    mocks.refund.mockClear()
    await expect(requestFoundingMemberRefundAction('not-an-id')).resolves.toMatchObject({ ok: false })
    expect(mocks.refund).not.toHaveBeenCalled()
  })
})
