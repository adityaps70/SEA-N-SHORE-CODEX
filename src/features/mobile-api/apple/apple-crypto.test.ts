import { generateKeyPairSync, randomBytes, sign, verify, type JsonWebKey } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { AppleTokenError, APPLE_REVOKE_URL, APPLE_TOKEN_URL, appleClientSecret, createAppleClient } from './apple-client'
import type { AppleSignInConfig } from './config'
import { appleNonceHash, createAppleKeySource, verifyAppleIdentityToken } from './identity-token'
import { openAppleToken, sealAppleToken } from './token-vault'

// Throwaway keys made for these tests only: an "Apple" RSA signing key and a "Sign in with Apple" P-256 key.
const apple = generateKeyPairSync('rsa', { modulusLength: 2048 })
const appleJwk = { ...apple.publicKey.export({ format: 'jwk' }), kid: 'apple-key-1', alg: 'RS256', use: 'sig' } as JsonWebKey
const NOW = Date.UTC(2026, 11, 14, 12, 0, 0)
const NONCE = 'n'.repeat(43)

function part(value: Record<string, unknown>) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

function appleToken(claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}, key = apple.privateKey) {
  const unsigned = `${part({ alg: 'RS256', kid: 'apple-key-1', ...header })}.${part({
    iss: 'https://appleid.apple.com',
    aud: 'net.seanshore.app',
    exp: NOW / 1000 + 600,
    iat: NOW / 1000,
    sub: '001234.abcdef0123456789.1234',
    nonce: appleNonceHash(NONCE),
    email: 'Member@privaterelay.appleid.com',
    email_verified: 'true',
    is_private_email: 'true',
    ...claims,
  })}`
  return `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`
}

const keys = vi.fn(async () => [appleJwk])
const check = (token: string, nonce = NONCE) => verifyAppleIdentityToken(token, { audience: 'net.seanshore.app', nonce, now: NOW, keys })

describe('verifyAppleIdentityToken', () => {
  it('accepts Apple’s token for our app and this nonce', async () => {
    await expect(check(appleToken())).resolves.toEqual({
      subject: '001234.abcdef0123456789.1234',
      email: 'member@privaterelay.appleid.com',
      emailVerified: true,
      isPrivateEmail: true,
    })
  })

  it('refuses another app’s token, another issuer, an expired token or another nonce', async () => {
    await expect(check(appleToken({ aud: 'com.example.other' }))).resolves.toBeNull()
    await expect(check(appleToken({ iss: 'https://example.org' }))).resolves.toBeNull()
    await expect(check(appleToken({ exp: NOW / 1000 - 120 }))).resolves.toBeNull()
    await expect(check(appleToken({ iat: NOW / 1000 + 600 }))).resolves.toBeNull()
    await expect(check(appleToken(), 'm'.repeat(43))).resolves.toBeNull()
    await expect(check(appleToken({ nonce: undefined }))).resolves.toBeNull()
  })

  it('refuses a token signed by any other key, or with another algorithm', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
    await expect(check(appleToken({}, {}, other))).resolves.toBeNull()
    await expect(check(appleToken({}, { alg: 'none' }))).resolves.toBeNull()
    await expect(check(appleToken({ sub: 'someone-else' }).replace(/\.[^.]+$/, `.${appleToken().split('.')[2]}`))).resolves.toBeNull()
    await expect(check('not.a.token')).resolves.toBeNull()
  })

  it('looks up an unknown key id once more, fresh (Apple rotates keys)', async () => {
    const rotating = vi.fn(async (options?: { refresh?: boolean }) => (options?.refresh ? [appleJwk] : []))
    await expect(verifyAppleIdentityToken(appleToken(), { audience: 'net.seanshore.app', nonce: NONCE, now: NOW, keys: rotating })).resolves.not.toBeNull()
    expect(rotating).toHaveBeenCalledWith({ refresh: true })
  })
})

describe('createAppleKeySource', () => {
  it('keeps Apple’s keys for an hour and refetches at most once a minute when asked', async () => {
    let clock = NOW
    const transport = vi.fn(async () => new Response(JSON.stringify({ keys: [appleJwk] }), { status: 200 }))
    const source = createAppleKeySource(transport, () => clock)
    await source()
    await source({ refresh: true })
    expect(transport).toHaveBeenCalledTimes(1)
    clock += 61_000
    await source({ refresh: true })
    expect(transport).toHaveBeenCalledTimes(2)
    clock += 60 * 60_000
    await source()
    expect(transport).toHaveBeenCalledTimes(3)
  })

  it('fails (temporarily) when Apple cannot be reached', async () => {
    const source = createAppleKeySource(vi.fn(async () => new Response('busy', { status: 503 })), () => NOW)
    await expect(source()).rejects.toThrow('apple_keys_unavailable')
  })
})

describe('Apple client', () => {
  const p256 = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const config: AppleSignInConfig = { clientId: 'net.seanshore.app', teamId: 'ABCDE12345', keyId: 'KEY1234567', privateKey: p256.privateKey, proofKey: 'p'.repeat(40) }

  it('signs a 5-minute ES256 client secret for our team, key and app', () => {
    const secret = appleClientSecret(config, NOW)
    const [header, payload, signature] = secret.split('.') as [string, string, string]
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'KEY1234567' })
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toEqual({
      iss: 'ABCDE12345', iat: NOW / 1000, exp: NOW / 1000 + 300, aud: 'https://appleid.apple.com', sub: 'net.seanshore.app',
    })
    expect(verify('sha256', Buffer.from(`${header}.${payload}`), { key: p256.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true)
  })

  it('exchanges the code for Apple’s refresh token, and revokes it', async () => {
    const transport = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body))
      expect(body.get('client_id')).toBe('net.seanshore.app')
      expect(body.get('client_secret')?.split('.')).toHaveLength(3)
      if (String(url) === APPLE_TOKEN_URL) {
        expect(body.get('grant_type')).toBe('authorization_code')
        expect(body.get('code')).toBe('apple-code')
        return new Response(JSON.stringify({ refresh_token: 'apple-refresh', id_token: 'h.p.s' }), { status: 200 })
      }
      expect(String(url)).toBe(APPLE_REVOKE_URL)
      expect(body.get('token')).toBe('apple-refresh')
      expect(body.get('token_type_hint')).toBe('refresh_token')
      return new Response('', { status: 200 })
    })
    const client = createAppleClient(config, { transport, now: () => NOW })
    await expect(client.exchangeCode('apple-code')).resolves.toEqual({ refreshToken: 'apple-refresh', idToken: 'h.p.s' })
    await expect(client.revokeRefreshToken('apple-refresh')).resolves.toBeUndefined()
  })

  it('says whether Apple refused the code or could not be reached', async () => {
    const refused = createAppleClient(config, { transport: vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })) })
    await expect(refused.exchangeCode('used')).rejects.toMatchObject({ refused: true })
    const down = createAppleClient(config, { transport: vi.fn(async () => { throw new TypeError('fetch failed') }) })
    const error = await down.exchangeCode('code').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AppleTokenError)
    expect((error as AppleTokenError).refused).toBe(false)
  })
})

describe('Apple token vault', () => {
  it('opens only with the same key, and never stores the token in clear', () => {
    const key = randomBytes(32)
    const sealed = sealAppleToken(key, 'apple-refresh-token-value')
    expect(sealed).not.toContain('apple-refresh-token-value')
    expect(openAppleToken(key, sealed)).toBe('apple-refresh-token-value')
    expect(openAppleToken(randomBytes(32), sealed)).toBeNull()
    expect(openAppleToken(key, sealed.replace(/^v1\./, 'v2.'))).toBeNull()
    expect(sealAppleToken(key, 'same')).not.toBe(sealAppleToken(key, 'same'))
  })
})
