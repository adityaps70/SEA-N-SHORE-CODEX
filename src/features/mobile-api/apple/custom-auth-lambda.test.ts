import { describe, expect, it, vi } from 'vitest'
import { APPLE_PROOF_TTL_MS, createAppleProof, verifyAppleProof } from './proof'

async function load() {
  return import('../../../../infra/aws/app/lambda/cognito-apple-custom-auth.mjs') as Promise<{
    APPLE_PROOF_TTL_MS: number
    verifyAppleProof: typeof verifyAppleProof
    createHandler: (input?: Record<string, unknown>) => (event: Record<string, unknown>) => Promise<Record<string, unknown> & { response: Record<string, unknown> }>
  }>
}

const KEY = 'k'.repeat(48)
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0)
const USERNAME = '11111111-1111-4111-8111-111111111111'

function handlerWith(overrides: Record<string, unknown> = {}) {
  return load().then(({ createHandler }) => createHandler({
    environment: { APPLE_PROOF_PARAMETER: '/sea-n-shore/apple-proof-key' },
    readParameter: vi.fn(async () => KEY),
    now: () => NOW,
    log: vi.fn(),
    ...overrides,
  }))
}

describe('Apple CUSTOM_AUTH proof: server and Lambda agree', () => {
  it('a proof the server makes passes the Lambda, for that user and challenge only', async () => {
    const lambda = await load()
    expect(lambda.APPLE_PROOF_TTL_MS).toBe(APPLE_PROOF_TTL_MS)
    const proof = createAppleProof(KEY, USERNAME, 'challenge-1', NOW)
    expect(lambda.verifyAppleProof(KEY, USERNAME, 'challenge-1', proof, NOW)).toBe(true)
    expect(verifyAppleProof(KEY, USERNAME, 'challenge-1', proof, NOW)).toBe(true)
    expect(lambda.verifyAppleProof(KEY, 'someone-else', 'challenge-1', proof, NOW)).toBe(false)
    expect(lambda.verifyAppleProof(KEY, USERNAME, 'challenge-2', proof, NOW)).toBe(false)
    expect(lambda.verifyAppleProof('x'.repeat(48), USERNAME, 'challenge-1', proof, NOW)).toBe(false)
    expect(lambda.verifyAppleProof(KEY, USERNAME, 'challenge-1', proof, NOW + APPLE_PROOF_TTL_MS)).toBe(false)
    expect(lambda.verifyAppleProof(KEY, USERNAME, 'challenge-1', proof.replace(/.$/, (c) => (c === '0' ? '1' : '0')), NOW)).toBe(false)
  })

  it('refuses a proof that claims to last longer than two minutes', async () => {
    const lambda = await load()
    const farFuture = createAppleProof(KEY, USERNAME, 'challenge-1', NOW + 60 * 60_000)
    expect(lambda.verifyAppleProof(KEY, USERNAME, 'challenge-1', farFuture, NOW)).toBe(false)
  })
})

describe('cognito-apple-custom-auth Lambda', () => {
  it('Define: one custom challenge first, tokens after exactly one passed answer, failure otherwise', async () => {
    const handler = await handlerWith()
    const define = (session: unknown[], extra: Record<string, unknown> = {}) => handler({
      triggerSource: 'DefineAuthChallenge_Authentication',
      userName: USERNAME,
      request: { session, ...extra },
      response: {},
    })

    expect((await define([])).response).toMatchObject({ challengeName: 'CUSTOM_CHALLENGE', issueTokens: false, failAuthentication: false })
    expect((await define([{ challengeName: 'CUSTOM_CHALLENGE', challengeResult: true }])).response)
      .toMatchObject({ issueTokens: true, failAuthentication: false })
    for (const session of [
      [{ challengeName: 'CUSTOM_CHALLENGE', challengeResult: false }],
      [{ challengeName: 'PASSWORD_VERIFIER', challengeResult: true }],
      [{ challengeName: 'CUSTOM_CHALLENGE', challengeResult: false }, { challengeName: 'CUSTOM_CHALLENGE', challengeResult: true }],
    ]) {
      expect((await define(session)).response).toMatchObject({ issueTokens: false, failAuthentication: true })
    }
    expect((await define([], { userNotFound: true })).response).toMatchObject({ issueTokens: false, failAuthentication: true })
  })

  it('Create: a fresh random challenge, public and private alike', async () => {
    const handler = await handlerWith({ randomBytes: (size: number) => Buffer.alloc(size, 7) })
    const event = await handler({ triggerSource: 'CreateAuthChallenge_Authentication', userName: USERNAME, request: {}, response: {} })
    const challenge = Buffer.alloc(32, 7).toString('base64url')
    expect(event.response).toMatchObject({
      publicChallengeParameters: { challenge },
      privateChallengeParameters: { challenge },
    })
  })

  it('Verify: passes only the server’s proof for this user and challenge, reading the key once', async () => {
    const readParameter = vi.fn(async () => KEY)
    const log = vi.fn()
    const handler = await handlerWith({ readParameter, log })
    const verify = (answer: string, userName = USERNAME) => handler({
      triggerSource: 'VerifyAuthChallengeResponse_Authentication',
      userName,
      request: { privateChallengeParameters: { challenge: 'challenge-1' }, challengeAnswer: answer },
      response: {},
    })

    expect((await verify(createAppleProof(KEY, USERNAME, 'challenge-1', NOW))).response.answerCorrect).toBe(true)
    expect((await verify(createAppleProof(KEY, USERNAME, 'challenge-2', NOW))).response.answerCorrect).toBe(false)
    expect((await verify(createAppleProof(KEY, USERNAME, 'challenge-1', NOW), 'someone-else')).response.answerCorrect).toBe(false)
    expect((await verify('a guess')).response.answerCorrect).toBe(false)
    expect(readParameter).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls)).not.toContain(KEY)
  })

  it('Verify: refuses everything while the key is missing or still the placeholder', async () => {
    for (const value of [undefined, 'set-in-aws-console', 'short']) {
      const handler = await handlerWith({ readParameter: vi.fn(async () => value) })
      const event = await handler({
        triggerSource: 'VerifyAuthChallengeResponse_Authentication',
        userName: USERNAME,
        request: { privateChallengeParameters: { challenge: 'challenge-1' }, challengeAnswer: createAppleProof(KEY, USERNAME, 'challenge-1', NOW) },
        response: {},
      })
      expect(event.response.answerCorrect).toBe(false)
    }
  })

  it('leaves every other trigger untouched', async () => {
    const handler = await handlerWith()
    const event = { triggerSource: 'PreSignUp_SignUp', response: {} }
    expect(await handler(event)).toBe(event)
  })
})
