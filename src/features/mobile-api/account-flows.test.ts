import { describe, expect, it, vi } from 'vitest'
import { createCognitoAuthActions } from '@/features/auth/cognito-actions'
import { CognitoApiError } from '@/lib/auth/cognito-api'
import { createMobileAccountFlows, MOBILE_ACCOUNT_MESSAGES } from './account-flows'
import type { IntegrityResult } from './app-integrity/app-attest'
import type { AppSignUpMode } from './app-integrity/config'

/**
 * The app's account routes run the website's real actions (createCognitoAuthActions) over a fake Cognito, so these
 * tests check the website's own rules reach the app unchanged. Placeholder data only.
 */
function setup(options: { mode?: AppSignUpMode; configured?: boolean; limited?: boolean; verdict?: IntegrityResult } = {}) {
  const api = {
    signIn: vi.fn(),
    respondToNewPassword: vi.fn(),
    signUp: vi.fn(async () => ({ userSub: 'sub-1', userConfirmed: false })),
    resendConfirmationCode: vi.fn(async () => undefined),
    confirmSignUp: vi.fn(async () => undefined),
    forgotPassword: vi.fn(async () => undefined),
    confirmForgotPassword: vi.fn(async () => undefined),
    revokeToken: vi.fn(),
  }
  const consume = vi.fn(async () => (options.limited ? { allowed: false as const, reason: 'rate_limited' as const } : { allowed: true as const }))
  const gate = { check: vi.fn<(input: object) => Promise<{ ok: true; ticket: string; testRun: false }>>(async () => ({ ok: true, ticket: 'v1.ticket', testRun: false })) }
  const verifyAppIntegrity = vi.fn(async () => options.verdict ?? { ok: true as const })
  const log = vi.fn()
  const flows = createMobileAccountFlows({
    signUpMode: () => options.mode ?? 'open',
    issueChallenge: () => 'c1.challenge',
    verifyAppIntegrity,
    log,
    actions: (request, actionOptions) => options.configured === false ? null : createCognitoAuthActions({
      api,
      cookieStore: { get: () => undefined, set: () => undefined, delete: () => undefined },
      siteUrl: 'https://seanshore.net',
      emailLimiter: { consume } as never,
      clientIp: request.headers.get('x-test-ip'),
      signupGate: actionOptions?.appVerified ? { check: (input) => gate.check({ ...input, appVerified: true } as never) } : gate,
      testRunHeader: null,
    }),
  })
  return { flows, api, consume, gate, verifyAppIntegrity, log }
}

function post(path: string, body: unknown) {
  return new Request(`https://seanshore.net/api/mobile/v1/auth/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-ip': '203.0.113.7' },
    body: JSON.stringify(body),
  })
}

async function json(response: Response) {
  return response.json() as Promise<{ next?: string; message?: string; confirmed?: boolean; sent?: boolean; passwordReset?: boolean; error?: { code: string; message: string } }>
}

const signUp = { fullName: 'Placeholder Member', email: 'Member@Example.org', password: 'Placeholder-pass-123' }

describe('POST /api/mobile/v1/auth/sign-up', () => {
  it('creates the account through the website’s gate (rules, ticket) and limits', async () => {
    const { flows, api, gate, consume } = setup()
    const response = await flows.signUp(post('sign-up', signUp))

    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({ next: 'confirm_email', message: 'Check your email to continue.' })
    expect(gate.check).toHaveBeenCalledWith(expect.objectContaining({ email: 'member@example.org', fullName: 'Placeholder Member', botToken: null, ip: '203.0.113.7' }))
    expect(consume).toHaveBeenCalledWith(expect.objectContaining({ action: 'sign_up', email: 'member@example.org' }))
    expect(api.signUp).toHaveBeenCalledWith(expect.objectContaining({ username: 'member@example.org', validationData: { sns_signup_ticket: 'v1.ticket' } }))
  })

  it('gives a taken email the same answer as a new one (never says the account exists)', async () => {
    const { flows, api } = setup()
    api.signUp.mockRejectedValueOnce(new CognitoApiError('UsernameExistsException'))
    expect(await json(await flows.signUp(post('sign-up', signUp)))).toEqual({ next: 'confirm_email', message: 'Check your email to continue.' })
  })

  it('is refused (and nothing sent to Cognito) while the server needs a web bot check', async () => {
    const { flows, api } = setup({ mode: 'off' })
    const response = await flows.signUp(post('sign-up', signUp))
    expect(response.status).toBe(503)
    expect(await json(response)).toEqual({ error: { code: 'not_available', message: MOBILE_ACCOUNT_MESSAGES.signUpOnWebsite } })
    expect(api.signUp).not.toHaveBeenCalled()
  })

  it('names the password rules the website names, and answers 429 when limited', async () => {
    const weak = setup()
    const response = await weak.flows.signUp(post('sign-up', { ...signUp, password: 'short' }))
    expect(response.status).toBe(400)
    expect((await json(response)).error?.message).toMatch(/12 characters/)

    const limited = setup({ limited: true })
    expect((await limited.flows.signUp(post('sign-up', signUp))).status).toBe(429)
    expect(limited.api.signUp).not.toHaveBeenCalled()
  })

  it('answers not_available until the app client is configured', async () => {
    const { flows } = setup({ configured: false })
    expect((await flows.signUp(post('sign-up', signUp))).status).toBe(503)
  })
})

describe('app sign-up’s bot check (App Attest / Play Integrity, behind the switch)', () => {
  const proof = { platform: 'ios' as const, challenge: 'c1.challenge', keyId: 'a2V5', attestation: 'YXR0' }

  it('hands out a challenge only while the switch is on', async () => {
    expect(await json(await setup({ mode: 'app_check' }).flows.appCheck())).toEqual({ challenge: 'c1.challenge', expiresIn: 300 })
    const off = await setup({ mode: 'off' }).flows.appCheck()
    expect(off.status).toBe(503)
    expect((await json(off)).error?.code).toBe('not_available')
    expect(await json(await setup({ mode: 'open' }).flows.appCheck())).toEqual({ challenge: null, expiresIn: 0 })
  })

  it('creates the account once Apple or Google vouches for this email, in place of Turnstile', async () => {
    const { flows, api, gate, verifyAppIntegrity } = setup({ mode: 'app_check' })
    const response = await flows.signUp(post('sign-up', { ...signUp, appCheck: proof }))
    expect(response.status).toBe(200)
    expect(verifyAppIntegrity).toHaveBeenCalledWith(proof, 'member@example.org')
    expect(gate.check).toHaveBeenCalledWith(expect.objectContaining({ appVerified: true, email: 'member@example.org' }))
    expect(api.signUp).toHaveBeenCalled()
  })

  it('refuses a sign-up without a proof, or with one that fails, and logs only the platform and a fixed reason', async () => {
    const missing = setup({ mode: 'app_check' })
    const response = await missing.flows.signUp(post('sign-up', signUp))
    expect(response.status).toBe(403)
    expect(await json(response)).toEqual({ error: { code: 'app_check_failed', message: MOBILE_ACCOUNT_MESSAGES.appCheckFailed } })
    expect(missing.api.signUp).not.toHaveBeenCalled()

    const failed = setup({ mode: 'app_check', verdict: { ok: false, reason: 'nonce' } })
    expect((await failed.flows.signUp(post('sign-up', { ...signUp, appCheck: proof }))).status).toBe(403)
    expect(failed.log).toHaveBeenCalledWith('[mobile_app_check_failed]', { platform: 'ios', reason: 'nonce' })
    expect(failed.gate.check).not.toHaveBeenCalled()
    expect(failed.api.signUp).not.toHaveBeenCalled()
  })
})

describe('confirming the email', () => {
  it('confirms with the code, and resends a code', async () => {
    const { flows, api } = setup()
    expect(await json(await flows.confirmEmail(post('confirm-email', { email: 'member@example.org', code: '123456' })))).toEqual({ confirmed: true, message: 'Email confirmed.' })
    expect(api.confirmSignUp).toHaveBeenCalledWith({ username: 'member@example.org', code: '123456' })

    expect(await json(await flows.resendCode(post('resend-code', { email: 'member@example.org' })))).toEqual({ sent: true, message: 'Confirmation code sent.' })
  })

  it('explains a wrong or expired code', async () => {
    const { flows, api } = setup()
    api.confirmSignUp.mockRejectedValueOnce(new CognitoApiError('CodeMismatchException'))
    const response = await flows.confirmEmail(post('confirm-email', { email: 'member@example.org', code: '000000' }))
    expect(response.status).toBe(400)
    expect((await json(response)).error?.message).toBe('The confirmation code is invalid or expired. Try again.')
  })
})

describe('forgotten password', () => {
  it('answers the same whether or not the account exists', async () => {
    const { flows, api } = setup()
    const known = await json(await flows.forgotPassword(post('forgot-password', { email: 'member@example.org' })))
    api.forgotPassword.mockRejectedValueOnce(new CognitoApiError('UserNotFoundException'))
    const unknown = await json(await flows.forgotPassword(post('forgot-password', { email: 'nobody@example.org' })))
    expect(known).toEqual({ next: 'confirm_reset', message: 'If the account exists, a reset code is on its way.' })
    expect(unknown).toEqual(known)
  })

  it('sets the new password with the code', async () => {
    const { flows, api } = setup()
    const response = await flows.resetPassword(post('reset-password', { email: 'member@example.org', code: '123456', password: 'Placeholder-pass-456' }))
    expect(await json(response)).toEqual({ passwordReset: true, message: 'Password updated. You can sign in now.' })
    expect(api.confirmForgotPassword).toHaveBeenCalledWith({ username: 'member@example.org', code: '123456', newPassword: 'Placeholder-pass-456' })
  })

  it('refuses bodies that are not the expected JSON before reaching Cognito', async () => {
    const { flows, api } = setup()
    expect((await flows.forgotPassword(post('forgot-password', { email: 'not-an-email' }))).status).toBe(400)
    expect((await flows.resetPassword(post('reset-password', { email: 'member@example.org' }))).status).toBe(400)
    expect(api.forgotPassword).not.toHaveBeenCalled()
  })
})
