import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  userCan: vi.fn(),
  canAccessPlatformAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  loadCheckoutCustomer: vi.fn(),
  service: {
    startCheckout: vi.fn(),
    confirmCheckout: vi.fn(),
    refundOrder: vi.fn(),
    enrolWithFreeCode: vi.fn(),
  },
  repository: {
    getOrderForManager: vi.fn(),
    getOrderById: vi.fn(),
    getCourseSlug: vi.fn(),
    isCourseManager: vi.fn(),
  },
  grantTeamAccess: vi.fn(),
}))

// Round 15: platform-admin server actions require a session that answered an authenticator app.
const adminMfa = vi.hoisted(() => ({
  isPlatformAdministrator: vi.fn(async (userId: string) => { void userId; return true }),
  getCurrentMfaStatus: vi.fn(async (): Promise<unknown> => ({ kind: 'eligible', enabled: true, email: 'admin@example.com', hostedSession: false })),
}))
vi.mock('@/features/auth/mfa-status', () => ({ getCurrentMfaStatus: adminMfa.getCurrentMfaStatus }))
vi.mock('@/features/admin/repository', () => ({ adminRepository: { isPlatformAdministrator: (userId: string) => mocks.canAccessPlatformAdmin(userId) } }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/access/server', () => ({ userCan: mocks.userCan }))
vi.mock('@/features/admin/access', () => ({ canAccessPlatformAdmin: mocks.canAccessPlatformAdmin }))
vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))
vi.mock('./course-payment-runtime', () => ({ coursePaymentService: mocks.service }))
vi.mock('@/features/payments/customer-contact', async () => {
  const actual = await vi.importActual<typeof import('@/features/payments/customer-contact')>('@/features/payments/customer-contact')
  return { ...actual, loadCheckoutCustomer: mocks.loadCheckoutCustomer }
})
vi.mock('./course-payment-repository', () => {
  class CoursePurchaseError extends Error {
    constructor(readonly code: string) {
      super(code)
    }
  }
  return { CoursePurchaseError, coursePaymentRepository: mocks.repository }
})
vi.mock('./enrollment-repository', () => ({ enrollmentRepository: { grantTeamAccess: mocks.grantTeamAccess, enrollFreeCourse: vi.fn() } }))

import { CustomerPhoneRequiredError, PaymentsNotConfiguredError, RefundFailedError } from '@/features/payments/event-payment-service'
import { confirmCoursePaymentAction, enrolWithFreeCodeAction, refundCoursePaymentAction, startCourseCheckoutAction } from './course-payment-actions'
import { CoursePurchaseError, type CoursePaymentOrder } from './course-payment-repository'
import { openCourseAsTeamMember } from './enrollment-actions'

const userId = '11111111-1111-4111-8111-111111111111'
const courseId = '22222222-2222-4222-8222-222222222222'
const orderId = '33333333-3333-4333-8333-333333333333'
const customer = { id: userId, email: 'officer@example.com', phone: '+919876543210', name: 'Capt. Rao' }
const order = {
  id: orderId,
  courseId,
  courseTitle: 'SIRE 2.0 Masterclass',
  amountMinor: 400000,
  currency: 'INR',
  status: 'paid',
  refundDueReason: null,
} as unknown as CoursePaymentOrder

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: userId, email: 'officer@example.com' })
  mocks.userCan.mockResolvedValue(true)
  mocks.canAccessPlatformAdmin.mockResolvedValue(false)
  mocks.loadCheckoutCustomer.mockResolvedValue({ customer, invalidPhone: false })
  mocks.repository.getCourseSlug.mockResolvedValue('sire-2-masterclass')
  mocks.service.startCheckout.mockResolvedValue({
    orderId,
    client: { provider: 'cashfree', providerOrderId: 'crs_x', paymentSessionId: 'session_1', mode: 'sandbox' },
    amountMinor: 400000,
    currency: 'INR',
    courseTitle: 'SIRE 2.0 Masterclass',
  })
})

describe('startCourseCheckoutAction', () => {
  it('starts checkout for the signed-in learner only (the course id is the only input that matters)', async () => {
    const result = await startCourseCheckoutAction(courseId)
    expect(mocks.userCan).toHaveBeenCalledWith(userId, 'course.enroll')
    // Round C: no plan or code chosen means the course's first plan, no code.
    expect(mocks.service.startCheckout).toHaveBeenCalledWith({ profileId: userId, courseId, customer, planId: null, promoCode: null, billing: null, batchId: null })
    expect(result).toEqual({
      ok: true,
      checkout: { orderId, client: expect.objectContaining({ provider: 'cashfree' }), prefill: { email: customer.email, phone: customer.phone, name: customer.name } },
    })
  })

  it('refuses accounts that cannot enroll and platform admins (they have access without buying)', async () => {
    mocks.userCan.mockResolvedValueOnce(false)
    await expect(startCourseCheckoutAction(courseId)).resolves.toEqual({ ok: false, error: 'Your account cannot enroll in courses right now.' })
    mocks.canAccessPlatformAdmin.mockResolvedValueOnce(true)
    await expect(startCourseCheckoutAction(courseId)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/already have access to this course without buying/) })
    expect(mocks.service.startCheckout).not.toHaveBeenCalled()
  })

  it('asks for a mobile number when the gateway needs one, and rejects an unusable number', async () => {
    mocks.service.startCheckout.mockRejectedValueOnce(new CustomerPhoneRequiredError())
    await expect(startCourseCheckoutAction(courseId)).resolves.toMatchObject({ ok: false, needsPhone: true })
    mocks.loadCheckoutCustomer.mockResolvedValueOnce({ customer, invalidPhone: true })
    await expect(startCourseCheckoutAction(courseId, { phone: '12' })).resolves.toMatchObject({ ok: false, needsPhone: true, error: expect.stringMatching(/valid mobile number/) })
  })

  it('explains purchase blockers and payments that are not set up in plain words', async () => {
    mocks.service.startCheckout.mockRejectedValueOnce(new CoursePurchaseError('already_enrolled'))
    await expect(startCourseCheckoutAction(courseId)).resolves.toEqual({ ok: false, error: 'You already have this course. Open it from My Learning.' })
    mocks.service.startCheckout.mockRejectedValueOnce(new PaymentsNotConfiguredError())
    await expect(startCourseCheckoutAction(courseId)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/Payments aren't switched on/) })
    await expect(startCourseCheckoutAction('not-a-uuid')).resolves.toMatchObject({ ok: false })
  })
})

describe('confirmCoursePaymentAction', () => {
  it('confirms through the server-side service and says the learner is enrolled', async () => {
    mocks.service.confirmCheckout.mockResolvedValueOnce({ state: 'enrolled', order })
    const result = await confirmCoursePaymentAction({ courseId, orderId, proof: null })
    expect(mocks.service.confirmCheckout).toHaveBeenCalledWith({ profileId: userId, orderId, proof: undefined })
    expect(result).toEqual({ ok: true, state: 'paid', message: "Payment of ₹4,000 received. You're enrolled — opening the course…" })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/learn/courses/sire-2-masterclass')
  })

  it('never reports paid while the bank is still processing', async () => {
    mocks.service.confirmCheckout.mockResolvedValueOnce({ state: 'processing', order })
    await expect(confirmCoursePaymentAction({ courseId, orderId })).resolves.toMatchObject({ ok: false, state: 'processing', error: expect.stringMatching(/hasn't confirmed the payment of ₹4,000 yet/) })
  })

  it('turns unexpected errors into a calm message', async () => {
    mocks.service.confirmCheckout.mockRejectedValueOnce(new Error('boom'))
    await expect(confirmCoursePaymentAction({ courseId, orderId })).resolves.toMatchObject({ ok: false, state: 'error', error: expect.stringMatching(/unlocks automatically/) })
    await expect(confirmCoursePaymentAction({ courseId: 'x', orderId })).resolves.toMatchObject({ ok: false, state: 'error' })
  })
})

describe('refundCoursePaymentAction', () => {
  it('lets the course owner or organization learning manager refund a purchase of their course', async () => {
    mocks.repository.getOrderForManager.mockResolvedValueOnce(order)
    mocks.service.refundOrder.mockResolvedValueOnce({ state: 'refunded', order: { ...order, status: 'refunded' } })
    const result = await refundCoursePaymentAction(orderId)
    expect(mocks.repository.getOrderForManager).toHaveBeenCalledWith(orderId, userId)
    expect(mocks.service.refundOrder).toHaveBeenCalledWith({ orderId, actor: { type: 'organizer', profileId: userId }, reason: 'course_team_refund' })
    expect(result).toEqual({ ok: true, message: "Refunded ₹4,000. The learner's access has ended and the money is on its way back to their original payment method." })
  })

  it('lets platform admins refund any purchase', async () => {
    mocks.repository.getOrderForManager.mockResolvedValueOnce(null)
    mocks.canAccessPlatformAdmin.mockResolvedValueOnce(true)
    mocks.repository.getOrderById.mockResolvedValueOnce(order)
    mocks.service.refundOrder.mockResolvedValueOnce({ state: 'refund_pending', order })
    await expect(refundCoursePaymentAction(orderId)).resolves.toMatchObject({ ok: true, message: expect.stringMatching(/Refund of ₹4,000 started/) })
    expect(mocks.service.refundOrder).toHaveBeenCalledWith(expect.objectContaining({ actor: { type: 'admin', profileId: userId }, reason: 'admin_refund' }))
  })

  it('does not let a platform admin refund without an authenticator-app session', async () => {
    mocks.repository.getOrderForManager.mockResolvedValueOnce(null)
    mocks.canAccessPlatformAdmin.mockResolvedValueOnce(true)
    adminMfa.getCurrentMfaStatus.mockResolvedValueOnce({ kind: 'eligible', enabled: false, email: 'admin@example.com', hostedSession: false })
    await expect(refundCoursePaymentAction(orderId)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/Only the course owner/) })
    expect(mocks.repository.getOrderById).not.toHaveBeenCalled()
    expect(mocks.service.refundOrder).not.toHaveBeenCalled()
  })

  it('refuses everyone else without touching the gateway', async () => {
    mocks.repository.getOrderForManager.mockResolvedValueOnce(null)
    await expect(refundCoursePaymentAction(orderId)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/Only the course owner/) })
    expect(mocks.repository.getOrderById).not.toHaveBeenCalled()
    expect(mocks.service.refundOrder).not.toHaveBeenCalled()
  })

  it('explains a refund already in progress and a gateway refusal', async () => {
    mocks.repository.getOrderForManager.mockResolvedValue(order)
    mocks.service.refundOrder.mockRejectedValueOnce(new CoursePurchaseError('refund_in_progress'))
    await expect(refundCoursePaymentAction(orderId)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/already being processed/) })
    mocks.service.refundOrder.mockRejectedValueOnce(new RefundFailedError('Insufficient balance.'))
    await expect(refundCoursePaymentAction(orderId)).resolves.toEqual({ ok: false, error: 'The payment provider did not accept the refund: Insufficient balance. Nothing was refunded. Try again later or contact the Sea N Shore team.' })
  })
})

describe('openCourseAsTeamMember', () => {
  it('opens the course for its team without buying', async () => {
    mocks.repository.isCourseManager.mockResolvedValueOnce(true)
    mocks.grantTeamAccess.mockResolvedValueOnce({ enrollmentId: 'e1', status: 'active' })
    await expect(openCourseAsTeamMember(courseId)).resolves.toEqual({ ok: true, href: '/learn/courses/sire-2-masterclass/learn' })
    expect(mocks.grantTeamAccess).toHaveBeenCalledWith(userId, courseId)
  })

  it('opens it for a platform admin only with an authenticator-app session', async () => {
    mocks.repository.isCourseManager.mockResolvedValueOnce(false)
    mocks.canAccessPlatformAdmin.mockResolvedValueOnce(true)
    adminMfa.getCurrentMfaStatus.mockResolvedValueOnce({ kind: 'eligible', enabled: false, email: 'admin@example.com', hostedSession: false })
    await expect(openCourseAsTeamMember(courseId)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/without buying it/) })
    expect(mocks.grantTeamAccess).not.toHaveBeenCalled()

    mocks.repository.isCourseManager.mockResolvedValueOnce(false)
    mocks.canAccessPlatformAdmin.mockResolvedValueOnce(true)
    mocks.grantTeamAccess.mockResolvedValueOnce({ enrollmentId: 'e1', status: 'active' })
    await expect(openCourseAsTeamMember(courseId)).resolves.toMatchObject({ ok: true })
    expect(mocks.grantTeamAccess).toHaveBeenCalledWith(userId, courseId)
  })

  it('refuses learners who are not on the course team', async () => {
    mocks.repository.isCourseManager.mockResolvedValueOnce(false)
    mocks.canAccessPlatformAdmin.mockResolvedValueOnce(false)
    await expect(openCourseAsTeamMember(courseId)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/without buying it/) })
    expect(mocks.grantTeamAccess).not.toHaveBeenCalled()
  })
})

describe('startCourseCheckoutAction with a plan and a promo code (round C)', () => {
  it('passes only the plan id and the code text to the server-side checkout, and refuses a malformed plan id', async () => {
    const planId = '99999999-9999-4999-8999-999999999999'
    await startCourseCheckoutAction(courseId, { planId, promoCode: ' sire20 ' })
    expect(mocks.service.startCheckout).toHaveBeenCalledWith({ profileId: userId, courseId, customer, planId, promoCode: 'sire20', billing: null, batchId: null })
    await expect(startCourseCheckoutAction(courseId, { planId: 'not-a-plan' })).resolves.toMatchObject({ ok: false })
  })
})

describe('enrolWithFreeCodeAction (owner, 28 Dec)', () => {
  it('enrols the signed-in member with the code and the plan, and refreshes the course pages', async () => {
    mocks.service.enrolWithFreeCode.mockResolvedValue({ enrollmentId: 'e', courseId, redemptionId: 'r', cancelledCheckout: null })
    const planId = '44444444-4444-4444-8444-444444444444'
    await expect(enrolWithFreeCodeAction(courseId, { planId, promoCode: ' fixture100 ' })).resolves.toEqual({ ok: true, courseSlug: 'sire-2-masterclass', alreadyEnrolled: false })
    expect(mocks.service.enrolWithFreeCode).toHaveBeenCalledWith({ profileId: userId, courseId, planId, promoCode: 'fixture100', batchId: null })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/learn/courses/sire-2-masterclass/learn')
  })

  it('treats a second press as done: the member already has the course', async () => {
    mocks.service.enrolWithFreeCode.mockRejectedValue(new CoursePurchaseError('already_enrolled'))
    await expect(enrolWithFreeCodeAction(courseId, { promoCode: 'FIXTURE100' })).resolves.toEqual({ ok: true, courseSlug: 'sire-2-masterclass', alreadyEnrolled: true })
  })

  it('explains each refusal in plain words', async () => {
    mocks.service.enrolWithFreeCode.mockRejectedValueOnce(new CoursePurchaseError('enrollment_revoked'))
    await expect(enrolWithFreeCodeAction(courseId, { promoCode: 'FIXTURE100' })).resolves.toEqual({ ok: false, error: 'Your access to this course was removed, so a promo code cannot give it back. Contact the Sea N Shore team.' })
    mocks.service.enrolWithFreeCode.mockRejectedValueOnce(new CoursePurchaseError('promo_attempts_exceeded'))
    await expect(enrolWithFreeCodeAction(courseId, { promoCode: 'FIXTURE100' })).resolves.toEqual({ ok: false, error: 'You have tried too many codes that did not work. Wait an hour, then try again.' })
    mocks.service.enrolWithFreeCode.mockRejectedValueOnce(new CoursePurchaseError('promo_member_limit'))
    await expect(enrolWithFreeCodeAction(courseId, { promoCode: 'FIXTURE100' })).resolves.toEqual({ ok: false, error: 'You have already used this code the maximum number of times.' })
  })

  it('refuses without a code, a member who cannot enrol, and the Sea N Shore team, before touching the service', async () => {
    await expect(enrolWithFreeCodeAction(courseId, { promoCode: '  ' })).resolves.toMatchObject({ ok: false })
    await expect(enrolWithFreeCodeAction('not-a-uuid', { promoCode: 'FIXTURE100' })).resolves.toMatchObject({ ok: false })
    mocks.userCan.mockResolvedValueOnce(false)
    await expect(enrolWithFreeCodeAction(courseId, { promoCode: 'FIXTURE100' })).resolves.toEqual({ ok: false, error: 'Your account cannot enroll in courses right now.' })
    mocks.canAccessPlatformAdmin.mockResolvedValueOnce(true)
    await expect(enrolWithFreeCodeAction(courseId, { promoCode: 'FIXTURE100' })).resolves.toMatchObject({ ok: false })
    expect(mocks.service.enrolWithFreeCode).not.toHaveBeenCalled()
  })
})
