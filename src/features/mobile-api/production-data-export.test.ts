import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Batch 7: Download my data works for the member behind the bearer token alone (every cookie-bound read throws here). */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return { AwsAuthenticationRequiredError, noCookie, verifyMobileRequest: vi.fn(), exportAccountData: vi.fn(async () => ({ posts: [] })) }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/account-export/repository', () => ({ accountExportRepository: { exportAccountData: mocks.exportAccountData } }))

const USER = { id: '00000000-0000-4000-8000-0000000000a1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Module = Record<string, (request: Request, params: unknown) => Promise<Response>>

function token(authTimeMsAgo: number) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'RS256' })}.${part({ username: 'cognito-user', auth_time: Math.floor((Date.now() - authTimeMsAgo) / 1000) })}.signature`
}
const request = (accessToken: string) => new Request('https://seanshore.example/api/mobile/v1/account/export?format=json', { headers: { authorization: `Bearer ${accessToken}` } })

describe('production Download my data (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('exports for the member behind a recent bearer sign-in', async () => {
    const route = await import('@/app/api/mobile/v1/account/export/route') as unknown as Module
    const response = await route.GET!(request(token(60_000)), undefined)
    expect(response.status).toBe(200)
    expect((await response.json()).account).toEqual({ profileId: USER.id, email: USER.email })
    expect(mocks.exportAccountData).toHaveBeenCalledWith(USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('asks for a fresh sign-in when the app’s sign-in is old, and exports nothing', async () => {
    const route = await import('@/app/api/mobile/v1/account/export/route') as unknown as Module
    const response = await route.GET!(request(token(60 * 60_000)), undefined)
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe('recent_sign_in_required')
    expect(mocks.exportAccountData).not.toHaveBeenCalled()
  })
})
