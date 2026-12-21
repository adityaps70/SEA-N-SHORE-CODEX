import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { CognitoApiError } from '@/lib/auth/cognito-api'
import { AppleAccountConflict, type AppleAccounts } from './accounts'
import { AppleTokenError } from './apple-client'
import type { AppleSignInConfig } from './config'
import { APPLE_MESSAGES, createAppleSignIn, type AppleCognitoApi } from './flows'
import * as identityToken from './identity-token'
import { verifyAppleProof } from './proof'
import type { AppleSignInRepository } from './repository'
import { openAppleToken } from './token-vault'

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0)
const SUBJECT = '001234.abcdef0123456789.1234'
const ACCESS = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJwbGFjZWhvbGRlciJ9.c2lnbmF0dXJl'
const REFRESH = 'eyJjdHkiOiJKV1QifQ.cGxhY2Vob2xkZXI.aXY.Y2lwaGVy.dGFn'
const config: AppleSignInConfig = {
  clientId: 'net.seanshore.app',
  teamId: 'ABCDE12345',
  keyId: 'KEY1234567',
  privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey,
  proofKey: 'p'.repeat(40),
}

function appleIdToken(sub: string) {
  return `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.c2ln`
}

type Identity = Awaited<ReturnType<typeof identityToken.verifyAppleIdentityToken>>

function setup(options: {
  identity?: Identity
  known?: string | null
  active?: boolean
  match?: Awaited<ReturnType<AppleAccounts['findByEmail']>>
  exchange?: () => Promise<{ refreshToken: string; idToken: string | null }>
  respond?: AppleCognitoApi['respondToCustomChallenge']
  ready?: boolean
  configured?: boolean
} = {}) {
  vi.spyOn(identityToken, 'verifyAppleIdentityToken').mockResolvedValue(options.identity === undefined
    ? { subject: SUBJECT, audience: 'net.seanshore.app', email: 'member@privaterelay.appleid.com', emailVerified: true, isPrivateEmail: true }
    : options.identity)
  const vaultKey = randomBytes(32)
  const saved: Array<{ subject: string; username: string; clientId: string; refreshTokenCiphertext: string }> = []
  const repository: AppleSignInRepository = {
    ready: vi.fn(async () => options.ready ?? true),
    findUsername: vi.fn(async () => options.known ?? null),
    save: vi.fn(async (row) => { saved.push(row) }),
  }
  const accounts = {
    isActive: vi.fn(async () => options.active ?? true),
    findByEmail: vi.fn(async () => options.match ?? { kind: 'none' as const }),
    create: vi.fn(async () => 'new-user-uuid'),
  }
  const proofs: string[] = []
  const cognito: AppleCognitoApi = {
    startCustomAuth: vi.fn(async (username: string) => ({ session: 'session', username, challenge: 'challenge-1' })),
    respondToCustomChallenge: options.respond ?? vi.fn(async (input) => {
      proofs.push(input.answer)
      return { kind: 'authenticated' as const, authentication: { accessToken: ACCESS, idToken: 'id', refreshToken: REFRESH, expiresIn: 3600 } }
    }),
  }
  const exchangeCode = vi.fn(options.exchange ?? (async () => ({ refreshToken: 'apple-refresh', idToken: appleIdToken(SUBJECT) })))
  const appleClient = vi.fn<(config: AppleSignInConfig) => { exchangeCode: typeof exchangeCode }>(() => ({ exchangeCode }))
  const log = vi.fn()
  const signIn = createAppleSignIn({
    config: () => (options.configured === false ? null : config),
    cognito: () => cognito,
    keys: vi.fn(async () => []),
    appleClient,
    accounts: () => accounts as unknown as AppleAccounts,
    repository,
    vaultKey: () => vaultKey,
    challengeKey: () => randomBytes(32),
    now: () => NOW,
    log,
  })
  return { signIn, repository, accounts, cognito, appleClient, exchangeCode, saved, vaultKey, proofs, log }
}

function post(body: unknown) {
  return new Request('https://example.org/api/mobile/v1/auth/apple', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const body = {
  identityToken: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl',
  authorizationCode: 'c0de.apple-authorization-code',
  nonce: 'n'.repeat(43),
  fullName: { givenName: ' Asha ', familyName: 'Rao' },
}

async function json(response: Response) {
  return response.json() as Promise<{ tokens?: Record<string, unknown>; error?: { code: string; message: string }; next?: string }>
}

describe('POST /api/mobile/v1/auth/apple', () => {
  it('creates an account for a new Apple user, keeps Apple’s refresh token encrypted, and signs in', async () => {
    const { signIn, accounts, saved, vaultKey, proofs } = setup()
    const response = await signIn(post(body))
    expect(response.status).toBe(200)
    expect((await json(response)).tokens).toEqual({ tokenType: 'Bearer', accessToken: ACCESS, refreshToken: REFRESH, expiresIn: 3600 })
    expect(accounts.create).toHaveBeenCalledWith({ email: 'member@privaterelay.appleid.com', name: 'Asha Rao' })
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ subject: SUBJECT, username: 'new-user-uuid', clientId: 'net.seanshore.app' })
    expect(saved[0]?.refreshTokenCiphertext).not.toContain('apple-refresh')
    expect(openAppleToken(vaultKey, saved[0]?.refreshTokenCiphertext ?? '')).toBe('apple-refresh')
    expect(verifyAppleProof(config.proofKey, 'new-user-uuid', 'challenge-1', proofs[0] ?? '', NOW)).toBe(true)
  })

  it('accepts either bundle id, exchanges the code for the app the token came from, and records that app', async () => {
    const store = setup()
    expect((await store.signIn(post(body))).status).toBe(200)
    expect(vi.mocked(identityToken.verifyAppleIdentityToken).mock.lastCall?.[1].audiences).toEqual(['net.seanshore.app', 'net.seanshore.app.preview'])
    expect(store.appleClient.mock.calls[0]?.[0].clientId).toBe('net.seanshore.app')

    const preview = setup({ identity: { subject: SUBJECT, audience: 'net.seanshore.app.preview', email: 'member@privaterelay.appleid.com', emailVerified: true, isPrivateEmail: true } })
    expect((await preview.signIn(post(body))).status).toBe(200)
    // Same key, team and proof; only the client id (and so the client secret's subject) changes.
    expect(preview.appleClient).toHaveBeenCalledWith({ ...config, clientId: 'net.seanshore.app.preview' })
    expect(preview.saved[0]).toMatchObject({ subject: SUBJECT, clientId: 'net.seanshore.app.preview' })
  })

  it('signs a returning Apple user in to the account recorded before, even after an email change', async () => {
    const { signIn, accounts, cognito } = setup({ known: 'known-user' })
    expect((await signIn(post(body))).status).toBe(200)
    expect(accounts.findByEmail).not.toHaveBeenCalled()
    expect(cognito.startCustomAuth).toHaveBeenCalledWith('known-user')
  })

  it('links to the one existing account with that verified email (the Google rule)', async () => {
    const { signIn, accounts, cognito } = setup({ match: { kind: 'existing', username: 'existing-user' } })
    expect((await signIn(post(body))).status).toBe(200)
    expect(accounts.create).not.toHaveBeenCalled()
    expect(cognito.startCustomAuth).toHaveBeenCalledWith('existing-user')
  })

  it('looks again by email when the recorded account is gone', async () => {
    const { signIn, accounts } = setup({ known: 'deleted-user', active: false })
    expect((await signIn(post(body))).status).toBe(200)
    expect(accounts.findByEmail).toHaveBeenCalled()
  })

  it('sends a member whose email matches an account it cannot link to their email and password', async () => {
    const conflict = setup({ match: { kind: 'conflict' } })
    const response = await conflict.signIn(post(body))
    expect(response.status).toBe(409)
    expect((await json(response)).error).toEqual({ code: 'account_exists', message: APPLE_MESSAGES.accountExists })
    expect(conflict.cognito.startCustomAuth).not.toHaveBeenCalled()

    const taken = setup()
    taken.accounts.create.mockRejectedValueOnce(new AppleAccountConflict())
    expect((await taken.signIn(post(body))).status).toBe(409)
  })

  it('refuses a token Apple did not issue for us, or a code for another Apple user', async () => {
    const forged = setup({ identity: null })
    const response = await forged.signIn(post(body))
    expect(response.status).toBe(401)
    expect((await json(response)).error?.code).toBe('sign_in_failed')
    expect(forged.exchangeCode).not.toHaveBeenCalled()

    const swapped = setup({ exchange: async () => ({ refreshToken: 'r', idToken: appleIdToken('someone-else') }) })
    expect((await swapped.signIn(post(body))).status).toBe(401)
    expect(swapped.saved).toHaveLength(0)

    const used = setup({ exchange: async () => { throw new AppleTokenError(true) } })
    expect((await used.signIn(post(body))).status).toBe(401)
  })

  it('asks for the email when Apple sent none', async () => {
    const { signIn } = setup({ identity: { subject: SUBJECT, audience: 'net.seanshore.app', email: null, emailVerified: false, isPrivateEmail: false } })
    const response = await signIn(post(body))
    expect(response.status).toBe(403)
    expect((await json(response)).error?.message).toBe(APPLE_MESSAGES.emailMissing)
  })

  it('continues with the authenticator-code step when Cognito asks for it', async () => {
    const { signIn } = setup({ respond: vi.fn(async () => ({ kind: 'software-token-mfa' as const, session: 's', username: 'u' })) })
    const result = await json(await signIn(post(body)))
    expect(result.next).toBe('mfa')
  })

  it('answers sign_in_failed for a disabled account, and retry for anything Cognito or Apple could not do', async () => {
    const disabled = setup({ respond: vi.fn(async () => { throw new CognitoApiError('NotAuthorizedException') }) })
    expect((await disabled.signIn(post(body))).status).toBe(401)

    const appleDown = setup({ exchange: async () => { throw new AppleTokenError(false) } })
    const response = await appleDown.signIn(post(body))
    expect(response.status).toBe(503)
    expect((await json(response)).error?.code).toBe('temporarily_unavailable')
    expect(JSON.stringify(appleDown.log.mock.calls)).not.toMatch(/apple-authorization-code|privaterelay/)
  })

  it('is not available before the Apple settings or migration 0123', async () => {
    for (const options of [{ configured: false }, { ready: false }]) {
      const { signIn, exchangeCode } = setup(options)
      const response = await signIn(post(body))
      expect(response.status).toBe(503)
      expect((await json(response)).error?.code).toBe('not_available')
      expect(exchangeCode).not.toHaveBeenCalled()
    }
  })

  it('refuses a malformed body without calling Apple', async () => {
    const { signIn, exchangeCode } = setup()
    for (const bad of [{}, { ...body, nonce: 'short' }, { ...body, identityToken: 'x' }, { ...body, authorizationCode: 'has spaces in it' }]) {
      expect((await signIn(post(bad))).status).toBe(400)
    }
    expect(exchangeCode).not.toHaveBeenCalled()
  })
})
