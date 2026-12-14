import { createPrivateKey, type KeyObject } from 'node:crypto'
import { configuredSecret } from '@/features/auth/signup-gate'
import { MOBILE_APP_PACKAGE } from '../app-integrity/config'

/**
 * Sign in with Apple (mobile app, Dec 2026): the server's settings. Set by Architecture on the web task in the
 * January setup; until all are present, POST /auth/apple answers 503 `not_available` and the app shows no Apple
 * button (GET /config `signIn.apple`).
 *
 * - APPLE_TEAM_ID                 the Apple Developer team id (public; also used by App Attest).
 * - APPLE_SIGN_IN_KEY_ID          the id of the "Sign in with Apple" key (public).
 * - APPLE_SIGN_IN_PRIVATE_KEY     SECRET: that key's .p8 file (PEM). Aditya creates it in the Apple Developer account
 *                                 and stores it himself; nobody pastes it into chat or a PR. Signs the short-lived
 *                                 client secret for Apple's token and revoke endpoints.
 * - APPLE_SIGN_IN_PROOF_KEY       SECRET: a random key (at least 32 characters) shared with the CUSTOM_AUTH Lambda
 *                                 (infra/aws/app/lambda/cognito-apple-custom-auth.mjs), which reads the same value
 *                                 from SSM. Generated, never typed by a person.
 *
 * The client id is the app's bundle id: the app's native sheet issues tokens for it.
 */
export const APPLE_CLIENT_ID = MOBILE_APP_PACKAGE

export type AppleSignInConfig = {
  clientId: string
  teamId: string
  keyId: string
  privateKey: KeyObject
  proofKey: string
}

type Environment = Readonly<Record<string, string | undefined>>

let cachedKey: { pem: string; key: KeyObject } | null = null

function privateKey(pem: string): KeyObject | null {
  if (cachedKey?.pem === pem) return cachedKey.key
  try {
    const key = createPrivateKey({ key: pem.replace(/\\n/g, '\n'), format: 'pem' })
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null
    cachedKey = { pem, key }
    return key
  } catch {
    return null
  }
}

export function appleSignInConfig(environment: Environment = process.env): AppleSignInConfig | null {
  const teamId = environment.APPLE_TEAM_ID?.trim() ?? ''
  const keyId = environment.APPLE_SIGN_IN_KEY_ID?.trim() ?? ''
  const pem = configuredSecret(environment.APPLE_SIGN_IN_PRIVATE_KEY)
  const proofKey = configuredSecret(environment.APPLE_SIGN_IN_PROOF_KEY)
  if (!/^[A-Z0-9]{10}$/.test(teamId) || !/^[A-Z0-9]{10}$/.test(keyId) || !pem || !proofKey || proofKey.length < 32) return null
  const key = privateKey(pem)
  return key ? { clientId: APPLE_CLIENT_ID, teamId, keyId, privateKey: key, proofKey } : null
}
