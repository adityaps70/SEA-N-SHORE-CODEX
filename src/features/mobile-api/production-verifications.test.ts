import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Batch 7: Settings › Verifications works for the member behind the bearer token alone (every cookie read throws here). */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    verifyMobileRequest: vi.fn(),
    getState: vi.fn(async () => null),
    getMentorApplicationState: vi.fn(async () => ({ kind: 'none' })),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/verifications/repository', () => ({ creatorVerificationRepository: { getState: mocks.getState } }))
vi.mock('@/features/learning/repository', () => ({ learningRepository: { getMentorApplicationState: mocks.getMentorApplicationState } }))

const USER = { id: '00000000-0000-4000-8000-0000000000a1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Module = Record<string, (request: Request, params: unknown) => Promise<Response>>

describe('production Settings › Verifications (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('reads the member’s verifications behind the bearer token', async () => {
    const route = await import('@/app/api/mobile/v1/settings/verifications/route') as unknown as Module
    const response = await route.GET!(new Request('https://seanshore.example/api/mobile/v1/settings/verifications', { headers: { authorization: 'Bearer t' } }), undefined)
    expect(response.status).toBe(200)
    expect((await response.json()).verifications).toHaveLength(3)
    expect(mocks.getState).toHaveBeenCalledWith(USER.id, 'recruiter')
    expect(mocks.getState).toHaveBeenCalledWith(USER.id, 'event_host')
    expect(mocks.getMentorApplicationState).toHaveBeenCalledWith(USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
