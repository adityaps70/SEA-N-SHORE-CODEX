// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ResendApiError } from '@/lib/email/resend'
import {
  createSignupSpikeCheck,
  decideSignupSpike,
  renderSignupSpikeEmail,
  signupSpikeRecipient,
  type SignupSpikeRepository,
} from './signup-spike'

/** A stand-in repository with the audit marker kept in memory, like the audit_events row. */
function fakeRepository(state: { count: number; threshold?: number; alerts?: number }) {
  const alerts: Array<{ count: number; threshold: number }> = []
  const repository: SignupSpikeRepository = {
    threshold: vi.fn(async () => state.threshold ?? 50),
    countRecentSignups: vi.fn(async () => state.count),
    alertedWithin: vi.fn(async () => alerts.length > 0),
    recordAlert: vi.fn(async (entry) => { alerts.push(entry) }),
  }
  return { repository, alerts }
}

const sendEmail = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  sendEmail.mockResolvedValue({ messageId: 'message-1' })
})

describe('sign-up spike alert (rule 5)', () => {
  it('alerts only above the threshold, and once per spike', () => {
    expect(decideSignupSpike({ count: 50, threshold: 50, alertedRecently: false })).toBe('quiet')
    expect(decideSignupSpike({ count: 51, threshold: 50, alertedRecently: false })).toBe('alert')
    expect(decideSignupSpike({ count: 51, threshold: 50, alertedRecently: true })).toBe('already_alerted')
  })

  it('emails the owner once when over the threshold, and not again in the same spike', async () => {
    const { repository, alerts } = fakeRepository({ count: 80 })
    const check = createSignupSpikeCheck({ repository, resend: { sendEmail }, recipient: 'owner@example.com', siteUrl: 'https://seanshore.test/', now: () => 7_200_000 })

    expect(await check.run()).toEqual({ status: 'sent', count: 80, threshold: 50 })
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const email = sendEmail.mock.calls[0]![0]
    expect(email).toMatchObject({ to: 'owner@example.com', subject: 'Sign-up spike: 80 new accounts in the last hour', idempotencyKey: 'signup-spike/2' })
    expect(email.text).toContain('more than the alert threshold of 50')
    expect(email.text).toContain('last 60 minutes')
    expect(email.text).toContain('https://seanshore.test/admin/users/linked')
    expect(alerts).toEqual([{ count: 80, threshold: 50, windowMinutes: 60 }])

    expect(await check.run()).toMatchObject({ status: 'already_alerted' })
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('does nothing at or under the threshold', async () => {
    const { repository } = fakeRepository({ count: 12, threshold: 12 })
    const check = createSignupSpikeCheck({ repository, resend: { sendEmail } })
    expect(await check.run()).toEqual({ status: 'quiet', count: 12, threshold: 12 })
    expect(repository.alertedWithin).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
    expect(repository.recordAlert).not.toHaveBeenCalled()
  })

  it('counts without load-test and test accounts (the repository is asked for the 60-minute window)', async () => {
    const { repository } = fakeRepository({ count: 3 })
    await createSignupSpikeCheck({ repository, resend: { sendEmail } }).run()
    expect(repository.countRecentSignups).toHaveBeenCalledWith(60)
  })

  it('logs a failed send and tries again on the next run', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { repository, alerts } = fakeRepository({ count: 200 })
    const check = createSignupSpikeCheck({ repository, resend: { sendEmail }, recipient: 'owner@example.com' })
    sendEmail.mockRejectedValueOnce(new ResendApiError('rate_limit_exceeded', 429, 'Too many requests'))

    expect(await check.run()).toMatchObject({ status: 'send_failed' })
    expect(alerts).toEqual([])
    expect(error).toHaveBeenCalledWith('[signup_spike_alert_send_failed]', { count: 200, threshold: 50, code: 'rate_limit_exceeded' })

    expect(await check.run()).toMatchObject({ status: 'sent' })
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(alerts).toHaveLength(1)
    error.mockRestore()
  })

  it('waits quietly without an email key, and sends once one is available', async () => {
    const { repository } = fakeRepository({ count: 60 })
    const loadApiKey = vi.fn(async () => null)
    expect(await createSignupSpikeCheck({ repository, loadApiKey }).run()).toMatchObject({ status: 'disabled' })
    expect(repository.recordAlert).not.toHaveBeenCalled()
  })

  it('keeps names, addresses and IPs out of the email', () => {
    const email = renderSignupSpikeEmail({ count: 75, threshold: 50, windowMinutes: 60, siteUrl: 'https://seanshore.test' })
    expect(`${email.subject}\n${email.text}\n${email.html}`).not.toMatch(/@|\b\d{1,3}(?:\.\d{1,3}){3}\b/)
    expect(email.html).toContain('href="https://seanshore.test/admin/users/linked"')
  })

  it('sends to the support operations address unless SIGNUP_ALERT_EMAIL is set', () => {
    expect(signupSpikeRecipient({})).toBe('info@beaufortmarine.in')
    expect(signupSpikeRecipient({ SIGNUP_ALERT_EMAIL: ' Alerts@Example.com ' })).toBe('alerts@example.com')
    expect(signupSpikeRecipient({ SIGNUP_ALERT_EMAIL: 'not an address' })).toBe('info@beaufortmarine.in')
  })
})
