import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider'
import { query } from '@/lib/db/client'
import { getCognitoEnvironment } from '@/lib/env'
import { accountSecurityKey } from '@/features/account-security/keys'
import { mobileCognitoApi } from '../production-auth-flows'
import { createAppleAccounts } from './accounts'
import { createAppleClient } from './apple-client'
import { appleSignInConfig } from './config'
import { createAppleSignIn } from './flows'
import { createAppleKeySource } from './identity-token'
import { createAppleSignInRepository } from './repository'

let adminClient: { region: string; client: CognitoIdentityProviderClient } | null = null

function accounts() {
  const environment = getCognitoEnvironment()
  if (!environment.AWS_COGNITO_USER_POOL_ID || !environment.AWS_COGNITO_REGION) return null
  if (adminClient?.region !== environment.AWS_COGNITO_REGION) {
    adminClient = { region: environment.AWS_COGNITO_REGION, client: new CognitoIdentityProviderClient({ region: environment.AWS_COGNITO_REGION }) }
  }
  return createAppleAccounts({ userPoolId: environment.AWS_COGNITO_USER_POOL_ID, client: adminClient.client })
}

/** Production Sign in with Apple for the app (flows.ts), on the app's own Cognito client. */
export const appleSignIn = createAppleSignIn({
  config: () => appleSignInConfig(),
  cognito: mobileCognitoApi,
  keys: createAppleKeySource(),
  appleClient: (config) => createAppleClient(config),
  accounts,
  repository: createAppleSignInRepository({ query: (text, values) => query(text, values) }),
  vaultKey: () => accountSecurityKey('apple-refresh-token'),
  challengeKey: () => accountSecurityKey('mobile-sign-in-challenge'),
})
