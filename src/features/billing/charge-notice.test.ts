import { describe, expect, it, vi } from 'vitest'
import { chargeNoticeEmail, createChargeNoticeMailer, CHARGE_NOTICE_FROM } from './charge-notice'

/** Plan coupons, Part B (owner 1 Dec): our own advance notice before each charge Sea N Shore raises. */
const yearly = { planCode: 'creator_pro' as const, interval: 'year' as const, amountMinor: 99900, chargeMode: 'merchant' as const, couponAmountMinor: 79900, couponPayments: 3, paidThroughAt: null }
const on = new Date('2027-01-05T06:00:00.000Z')

describe('the advance notice before a discounted charge', () => {
  it('names the plan, the amount, the date and how many discounted payments are left after this one', () => {
    const email = chargeNoticeEmail({ checkout: yearly, cycle: 1, scheduledFor: on, siteUrl: 'https://seanshore.example' })
    expect(email.subject).toBe('Creator Pro: ₹799 will be charged on 5 Jan 2027')
    expect(email.text).toContain('We’ll take ₹799 for Creator Pro (yearly) on 5 Jan 2027 through your auto-pay mandate.')
    expect(email.text).toContain('This is discounted payment 1 of 3. 2 of 3 discounted payments left after this one.')
    expect(email.text).toContain('https://seanshore.example/settings/billing')
    expect(email.discountedPaymentsLeftAfter).toBe(2)
    expect(email.html).toContain('2 of 3 discounted payments left after this one.')
  })

  it('says when it is the last discounted payment and the full price from the next one', () => {
    const email = chargeNoticeEmail({ checkout: yearly, cycle: 3, scheduledFor: on })
    expect(email.text).toContain('This is your last discounted payment; from 5 Jan 2028 ₹999 a year.')
    expect(email.discountedPaymentsLeftAfter).toBe(0)
    // The next payment follows the paid-through date when that is later than the charge date.
    const later = chargeNoticeEmail({ checkout: { ...yearly, paidThroughAt: '2027-02-01T06:00:00.000Z' }, cycle: 3, scheduledFor: on })
    expect(later.text).toContain('from 1 Feb 2028 ₹999 a year.')
    const single = chargeNoticeEmail({ checkout: { ...yearly, couponPayments: 1, interval: 'month', amountMinor: 9900, couponAmountMinor: 7900 }, cycle: 1, scheduledFor: on })
    expect(single.text).toContain('This is your last discounted payment; from 5 Feb 2027 ₹99 a month.')
  })

  it('after the discount, is a plain notice of the full price', () => {
    const email = chargeNoticeEmail({ checkout: yearly, cycle: 4, scheduledFor: on })
    expect(email.subject).toBe('Creator Pro: ₹999 will be charged on 5 Jan 2027')
    expect(email.text).not.toContain('discounted')
    expect(email.discountedPaymentsLeftAfter).toBeNull()
  })

  it('says when it is the second (and last automatic) attempt at a payment that failed (owner 2 Dec)', () => {
    const email = chargeNoticeEmail({ checkout: yearly, cycle: 2, scheduledFor: on, retry: true })
    expect(email.subject).toBe('Creator Pro: second attempt, ₹799 will be charged on 5 Jan 2027')
    expect(email.text).toContain('Your last payment for Creator Pro didn’t go through, so we’ll try once more: we’ll take ₹799 for Creator Pro (yearly) on 5 Jan 2027')
    expect(email.text).toContain('This is the second and last automatic attempt for this payment.')
    expect(email.text).toContain('This is discounted payment 2 of 3. 1 of 3 discounted payments left after this one.')
    expect(chargeNoticeEmail({ checkout: yearly, cycle: 2, scheduledFor: on }).text).not.toContain('second')
  })

  it('escapes the HTML and carries no name or address of the member', () => {
    const email = chargeNoticeEmail({ checkout: { ...yearly, planCode: 'organization_pro' }, cycle: 2, scheduledFor: on, siteUrl: 'https://seanshore.example/"><script>' })
    expect(email.html).not.toContain('<script>')
    expect(email.subject).toContain('Organization Pro')
  })
})

describe('the notice mailer', () => {
  it('sends through the app’s email path with the idempotency key, and skips do-not-email and reserved addresses', async () => {
    const sendEmail = vi.fn(async () => ({ messageId: 'm1' }))
    const isSuppressed = vi.fn(async (email: string) => email === 'blocked@sea-n-shore.dev')
    const mailer = await createChargeNoticeMailer({ client: { sendEmail } as never, isSuppressed })()
    const email = chargeNoticeEmail({ checkout: yearly, cycle: 1, scheduledFor: on })
    await expect(mailer!({ ...email, to: 'member@sea-n-shore.dev', idempotencyKey: 'billing-charge-notice/p1/0' })).resolves.toBe(true)
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ from: CHARGE_NOTICE_FROM, to: 'member@sea-n-shore.dev', subject: email.subject, idempotencyKey: 'billing-charge-notice/p1/0' }))
    await expect(mailer!({ ...email, to: 'blocked@sea-n-shore.dev', idempotencyKey: 'k2' })).resolves.toBe(false)
    await expect(mailer!({ ...email, to: 'someone@example.com', idempotencyKey: 'k3' })).resolves.toBe(false)
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('is unavailable without a key, and tries again on the next run', async () => {
    const loadApiKey = vi.fn(async () => null)
    const resolve = createChargeNoticeMailer({ loadApiKey })
    await expect(resolve()).resolves.toBeNull()
    await expect(resolve()).resolves.toBeNull()
    expect(loadApiKey).toHaveBeenCalledTimes(2)
  })
})

describe('the advance notice for a USD subscription (owner, 6 Dec)', () => {
  it('shows dollars, never rupees', () => {
    const usd = { ...yearly, amountMinor: 15000, couponAmountMinor: 12000, currency: 'USD' as const }
    const email = chargeNoticeEmail({ checkout: usd, cycle: 1, scheduledFor: on })
    expect(email.subject).toBe('Creator Pro: $120 will be charged on 5 Jan 2027')
    expect(email.text).toContain('We’ll take $120 for Creator Pro (yearly)')
    expect(email.text).not.toContain('₹')
    expect(email.html).not.toContain('₹')
  })
})
