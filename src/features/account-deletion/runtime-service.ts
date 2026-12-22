import { cookies } from 'next/headers'
import { createCognitoApi } from '@/lib/auth/cognito-api'
import { COGNITO_COOKIE_NAMES } from '@/lib/auth/cognito-cookies'
import { query } from '@/lib/db/client'
import { getCognitoEnvironment } from '@/lib/env'
import { accountSecurityKey } from '@/features/account-security/keys'
import { createCognitoUserAdmin } from '@/features/auth/cognito-user-admin'
import { createAppleClient } from '@/features/mobile-api/apple/apple-client'
import { appleConfigFor, appleSignInConfig } from '@/features/mobile-api/apple/config'
import { openAppleToken } from '@/features/mobile-api/apple/token-vault'
import { stopAutoRenewForClosingAccount } from '@/features/billing/account-closure'
import { clearOrganizationPublicPage } from '@/features/organizations/public-page-refresh'
import { eventPaymentService } from '@/features/payments/event-payment-runtime'
import { accountDeletionRepository } from './repository'
import { createAccountDeletionService, type AccountDeletionEffects } from './service'

/** Billing, refunds, attendee notices and sign-in cleanup, shared by member and admin deletion. */
export function runtimeAccountDeletionEffects(): AccountDeletionEffects {
  const environment = getCognitoEnvironment()
  return {
    stopAutoRenew: async (profileId) => { await stopAutoRenewForClosingAccount(profileId) },
    refundTicket: async (orderId) => {
      await eventPaymentService.refundOrder({ orderId, actor: { type: 'system' }, reason: 'event_cancelled' })
    },
    notifyEventCancelled: async (attendee) => {
      await query(
        `insert into public.notifications (recipient_id, actor_id, notification_type)
         values ($1, null, 'event_cancelled')`,
        [attendee.profileId],
      )
    },
    deleteOtherSignIn: async (username) => {
      await createCognitoUserAdmin({
        userPoolId: environment.AWS_COGNITO_USER_POOL_ID,
        region: environment.AWS_COGNITO_REGION,
      }).deleteUser(username)
    },
    revokeAppleSignIn: async (signIn) => {
      const config = appleSignInConfig()
      const key = accountSecurityKey('apple-refresh-token')
      const token = key ? openAppleToken(key, signIn.refreshTokenCiphertext) : null
      if (!config || !token) throw new Error('apple_revoke_unavailable')
      // Apple only revokes a token for the bundle id it was issued to: the store app or the staff test build.
      await createAppleClient(appleConfigFor(config, signIn.clientId)).revokeRefreshToken(token)
    },
    clearOrganizationPage: (companyId) => clearOrganizationPublicPage({ companyId }, { immediate: true }),
  }
}

/** The account deletion service wired to Cognito, the database, Cashfree and S3. Server only. */
export function createRuntimeAccountDeletionService() {
  const environment = getCognitoEnvironment()
  const api = createCognitoApi({
    region: environment.AWS_COGNITO_REGION,
    clientId: environment.AWS_COGNITO_CLIENT_ID,
  })
  return createAccountDeletionService({
    api,
    effects: runtimeAccountDeletionEffects(),
    getSessionAccessToken: async () => (await cookies()).get(COGNITO_COOKIE_NAMES.access)?.value ?? null,
  })
}

export const runtimeAccountDeletionService = {
  async deleteAccount(input: {
    profileId: string
    email: string | null
    password: string
    cognitoSub?: string | null
  }) {
    return createRuntimeAccountDeletionService().deleteAccount(input)
  },

  /** Deletion after a passwordless check (a recent Google sign-in). */
  async deleteVerifiedAccount(input: {
    profileId: string
    cognitoSub?: string | null
    deleteIdentity: () => Promise<void>
  }) {
    return createRuntimeAccountDeletionService().deleteVerifiedAccount(input)
  },

  /** What deleting this member's account would do, for the delete-account screen. */
  getDeletionPlan(profileId: string) {
    return accountDeletionRepository.getDeletionPlan(profileId)
  },
}
