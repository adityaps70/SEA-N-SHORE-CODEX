import { describe, expect, it, vi } from 'vitest'
import { SITE_SETTING_DEFAULTS, signupProtectionSchema, type SignupProtection } from '@/features/site-settings/schemas'
import { createCognitoAuthActions } from './cognito-actions'
import {
  BOT_CHECK_FAILED_MESSAGE,
  BOT_CHECK_UNAVAILABLE_MESSAGE,
  configuredSecret,
  createSignupGate,
  issueSignupTicket,
  isTestRunRequest,
  SIGNUP_TICKET_TTL_MS,
  SSM_PLACEHOLDER,
  verifySignupTicket,
} from './signup-gate'
import { BLOCKED_EMAIL_MESSAGE, DEFAULT_BLOCKED_EMAIL_DOMAINS, DEFAULT_RESERVED_WORDS, isBlockedEmail, RESERVED_NAME_MESSAGE, reservedWordIn } from './signup-rules'

const settings: SignupProtection = SITE_SETTING_DEFAULTS.signup_protection
const KEY = 'k'.repeat(48)
const TEST_KEY = 't'.repeat(40)
const NOW = Date.parse('2026-12-01T10:00:00.000Z')

describe('rule 1: alias and throwaway email domains (owner 1 Dec)', () => {
  it.each([
    'someone@simplelogin.com', 'someone@simplelogin.fr', 'x@aleeas.com', 'x@slmail.me', 'x@addy.io', 'x@anonaddy.com',
    'x@mailinator.com', 'x@guerrillamail.com', 'x@10minutemail.com', 'x@temp-mail.org', 'x@yopmail.com',
    'X@SUB.SIMPLELOGIN.COM', 'crew@inbox.guerrillamail.com',
  ])('refuses %s', (email) => {
    expect(isBlockedEmail(email, DEFAULT_BLOCKED_EMAIL_DOMAINS)).toBe(true)
  })

  it('lets ordinary addresses and look-alikes through', () => {
    for (const email of ['captain@gmail.com', 'crew@shipping.co.in', 'a@notmailinator.com', 'a@simplelogin.com.example.org']) {
      expect(isBlockedEmail(email, DEFAULT_BLOCKED_EMAIL_DOMAINS)).toBe(false)
    }
  })

  it('never refuses Apple’s private relay, even if an administrator lists it', () => {
    const withApple = [...DEFAULT_BLOCKED_EMAIL_DOMAINS, 'privaterelay.appleid.com', 'appleid.com']
    expect(DEFAULT_BLOCKED_EMAIL_DOMAINS).not.toContain('privaterelay.appleid.com')
    expect(isBlockedEmail('abc123@privaterelay.appleid.com', withApple)).toBe(false)
    expect(isBlockedEmail('ABC@PrivateRelay.AppleID.com', withApple)).toBe(false)
  })

  it('is edited in Admin › Settings: domains are normalised and checked', () => {
    const parsed = signupProtectionSchema.parse({ ...settings, blockedEmailDomains: ['  @Example-Alias.COM. ', 'mailinator.com', 'mailinator.com', ''] })
    expect(parsed.blockedEmailDomains).toEqual(['example-alias.com', 'mailinator.com'])
    expect(signupProtectionSchema.safeParse({ ...settings, blockedEmailDomains: ['not a domain'] }).success).toBe(false)
    expect(signupProtectionSchema.safeParse({ ...settings, spikeThresholdPerHour: 2 }).success).toBe(false)
  })
})

describe('rule 2: reserved words in names and usernames, whole words only (owner 1 Dec)', () => {
  it.each(['QA Team', 'Test User', 'John Tester', 'Site Admin', 'Support', 'Staff Captain', 'Chief Moderator', 'SeaNShore',
    'seanshore.crew', 'Sea N Shore Official', 'sea-n-shore', 'sea_n_shore', 'Official Account'])('refuses %s', (value) => {
    expect(reservedWordIn(value, DEFAULT_RESERVED_WORDS)).not.toBeNull()
  })

  it.each(['Maria Testa', 'Adminson', 'Contest Winner', 'Qadir Khan', 'Seaman Shore', 'Officialdom', 'Sea Shore', 'Testament'])('lets %s through', (value) => {
    expect(reservedWordIn(value, DEFAULT_RESERVED_WORDS)).toBeNull()
  })

  it('treats accents and capitals like plain letters, and the editable list like the defaults', () => {
    expect(reservedWordIn('TÉST', DEFAULT_RESERVED_WORDS)).toBe('test')
    const parsed = signupProtectionSchema.parse({ ...settings, reservedWords: [' Sea-N-Shore ', 'Crew  Bot', ''] })
    expect(parsed.reservedWords).toEqual(['sea n shore', 'crew bot'])
    expect(reservedWordIn('The Crew Bot', parsed.reservedWords)).toBe('crew bot')
    expect(reservedWordIn('Crewbot', parsed.reservedWords)).toBeNull()
  })
})

function gate(overrides: Partial<Parameters<typeof createSignupGate>[0]> = {}) {
  const verifyTurnstile = vi.fn(async () => 'ok' as const)
  const log = vi.fn()
  const instance = createSignupGate({
    loadSettings: async () => settings,
    turnstileSecret: () => 's'.repeat(32),
    ticketKey: () => KEY,
    testRunKey: () => TEST_KEY,
    verifyTurnstile,
    now: () => NOW,
    log,
    ...overrides,
  })
  return { instance, verifyTurnstile, log }
}

const attempt = (overrides: Partial<Parameters<ReturnType<typeof createSignupGate>['check']>[0]> = {}) => ({
  email: 'captain@gmail.com', fullName: 'Asha Singh', botToken: 'token', testRunHeader: null, ip: '203.0.113.9', ...overrides,
})

describe('rules 3–4 and 9: the sign-up gate (owner 1 Dec)', () => {
  it('lets a real visitor through after the bot check, with a ticket for this email', async () => {
    const { instance, verifyTurnstile } = gate()
    const decision = await instance.check(attempt())
    expect(decision).toMatchObject({ ok: true, testRun: false })
    expect(verifyTurnstile).toHaveBeenCalledWith({ secret: 's'.repeat(32), token: 'token', ip: '203.0.113.9' })
    expect(decision.ok && verifySignupTicket(KEY, 'Captain@Gmail.com', decision.ticket, NOW)).toBe(true)
  })

  it('refuses blocked emails and reserved names with the owner’s messages, before the bot check', async () => {
    const { instance, verifyTurnstile } = gate()
    await expect(instance.check(attempt({ email: 'x@simplelogin.com' }))).resolves.toMatchObject({ ok: false, error: BLOCKED_EMAIL_MESSAGE })
    await expect(instance.check(attempt({ fullName: 'QA Tester' }))).resolves.toMatchObject({ ok: false, error: RESERVED_NAME_MESSAGE })
    expect(BLOCKED_EMAIL_MESSAGE).toBe('Please sign up with your regular email address.')
    expect(RESERVED_NAME_MESSAGE).toBe('This name isn’t allowed.')
    expect(verifyTurnstile).not.toHaveBeenCalled()
  })

  it('refuses a missing or failed bot check, and refuses (never lets through) when Cloudflare cannot be reached', async () => {
    await expect(gate().instance.check(attempt({ botToken: null }))).resolves.toMatchObject({ ok: false, error: BOT_CHECK_FAILED_MESSAGE })
    await expect(gate({ verifyTurnstile: async () => 'failed' }).instance.check(attempt())).resolves.toMatchObject({ ok: false, error: BOT_CHECK_FAILED_MESSAGE })
    await expect(gate({ verifyTurnstile: async () => 'unavailable' }).instance.check(attempt())).resolves.toMatchObject({ ok: false, error: BOT_CHECK_UNAVAILABLE_MESSAGE })
  })

  it('takes the app’s App Attest / Play Integrity pass in place of Turnstile, keeping every other rule (owner 13 Dec)', async () => {
    const { instance, verifyTurnstile } = gate()
    const decision = await instance.check(attempt({ botToken: null, appVerified: true }))
    expect(decision).toMatchObject({ ok: true, testRun: false })
    expect(decision.ok && verifySignupTicket(KEY, 'captain@gmail.com', decision.ticket, NOW)).toBe(true)
    expect(verifyTurnstile).not.toHaveBeenCalled()
    await expect(instance.check(attempt({ email: 'x@simplelogin.com', appVerified: true }))).resolves.toMatchObject({ ok: false, error: BLOCKED_EMAIL_MESSAGE })
    await expect(instance.check(attempt({ fullName: 'QA Tester', appVerified: true }))).resolves.toMatchObject({ ok: false, error: RESERVED_NAME_MESSAGE })
  })

  it('skips the bot check (logged) only while its secret is not set in SSM yet', async () => {
    const { instance, verifyTurnstile, log } = gate({ turnstileSecret: () => configuredSecret(SSM_PLACEHOLDER) })
    await expect(instance.check(attempt({ botToken: null }))).resolves.toMatchObject({ ok: true })
    expect(verifyTurnstile).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('signup_bot_check_not_configured', {})
  })

  it('lets a CI test run through only with the secret header AND an @example.com address', async () => {
    const { instance, verifyTurnstile } = gate()
    await expect(instance.check(attempt({ email: 'sea-n-shore-e2e-1-admin@example.com', fullName: 'E2E Hiring Admin 1', botToken: null, testRunHeader: TEST_KEY })))
      .resolves.toMatchObject({ ok: true, testRun: true })
    expect(verifyTurnstile).not.toHaveBeenCalled()
    // A real visitor typing @example.com without the header gets every check.
    await expect(instance.check(attempt({ email: 'bot@example.com', fullName: 'E2E Admin', botToken: null }))).resolves.toMatchObject({ ok: false, error: RESERVED_NAME_MESSAGE })
    await expect(instance.check(attempt({ email: 'bot@example.com', botToken: null }))).resolves.toMatchObject({ ok: false, error: BOT_CHECK_FAILED_MESSAGE })
    // The header with any other address, or a wrong header, changes nothing.
    await expect(instance.check(attempt({ email: 'x@simplelogin.com', testRunHeader: TEST_KEY }))).resolves.toMatchObject({ ok: false })
    await expect(instance.check(attempt({ email: 'bot@example.com', fullName: 'QA', testRunHeader: 'wrong' }))).resolves.toMatchObject({ ok: false })
  })

  it('logs a refused test header as yes/no facts only, never the key or the header', async () => {
    const { instance, log } = gate()
    await instance.check(attempt({ email: 'e2e@example.com', fullName: 'E2E Admin', testRunHeader: 'wrong-header-value' }))
    expect(log).toHaveBeenCalledWith('signup_test_header_refused', { key_set: true, example_email: true })
    const unset = gate({ testRunKey: () => configuredSecret(SSM_PLACEHOLDER) })
    await unset.instance.check(attempt({ email: 'e2e@example.com', fullName: 'E2E Admin', testRunHeader: TEST_KEY }))
    expect(unset.log).toHaveBeenCalledWith('signup_test_header_refused', { key_set: false, example_email: true })
    const shortKey = gate({ testRunKey: () => configuredSecret('short-key') })
    await shortKey.instance.check(attempt({ email: 'e2e@example.com', fullName: 'E2E Admin', testRunHeader: 'short-key' }))
    expect(shortKey.log).toHaveBeenCalledWith('signup_test_header_refused', { key_set: false, example_email: true })
    const logged = JSON.stringify([...log.mock.calls, ...unset.log.mock.calls, ...shortKey.log.mock.calls])
    expect(logged).not.toContain(TEST_KEY)
    expect(logged).not.toContain('wrong-header-value')
    expect(logged).not.toContain('short-key')
  })

  it('logs nothing about the header when there is none, or when it is accepted', async () => {
    const { instance, log } = gate()
    await instance.check(attempt())
    await instance.check(attempt({ email: 'sea-n-shore-e2e-1-admin@example.com', fullName: 'E2E Hiring Admin 1', botToken: null, testRunHeader: TEST_KEY }))
    expect(log).not.toHaveBeenCalledWith('signup_test_header_refused', expect.anything())
  })

  it('has no test bypass at all while the key in SSM is still the placeholder', async () => {
    const { instance } = gate({ testRunKey: () => configuredSecret(SSM_PLACEHOLDER) })
    await expect(instance.check(attempt({ email: 'e2e@example.com', fullName: 'E2E Admin', testRunHeader: SSM_PLACEHOLDER }))).resolves.toMatchObject({ ok: false })
    expect(isTestRunRequest(SSM_PLACEHOLDER, configuredSecret(SSM_PLACEHOLDER))).toBe(false)
    expect(isTestRunRequest('', TEST_KEY)).toBe(false)
  })
})

describe('decision 1: the signed sign-up ticket the PreSignUp Lambda checks', () => {
  it('is valid for its own email for 10 minutes, and nothing else', () => {
    const ticket = issueSignupTicket(KEY, 'captain@gmail.com', NOW)
    expect(ticket).toMatch(/^v1\.\d{13}\.[0-9a-f]{64}$/)
    expect(verifySignupTicket(KEY, 'CAPTAIN@gmail.com ', ticket, NOW + 60_000)).toBe(true)
    expect(verifySignupTicket(KEY, 'other@gmail.com', ticket, NOW)).toBe(false)
    expect(verifySignupTicket(KEY, 'captain@gmail.com', ticket, NOW + SIGNUP_TICKET_TTL_MS + 1)).toBe(false)
    expect(verifySignupTicket('x'.repeat(48), 'captain@gmail.com', ticket, NOW)).toBe(false)
    expect(verifySignupTicket(KEY, 'captain@gmail.com', `${ticket.slice(0, -1)}${ticket.endsWith('0') ? '1' : '0'}`, NOW)).toBe(false)
    const tooFar = `v1.${NOW + SIGNUP_TICKET_TTL_MS * 3}.${'0'.repeat(64)}`
    expect(verifySignupTicket(KEY, 'captain@gmail.com', tooFar, NOW)).toBe(false)
    expect(verifySignupTicket(KEY, 'captain@gmail.com', undefined, NOW)).toBe(false)
  })
})

describe('the sign-up action with the gate', () => {
  function setup(decision: Awaited<ReturnType<ReturnType<typeof createSignupGate>['check']>>) {
    const api = { signUp: vi.fn(async () => ({ userSub: 'sub', userConfirmed: false })), resendConfirmationCode: vi.fn() }
    const check = vi.fn(async () => decision)
    const actions = createCognitoAuthActions({
      api: api as never, cookieStore: { get: () => undefined, set: () => undefined, delete: () => undefined } as never,
      siteUrl: 'https://seanshore.in', signupGate: { check }, testRunHeader: 'hdr', clientIp: '203.0.113.9',
    })
    const form = new FormData()
    for (const [key, value] of Object.entries({ fullName: 'Asha Singh', email: 'asha@gmail.com', password: 'LongEnoughPass1!', 'cf-turnstile-response': 'tok' })) form.set(key, value)
    return { api, check, actions, form }
  }

  it('sends the gate the bot token, header and IP, and Cognito the ticket as ValidationData', async () => {
    const { api, check, actions, form } = setup({ ok: true, ticket: 'v1.ticket', testRun: false })
    await expect(actions.signUp({}, form)).resolves.toEqual({ message: 'Check your email to continue.' })
    expect(check).toHaveBeenCalledWith({ email: 'asha@gmail.com', fullName: 'Asha Singh', botToken: 'tok', testRunHeader: 'hdr', ip: '203.0.113.9' })
    expect(api.signUp).toHaveBeenCalledWith(expect.objectContaining({ username: 'asha@gmail.com', validationData: { sns_signup_ticket: 'v1.ticket' } }))
  })

  it('shows the gate’s message and never calls Cognito when refused', async () => {
    const { api, actions, form } = setup({ ok: false, error: RESERVED_NAME_MESSAGE, reason: 'reserved_name' })
    await expect(actions.signUp({}, form)).resolves.toEqual({ error: RESERVED_NAME_MESSAGE })
    expect(api.signUp).not.toHaveBeenCalled()
  })
})
