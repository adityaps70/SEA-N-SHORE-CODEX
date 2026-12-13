import { z } from 'zod'
import { verifyAppAttestation, type AppAttestConfig, type IntegrityResult } from './app-attest'
import { integrityClientData, integrityRequestHash, verifyIntegrityChallenge } from './challenge'
import { checkPlayIntegrityVerdict, type PlayIntegrityConfig, type PlayIntegrityPayload } from './play-integrity'

/** What the app sends with a sign-up: Apple's attestation (iOS) or Google's integrity token (Android). */
export const appIntegrityProofSchema = z.discriminatedUnion('platform', [
  z.object({ platform: z.literal('ios'), challenge: z.string().max(200), keyId: z.string().max(100), attestation: z.string().max(20_000) }),
  z.object({ platform: z.literal('android'), challenge: z.string().max(200), token: z.string().max(20_000) }),
])

export type AppIntegrityProof = z.infer<typeof appIntegrityProofSchema>

export type AppIntegrityVerifierDependencies = {
  challengeKey: () => Buffer | null
  appAttest: AppAttestConfig
  play: PlayIntegrityConfig
  /** Google's decodeIntegrityToken; null when the service account is not configured (Android proofs are refused). */
  decodePlayIntegrity: ((token: string) => Promise<PlayIntegrityPayload>) | null
  now?: () => number
}

export function createAppIntegrityVerifier(dependencies: AppIntegrityVerifierDependencies) {
  const now = dependencies.now ?? (() => Date.now())

  return async function verifyAppIntegrity(proof: AppIntegrityProof, email: string): Promise<IntegrityResult> {
    const key = dependencies.challengeKey()
    if (!key) return { ok: false, reason: 'challenge_key_missing' }
    if (!verifyIntegrityChallenge(key, proof.challenge, now())) return { ok: false, reason: 'challenge' }
    const clientData = integrityClientData(proof.challenge, email)

    if (proof.platform === 'ios') {
      return verifyAppAttestation({ attestation: proof.attestation, keyId: proof.keyId, clientData, config: dependencies.appAttest, now: new Date(now()) })
    }
    if (!dependencies.decodePlayIntegrity) return { ok: false, reason: 'play_not_configured' }
    let payload: PlayIntegrityPayload
    try {
      payload = await dependencies.decodePlayIntegrity(proof.token)
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message.slice(0, 60) : 'play_decode_failed' }
    }
    return checkPlayIntegrityVerdict(payload, { requestHash: integrityRequestHash(clientData), config: dependencies.play, now: now() })
  }
}

export type VerifyAppIntegrity = ReturnType<typeof createAppIntegrityVerifier>
