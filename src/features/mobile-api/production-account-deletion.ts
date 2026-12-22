import { createCognitoApi } from '@/lib/auth/cognito-api'
import { query } from '@/lib/db/client'
import { getCognitoEnvironment } from '@/lib/env'
import { accessTokenClaims, resolveDeletionReauth } from '@/features/account-deletion/reauth'
import { deleteIdentityByUsername } from '@/features/account-deletion/reauth-runtime'
import { runtimeAccountDeletionEffects, runtimeAccountDeletionService } from '@/features/account-deletion/runtime-service'
import { createAccountDeletionService } from '@/features/account-deletion/service'
import { signInIdentityRepository } from '@/features/auth/sign-in-identity-repository'
import { hasAutoRenewToStop } from '@/features/billing/account-closure'
import { createMobileAccountDeletion } from './account-deletion'

async function signsInWithApple(username: string) {
  const [table] = await query<{ present: boolean }>(`select to_regclass('public.apple_sign_ins') is not null as present`)
  if (!table?.present) return false
  const rows = await query(`select 1 from public.apple_sign_ins where cognito_username = $1 limit 1`, [username])
  return rows.length > 0
}

/** Mobile app: account deletion wired to Cognito, the database, Cashfree and S3 (the website's deletion). */
export const mobileAccountDeletion = createMobileAccountDeletion({
  async reauth(user, accessToken, now) {
    const claims = accessTokenClaims(accessToken)
    const identities = await signInIdentityRepository.listSignInIdentities(user.id)
    const identity = identities.find((entry) => entry.providerSubject === user.cognitoSub) ?? null
    return resolveDeletionReauth({ identity, sessionEmail: user.email, sessionUsername: claims.username, authTime: claims.authTime, now })
  },
  signsInWithApple,
  autoRenewOn: (profileId) => hasAutoRenewToStop(profileId),
  async deleteWithPassword(input) {
    const environment = getCognitoEnvironment()
    const cognito = createCognitoApi({ region: environment.AWS_COGNITO_REGION, clientId: environment.AWS_COGNITO_CLIENT_ID })
    // The password is checked as on the website; the Cognito user is then removed by name, because the app's token
    // (and the MFA case, which has no fresh token) may not carry the scope that self-deletion needs.
    const service = createAccountDeletionService({
      api: { signIn: (credentials) => cognito.signIn(credentials), deleteUser: () => deleteIdentityByUsername(input.username) },
      effects: runtimeAccountDeletionEffects(),
      getSessionAccessToken: async () => input.sessionAccessToken,
    })
    return service.deleteAccount({ profileId: input.profileId, email: input.email, password: input.password, cognitoSub: input.cognitoSub })
  },
  deleteVerified: (input) => runtimeAccountDeletionService.deleteVerifiedAccount({
    profileId: input.profileId,
    cognitoSub: input.cognitoSub,
    deleteIdentity: () => deleteIdentityByUsername(input.username),
  }),
})
