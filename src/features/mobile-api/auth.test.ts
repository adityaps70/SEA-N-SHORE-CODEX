import { describe, expect, it, vi } from 'vitest'
import { BEARER_TOKEN_MAX_LENGTH, createMobileAuth, readBearerToken, type MobileAuthDependencies } from './auth'

const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzdWItMSJ9.c2lnbmF0dXJl'

function headersWith(authorization?: string) {
  const headers = new Headers()
  if (authorization !== undefined) headers.set('authorization', authorization)
  return headers
}

function request(authorization?: string, extra: Record<string, string> = {}) {
  const headers = headersWith(authorization)
  for (const [key, value] of Object.entries(extra)) headers.set(key, value)
  return new Request('https://seanshore.net/api/mobile/v1/me', { headers })
}

function dependencies(overrides: Partial<MobileAuthDependencies> = {}): MobileAuthDependencies {
  return {
    resolvePrincipal: vi.fn(async () => ({ sub: 'sub-1', email: 'member@example.com' }) as never),
    resolveProfileId: vi.fn(async () => 'profile-1'),
    provisionProfileId: vi.fn(async () => 'profile-new'),
    getProfileAccountStatus: vi.fn(async () => 'active' as const),
    resolveProfileWithStatus: vi.fn(async () => ({ profileId: 'profile-1', accountStatus: 'active' as const })),
    checkSession: vi.fn(async () => ({ status: 'active' as const })),
    ...overrides,
  }
}

describe('readBearerToken', () => {
  it('reads a JWT-shaped bearer token, case-insensitive scheme', () => {
    expect(readBearerToken(headersWith(`Bearer ${TOKEN}`))).toBe(TOKEN)
    expect(readBearerToken(headersWith(`bearer ${TOKEN}`))).toBe(TOKEN)
    expect(readBearerToken(headersWith(`  Bearer   ${TOKEN}  `))).toBe(TOKEN)
  })

  it('refuses missing, other-scheme, malformed and oversized values', () => {
    expect(readBearerToken(headersWith())).toBeNull()
    expect(readBearerToken(headersWith(''))).toBeNull()
    expect(readBearerToken(headersWith(`Basic ${TOKEN}`))).toBeNull()
    expect(readBearerToken(headersWith('Bearer not-a-jwt'))).toBeNull()
    expect(readBearerToken(headersWith(`Bearer ${TOKEN} extra`))).toBeNull()
    expect(readBearerToken(headersWith('Bearer a.b.c<script>'))).toBeNull()
    expect(readBearerToken(headersWith(`Bearer a.${'b'.repeat(BEARER_TOKEN_MAX_LENGTH)}.c`))).toBeNull()
  })
})

describe('createMobileAuth', () => {
  it('signs nobody in without a bearer token, and never asks Cognito', async () => {
    const deps = dependencies()
    const verify = createMobileAuth(deps)

    await expect(verify(request())).resolves.toEqual({ user: null, sessionRevoked: false, tokenPresent: false })
    expect(deps.resolvePrincipal).not.toHaveBeenCalled()
  })

  it('ignores the web session cookie entirely', async () => {
    const deps = dependencies()
    const verify = createMobileAuth(deps)

    const result = await verify(request(undefined, { cookie: `sns_cognito_access=${TOKEN}` }))
    expect(result.user).toBeNull()
    expect(deps.resolvePrincipal).not.toHaveBeenCalled()
  })

  it('resolves an active member from a token Cognito accepts, checking this device’s session with that token', async () => {
    const deps = dependencies()
    const verify = createMobileAuth(deps)
    const incoming = request(`Bearer ${TOKEN}`)

    await expect(verify(incoming)).resolves.toEqual({
      user: { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' },
      sessionRevoked: false,
      tokenPresent: true,
    })
    expect(deps.resolvePrincipal).toHaveBeenCalledWith(TOKEN)
    expect(deps.checkSession).toHaveBeenCalledWith(TOKEN, 'profile-1', incoming.headers)
  })

  it('refuses a token Cognito refuses', async () => {
    const verify = createMobileAuth(dependencies({ resolvePrincipal: vi.fn(async () => null) }))

    await expect(verify(request(`Bearer ${TOKEN}`))).resolves.toEqual({ user: null, sessionRevoked: false, tokenPresent: true })
  })

  it.each(['suspended', 'deletion_requested'] as const)('refuses a %s account like the web does', async (accountStatus) => {
    const verify = createMobileAuth(dependencies({
      resolveProfileWithStatus: vi.fn(async () => ({ profileId: 'profile-1', accountStatus })),
    }))

    const result = await verify(request(`Bearer ${TOKEN}`))
    expect(result.user).toBeNull()
    expect(result.sessionRevoked).toBe(false)
  })

  it('refuses a device that was signed out, with the reason', async () => {
    const verify = createMobileAuth(dependencies({
      checkSession: vi.fn(async () => ({ status: 'revoked' as const, reason: 'idle' as const })),
    }))

    await expect(verify(request(`Bearer ${TOKEN}`))).resolves.toEqual({
      user: null,
      sessionRevoked: true,
      sessionEndReason: 'idle',
      tokenPresent: true,
    })
  })

  it('creates the profile on a first sign-in, passing the request headers for the sign-up country', async () => {
    const deps = dependencies({ resolveProfileWithStatus: vi.fn(async () => null) })
    const verify = createMobileAuth(deps)
    const incoming = request(`Bearer ${TOKEN}`, { 'cloudfront-viewer-country': 'IN' })

    const result = await verify(incoming)
    expect(result.user?.id).toBe('profile-new')
    expect(deps.provisionProfileId).toHaveBeenCalledWith({ sub: 'sub-1', email: 'member@example.com' }, incoming.headers)
  })
})
