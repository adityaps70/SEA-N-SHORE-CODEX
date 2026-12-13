import { z } from 'zod'
import type { CognitoAuthActionState, createCognitoAuthActions } from '@/features/auth/cognito-actions'
import { AUTH_EMAIL_RATE_LIMITED_MESSAGE } from '@/lib/errors/user-messages'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1, Dec 2026): create an account, confirm the email, and reset a forgotten password, from the app.
 *
 * These run the website's own code (createCognitoAuthActions) on the app's Cognito client, so the rules are the same
 * word for word: the email and name rules from Admin › Settings, disposable addresses refused, the per-email and
 * per-IP limits, the password rules, and answers that never say whether an account exists ("Check your email to
 * continue" for a taken address; "If the account exists, a reset code is on its way").
 *
 * Sign-up's bot check: the website uses Cloudflare Turnstile, which only runs in a web page, and the app shows no web
 * pages but legal and help ones. Until the owner chooses the app's own bot check, app sign-up is refused with
 * 503 `not_available` wherever Turnstile is configured (staging and production), and the app sends people to the
 * website to create their account. Nothing is weaker than on the website.
 */
type AccountActions = Pick<
  ReturnType<typeof createCognitoAuthActions>,
  'signUp' | 'resendConfirmationCode' | 'confirmSignUp' | 'requestPasswordReset' | 'confirmPasswordReset'
>

export type MobileAccountFlowsDependencies = {
  /** The website's account actions on the app's Cognito client, for this request; null until that client exists. */
  actions: (request: Request) => AccountActions | null
  /** False while app sign-ups cannot pass a bot check (see above). */
  appSignUpAllowed: () => boolean
}

export const MOBILE_ACCOUNT_MESSAGES = {
  signUpOnWebsite: 'Create your account on the Sea N Shore website for now, then sign in here.',
  notAvailable: 'This isn’t available in the app yet.',
} as const

const email = z.string().trim().toLowerCase().email().max(254)
const text = (max: number) => z.string().max(max)
const signUpBody = z.object({ fullName: text(200), email: text(320), password: text(200) })
const emailBody = z.object({ email })
const confirmBody = z.object({ email, code: text(20) })
const resetBody = z.object({ email, code: text(20), password: text(200) })

function form(fields: Record<string, string>) {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) data.set(key, value)
  return data
}

/** The website's answer as the mobile shape: a refusal keeps the website's plain message; too many tries is a 429. */
function refusal(result: CognitoAuthActionState) {
  const message = result.error ?? 'Something went wrong. Try again.'
  if (message === AUTH_EMAIL_RATE_LIMITED_MESSAGE || /^Too many /.test(message)) return mobileError(429, 'too_many_attempts', message)
  return mobileError(400, 'invalid_request', message)
}

export function createMobileAccountFlows(dependencies: MobileAccountFlowsDependencies) {
  async function run<T>(
    request: Request,
    schema: z.ZodType<T>,
    invalidMessage: string,
    work: (actions: AccountActions, body: T) => Promise<Response>,
  ): Promise<Response> {
    const read = await readMobileJsonBody(request)
    if (!read.ok) return read.response
    const parsed = schema.safeParse(read.body)
    if (!parsed.success) return mobileError(400, 'invalid_request', invalidMessage)
    const actions = dependencies.actions(request)
    if (!actions) return mobileError(503, 'not_available', MOBILE_ACCOUNT_MESSAGES.notAvailable)
    return work(actions, parsed.data)
  }

  return {
    /** POST /api/mobile/v1/auth/sign-up `{ fullName, email, password }` → `{ next: 'confirm_email', message }`. */
    async signUp(request: Request) {
      if (!dependencies.appSignUpAllowed()) return mobileError(503, 'not_available', MOBILE_ACCOUNT_MESSAGES.signUpOnWebsite)
      return run(request, signUpBody, 'Enter your full name, email and a password.', async (actions, body) => {
        const result = await actions.signUp({}, form(body))
        return result.error ? refusal(result) : mobileJson({ next: 'confirm_email', message: result.message ?? 'Check your email to continue.' })
      })
    },

    /** POST /api/mobile/v1/auth/confirm-email `{ email, code }` → `{ confirmed: true }`; the app then signs in. */
    async confirmEmail(request: Request) {
      return run(request, confirmBody, 'Enter a valid confirmation code.', async (actions, body) => {
        const result = await actions.confirmSignUp({}, form(body))
        return result.error ? refusal(result) : mobileJson({ confirmed: true, message: result.message ?? 'Email confirmed.' })
      })
    },

    /** POST /api/mobile/v1/auth/resend-code `{ email }` → `{ sent: true }`. */
    async resendCode(request: Request) {
      return run(request, emailBody, 'Enter a valid email address.', async (actions, body) => {
        const result = await actions.resendConfirmationCode({}, form(body))
        return result.error ? refusal(result) : mobileJson({ sent: true, message: result.message ?? 'Confirmation code sent.' })
      })
    },

    /** POST /api/mobile/v1/auth/forgot-password `{ email }` → `{ next: 'confirm_reset', message }`, account or not. */
    async forgotPassword(request: Request) {
      return run(request, emailBody, 'Enter a valid email address.', async (actions, body) => {
        const result = await actions.requestPasswordReset({}, form(body))
        return result.error ? refusal(result) : mobileJson({ next: 'confirm_reset', message: result.message ?? 'If the account exists, a reset code is on its way.' })
      })
    },

    /** POST /api/mobile/v1/auth/reset-password `{ email, code, password }` → `{ passwordReset: true }`. */
    async resetPassword(request: Request) {
      return run(request, resetBody, 'Check the reset details and try again.', async (actions, body) => {
        const result = await actions.confirmPasswordReset({}, form({ ...body, passwordConfirmation: body.password }))
        return result.error ? refusal(result) : mobileJson({ passwordReset: true, message: result.message ?? 'Password updated. You can sign in now.' })
      })
    },
  }
}

export type MobileAccountFlows = ReturnType<typeof createMobileAccountFlows>
