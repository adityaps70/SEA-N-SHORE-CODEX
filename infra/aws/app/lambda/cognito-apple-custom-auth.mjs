import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// Sign in with Apple for the mobile app (Dec 2026): Cognito's three CUSTOM_AUTH triggers in one function
// (DefineAuthChallenge, CreateAuthChallenge, VerifyAuthChallengeResponse). The web app verifies the member through
// Apple first (src/features/mobile-api/apple), then starts CUSTOM_AUTH on the "mobile" client (the only client with
// ALLOW_CUSTOM_AUTH) and answers the challenge with a one-time proof: an HMAC of the username, this attempt's random
// challenge and a 2-minute expiry under the key in the SSM parameter named by APPLE_PROOF_PARAMETER (the web task
// reads the same value as APPLE_SIGN_IN_PROOF_KEY). Same format and HMAC string as
// src/features/mobile-api/apple/proof.ts (a contract test pins them equal). One challenge, one answer: anything
// else fails the sign-in. Nothing is logged but the outcome.
export const APPLE_PROOF_TTL_MS = 2 * 60_000
const SSM_PLACEHOLDER = 'set-in-aws-console'
const KEY_READ_TIMEOUT_MS = 2_000
const SSM_MODULE = '@aws-sdk/client-ssm'

function signatureOf(key, username, challenge, expiresAt) {
  return createHmac('sha256', key).update(`sns-apple-proof|v1|${username}|${challenge}|${expiresAt}`).digest('hex')
}

export function verifyAppleProof(key, username, challenge, proof, now) {
  if (typeof proof !== 'string' || typeof username !== 'string' || typeof challenge !== 'string' || !challenge) return false
  const match = /^v1\.(\d{13})\.([0-9a-f]{64})$/.exec(proof)
  if (!match) return false
  const expiresAt = Number(match[1])
  if (!(expiresAt > now) || expiresAt - now > APPLE_PROOF_TTL_MS) return false
  const wanted = Buffer.from(signatureOf(key, username, challenge, expiresAt), 'hex')
  const actual = Buffer.from(match[2], 'hex')
  return wanted.length === actual.length && timingSafeEqual(wanted, actual)
}

/** A usable key (not empty, not the placeholder, at least 32 characters), else null. */
function configuredKey(value) {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed && trimmed !== SSM_PLACEHOLDER && trimmed.length >= 32 ? trimmed : null
}

async function defaultReadParameter(name) {
  const { GetParameterCommand, SSMClient } = await import(SSM_MODULE)
  const response = await new SSMClient({}).send(new GetParameterCommand({ Name: name, WithDecryption: true }))
  return response?.Parameter?.Value
}

export function createHandler(input = {}) {
  const environment = input.environment ?? process.env
  const readParameter = input.readParameter ?? defaultReadParameter
  const now = input.now ?? Date.now
  const random = input.randomBytes ?? randomBytes
  const log = input.log ?? ((line) => console.log(line))
  let proofKey = null

  // Read once per container; a failed or placeholder read is retried on the next sign-in.
  async function loadKey() {
    if (proofKey) return proofKey
    const name = typeof environment.APPLE_PROOF_PARAMETER === 'string' ? environment.APPLE_PROOF_PARAMETER.trim() : ''
    if (!name) return null
    let timer
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), KEY_READ_TIMEOUT_MS) })
      proofKey = configuredKey(await Promise.race([readParameter(name), timeout]))
    } catch {
      proofKey = null
    } finally {
      clearTimeout(timer)
    }
    return proofKey
  }

  function define(event) {
    const session = Array.isArray(event.request?.session) ? event.request.session : []
    event.response = event.response ?? {}
    if (event.request?.userNotFound) {
      event.response.issueTokens = false
      event.response.failAuthentication = true
    } else if (session.length === 0) {
      event.response.challengeName = 'CUSTOM_CHALLENGE'
      event.response.issueTokens = false
      event.response.failAuthentication = false
    } else if (session.length === 1 && session[0]?.challengeName === 'CUSTOM_CHALLENGE' && session[0]?.challengeResult === true) {
      event.response.issueTokens = true
      event.response.failAuthentication = false
    } else {
      event.response.issueTokens = false
      event.response.failAuthentication = true
    }
    return event
  }

  function create(event) {
    const challenge = random(32).toString('base64url')
    event.response = {
      ...(event.response ?? {}),
      publicChallengeParameters: { challenge },
      privateChallengeParameters: { challenge },
      challengeMetadata: 'SNS_APPLE_V1',
    }
    return event
  }

  async function verifyAnswer(event) {
    const key = await loadKey()
    const correct = Boolean(key) && verifyAppleProof(
      key,
      event.userName,
      event.request?.privateChallengeParameters?.challenge,
      event.request?.challengeAnswer,
      now(),
    )
    log(`apple_custom_auth result=${correct ? 'pass' : key ? 'refused' : 'key_unavailable'}`)
    event.response = { ...(event.response ?? {}), answerCorrect: correct }
    return event
  }

  return async function handler(event) {
    switch (event?.triggerSource) {
      case 'DefineAuthChallenge_Authentication':
        return define(event)
      case 'CreateAuthChallenge_Authentication':
        return create(event)
      case 'VerifyAuthChallengeResponse_Authentication':
        return verifyAnswer(event)
      default:
        return event
    }
  }
}

export const handler = createHandler()
