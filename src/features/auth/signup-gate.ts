import { createHmac, timingSafeEqual } from 'node:crypto'
import type { SignupProtection } from '@/features/site-settings/schemas'
import { BLOCKED_EMAIL_MESSAGE, isBlockedEmail, RESERVED_NAME_MESSAGE, reservedWordIn } from './signup-rules'

/**
 * Sign-up protection (owner, 1 Dec): everything checked before the app asks Cognito to create an account.
 *
 * 1–3. The email and name rules from Admin › Settings (signup-rules.ts).
 * 4.   Cloudflare Turnstile, verified here on the server with Cloudflare (siteverify).
 * 9.   Our CI test runs skip the bot check and the name rule only when they send the secret test header AND sign up
 *      with an @example.com address. The header's key is a GitHub Actions secret, also kept in an SSM parameter for
 *      the app; while that parameter holds its placeholder, nobody can skip anything.
 * Decision 1: a sign-up that passed is given a short signed ticket (10 minutes, for this email only). Cognito passes
 *      it to the PreSignUp Lambda, which refuses an email sign-up without a valid one, so calling Cognito directly
 *      (the public client id is visible to anyone) no longer skips these checks.
 */

export const TEST_RUN_HEADER = 'x-sns-test-run'
export const SIGNUP_TICKET_ATTRIBUTE = 'sns_signup_ticket'
export const SIGNUP_TICKET_TTL_MS = 10 * 60_000
/** The value Terraform writes into the SSM parameters; the owner replaces it in the AWS console. */
export const SSM_PLACEHOLDER = 'set-in-aws-console'

export const BOT_CHECK_FAILED_MESSAGE = 'We couldn’t confirm you’re not a robot. Please try again.'
export const BOT_CHECK_UNAVAILABLE_MESSAGE = 'We couldn’t check your sign-up just now. Please try again in a moment.'

/** A configured secret (not empty, not the placeholder), else null. */
export function configuredSecret(value: string | null | undefined) {
  const trimmed = value?.trim()
  return trimmed && trimmed !== SSM_PLACEHOLDER && trimmed.length >= 16 ? trimmed : null
}

function signatureOf(key: string, email: string, expiresAt: number) {
  return createHmac('sha256', key).update(`sns-signup-ticket|v1|${email.trim().toLowerCase()}|${expiresAt}`).digest('hex')
}

/** "v1.<expires ms>.<hex HMAC>": the ticket the PreSignUp Lambda checks (same format in cognito-pre-sign-up-link.mjs). */
export function issueSignupTicket(key: string, email: string, now: number) {
  const expiresAt = now + SIGNUP_TICKET_TTL_MS
  return `v1.${expiresAt}.${signatureOf(key, email, expiresAt)}`
}

export function verifySignupTicket(key: string, email: string, ticket: unknown, now: number) {
  if (typeof ticket !== 'string') return false
  const match = /^v1\.(\d{13})\.([0-9a-f]{64})$/.exec(ticket)
  if (!match) return false
  const expiresAt = Number(match[1])
  if (!(expiresAt > now) || expiresAt - now > SIGNUP_TICKET_TTL_MS) return false
  const wanted = Buffer.from(signatureOf(key, email, expiresAt), 'hex')
  const actual = Buffer.from(match[2]!, 'hex')
  return wanted.length === actual.length && timingSafeEqual(wanted, actual)
}

/** True only when the request carries the configured test-run key (compared in constant time). */
export function isTestRunRequest(headerValue: string | null | undefined, bypassKey: string | null) {
  if (!bypassKey || !headerValue) return false
  const expected = Buffer.from(bypassKey)
  const actual = Buffer.from(headerValue.trim())
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export function isExampleEmail(email: string) {
  return /@example\.com$/i.test(email.trim())
}

export type TurnstileOutcome = 'ok' | 'failed' | 'unavailable'

/** Asks Cloudflare whether a Turnstile token is genuine (https://challenges.cloudflare.com/turnstile/v0/siteverify). */
export async function verifyTurnstileToken(input: { secret: string; token: string; ip: string | null; fetcher?: typeof fetch }): Promise<TurnstileOutcome> {
  const fetcher = input.fetcher ?? fetch
  try {
    const body = new URLSearchParams({ secret: input.secret, response: input.token })
    if (input.ip) body.set('remoteip', input.ip)
    const response = await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body, signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok) return 'unavailable'
    const result = await response.json() as { success?: unknown }
    return result.success === true ? 'ok' : 'failed'
  } catch {
    return 'unavailable'
  }
}

export type SignupGateDecision = { ok: true; ticket: string | null; testRun: boolean } | { ok: false; error: string; reason: string }

export function createSignupGate(deps: {
  loadSettings: () => Promise<SignupProtection>
  turnstileSecret: () => string | null
  ticketKey: () => string | null
  testRunKey: () => string | null
  verifyTurnstile?: typeof verifyTurnstileToken
  now?: () => number
  log?: (event: string, details: Record<string, unknown>) => void
}) {
  const verify = deps.verifyTurnstile ?? verifyTurnstileToken
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((event, details) => console.warn(event, details))

  return {
    /**
     * `appVerified`: the sign-up comes from the native app and has just passed Apple App Attest or Google Play
     * Integrity (features/mobile-api/app-integrity), the app's bot check in place of Turnstile. Every other rule still
     * applies, and the ticket is issued the same way.
     */
    async check(input: { email: string; fullName: string; botToken: string | null; testRunHeader: string | null; ip: string | null; appVerified?: boolean }): Promise<SignupGateDecision> {
      const testRunKey = deps.testRunKey()
      const testRun = isExampleEmail(input.email) && isTestRunRequest(input.testRunHeader, testRunKey)
      // A request that sent the test header but was not accepted (owner, 2 Dec): yes/no facts only, never the key or header.
      if (!testRun && input.testRunHeader?.trim()) {
        log('signup_test_header_refused', { key_set: testRunKey !== null, example_email: isExampleEmail(input.email) })
      }
      const settings = await deps.loadSettings()
      if (!testRun) {
        if (isBlockedEmail(input.email, settings.blockedEmailDomains)) return { ok: false, error: BLOCKED_EMAIL_MESSAGE, reason: 'blocked_email' }
        if (reservedWordIn(input.fullName, settings.reservedWords)) return { ok: false, error: RESERVED_NAME_MESSAGE, reason: 'reserved_name' }
        const secret = deps.turnstileSecret()
        if (input.appVerified === true) {
          // The app's own bot check passed (see above); Turnstile cannot run in a native app.
        } else if (secret) {
          if (!input.botToken) return { ok: false, error: BOT_CHECK_FAILED_MESSAGE, reason: 'bot_token_missing' }
          const outcome = await verify({ secret, token: input.botToken, ip: input.ip })
          if (outcome === 'failed') return { ok: false, error: BOT_CHECK_FAILED_MESSAGE, reason: 'bot_check_failed' }
          // Cloudflare unreachable: refuse rather than let a bot through.
          if (outcome === 'unavailable') return { ok: false, error: BOT_CHECK_UNAVAILABLE_MESSAGE, reason: 'bot_check_unavailable' }
        } else {
          log('signup_bot_check_not_configured', {})
        }
      }
      const key = deps.ticketKey()
      return { ok: true, ticket: key ? issueSignupTicket(key, input.email, now()) : null, testRun }
    },
  }
}
