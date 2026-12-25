import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ verifyMobileRequest: vi.fn(), download: vi.fn(async () => new Response('{}')) }))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-data-export', () => ({ mobileDataExport: { download: mocks.download } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Module = Record<string, ((request: Request, params: unknown) => Promise<Response>) | undefined>
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const recent = `${part({ alg: 'RS256' })}.${part({ username: 'u', auth_time: Math.floor(Date.now() / 1000) - 60 })}.signature`
const request = (accessToken = recent) => new Request('https://seanshore.example/api/mobile/v1/account/export', { headers: { authorization: `Bearer ${accessToken}` } })

describe('mobile Download my data route', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers GET only', async () => {
    const route = await import('./route') as unknown as Module
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['GET'])
  })

  it('refuses a request without a signed-in member (401) before anything runs', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const route = await import('./route') as unknown as Module
    expect((await route.GET!(request(), undefined)).status).toBe(401)
    expect(mocks.download).not.toHaveBeenCalled()
  })

  it('passes the member and the request on after a recent sign-in', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const route = await import('./route') as unknown as Module
    const get = request()
    await route.GET!(get, undefined)
    expect(mocks.download).toHaveBeenCalledWith(USER, get)
  })
})
