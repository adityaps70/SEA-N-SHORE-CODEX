import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { accessTokenClaims, type DeletionReauth } from '@/features/account-deletion/reauth'
import { AccountDeletionError } from '@/features/account-deletion/service'
import { readBearerToken } from './auth'
import { mobileError, mobileJson, readMobileJsonBody } from './http'
import { signedInRecently } from './route-handler'

/**
 * Mobile app (API v1): deleting the account from the app (Apple 5.1.1(v), Google Play account deletion), with the
 * website's own deletion (features/account-deletion/service.ts): auto-renew is turned off first, then everything is
 * deleted in one transaction, then refunds, attendee notices, other sign-ins and the Apple revocation.
 *
 * GET  /account/delete → `{ available, passwordAvailable, signedInRecently, autoRenewOn }`
 * POST /account/delete `{ confirmation: "DELETE", password? }` → `{ deleted: true }`
 *
 * The member proves it is them in one of two ways:
 * - their Sea N Shore password (email accounts), checked with Cognito as on the website; or
 * - a sign-in within the last 10 minutes (the access token's auth_time, which refreshing does not move), for any
 *   account: Google and Apple accounts have no password the member knows. The Cognito user is then removed by name.
 * Legacy mobile-number accounts can't do either (SMS codes are retired): `available` is false and support deletes them.
 *
 * Errors: 400 invalid_request, 403 password_incorrect (never 401: the app signs out on any 401), 403
 * recent_sign_in_required, 409 not_available, 409 conflict (auto-renew could not be turned off; nothing deleted),
 * 500 server_error (the sign-in was removed but the cleanup did not finish; support is told by the log).
 */
export type MobileAccountDeletionDeps = {
  /** Which check applies to this member's sign-in (the website's resolveDeletionReauth). */
  reauth: (user: AwsVerifiedUser, accessToken: string, now: Date) => Promise<DeletionReauth>
  /** True when this Cognito user signs in with Apple (an Apple account may have no password the member knows). */
  signsInWithApple: (username: string) => Promise<boolean>
  /** True while a plan this member pays for would renew (it is turned off before anything is deleted). */
  autoRenewOn: (profileId: string) => Promise<boolean>
  deleteWithPassword: (input: {
    profileId: string
    email: string | null
    password: string
    cognitoSub: string
    sessionAccessToken: string
    /** The Cognito user to remove once the password checks out (by name: the app's token may not allow self-deletion). */
    username: string
  }) => Promise<unknown>
  /** After a recent sign-in: deletes the account and removes the Cognito user by name. */
  deleteVerified: (input: { profileId: string; cognitoSub: string; username: string }) => Promise<unknown>
  now?: () => number
}

const deleteBody = z.object({
  confirmation: z.literal('DELETE'),
  password: z.string().min(1).max(256).optional(),
}).strict()

function failure(error: unknown) {
  if (error instanceof AccountDeletionError) {
    switch (error.code) {
      case 'account_deletion_reauthentication_failed':
        return mobileError(403, 'password_incorrect', 'That password isn’t right. Try again.')
      case 'account_deletion_reauthentication_unavailable':
        return mobileError(409, 'not_available', 'We can’t confirm it’s you right now. Sign out, sign in again, then delete your account within 10 minutes.')
      case 'account_deletion_billing_cancel_failed':
        return mobileError(409, 'conflict', 'We couldn’t turn off auto-renew for your plan, so nothing was deleted. Try again in a few minutes.')
      case 'account_deletion_cleanup_failed':
        return mobileError(500, 'server_error', 'Your sign-in was removed, but the rest of your account could not be fully deleted. Please contact Sea N Shore support.')
    }
  }
  throw error
}

export function createMobileAccountDeletion(deps: MobileAccountDeletionDeps) {
  const now = deps.now ?? Date.now

  async function check(user: AwsVerifiedUser, request: Request) {
    const accessToken = readBearerToken(request.headers) ?? ''
    const reauth = await deps.reauth(user, accessToken, new Date(now()))
    const recent = signedInRecently(request, now())
    const username = reauth.method === 'recent_sign_in' ? reauth.username : accessTokenClaims(accessToken).username
    return { accessToken, reauth, recent, username }
  }

  return {
    async status(user: AwsVerifiedUser, request: Request) {
      const { reauth, recent, username } = await check(user, request)
      const passwordAvailable = reauth.method === 'password' && !(username && await deps.signsInWithApple(username))
      return mobileJson({
        available: reauth.method !== 'unavailable',
        passwordAvailable,
        signedInRecently: recent,
        autoRenewOn: await deps.autoRenewOn(user.id),
      })
    },

    async remove(user: AwsVerifiedUser, request: Request) {
      const read = await readMobileJsonBody(request)
      if (!read.ok) return read.response
      const parsed = deleteBody.safeParse(read.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Type DELETE to confirm.')

      const { accessToken, reauth, recent, username } = await check(user, request)
      if (reauth.method === 'unavailable') {
        return mobileError(409, 'not_available', 'This account can’t be deleted in the app. Email support and we’ll delete it for you.')
      }

      try {
        if (reauth.method === 'password' && parsed.data.password && username) {
          await deps.deleteWithPassword({
            profileId: user.id,
            email: user.email,
            password: parsed.data.password,
            cognitoSub: user.cognitoSub,
            sessionAccessToken: accessToken,
            username,
          })
        } else if (recent && username) {
          await deps.deleteVerified({ profileId: user.id, cognitoSub: user.cognitoSub, username })
        } else {
          return mobileError(403, 'recent_sign_in_required', reauth.method === 'password'
            ? 'Enter your password to delete your account.'
            : 'For your security, sign out and sign in again, then delete your account within 10 minutes.')
        }
      } catch (error) {
        return failure(error)
      }
      return mobileJson({ deleted: true })
    },
  }
}
