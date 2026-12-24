import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 5 (search tabs and recent searches): the production wiring, through the real routes, for a member signed in
 * with a bearer token and no website cookie session. The cookie-bound reads the website's own search actions use
 * (features/search/search-actions.ts) throw here, as they would for an app request, so a route that touched one would
 * fail.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => noCookie()),
    verifyMobileRequest: vi.fn(),
    isRankingEnabled: vi.fn(async () => true),
    log: { recent: vi.fn(async () => ['tanker']), clear: vi.fn(async () => undefined), record: vi.fn(async () => undefined) },
    page: vi.fn(async () => ({ groups: { post: [], community: [] }, hasMore: false, partial: false })),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/ranking/switches', () => ({ isRankingEnabled: mocks.isRankingEnabled }))
vi.mock('@/features/search/search-log', () => ({ searchLog: mocks.log }))
vi.mock('@/features/search/search-service', () => ({ searchService: { page: mocks.page } }))
vi.mock('@/features/jobs/repository', () => ({ jobsRepository: {} }))
vi.mock('@/features/organizations/workspace-repository', () => ({ organizationWorkspaceRepository: {} }))
vi.mock('@/lib/images/media-image-src', () => ({ createMediaImageSrc: vi.fn(async (path: string) => `/m/${path}`) }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, context: unknown) => Promise<Response>
const request = (path: string, init: RequestInit = {}) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  ...init, headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
})

describe('production search tabs and recent searches (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('GET /search?type=posts and type=communities search as the member behind the bearer token', async () => {
    const { GET } = await import('@/app/api/mobile/v1/search/route') as unknown as { GET: Route }
    expect((await GET(request('search?q=ballast&type=posts'), undefined)).status).toBe(200)
    expect(mocks.page).toHaveBeenCalledWith(USER.id, 'ballast', 'posts', 1)
    expect((await GET(request('search?q=ballast&type=communities&page=2'), undefined)).status).toBe(200)
    expect(mocks.page).toHaveBeenLastCalledWith(USER.id, 'ballast', 'communities', 2)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET, POST and DELETE /search/recent read, record and clear for the member', async () => {
    const route = await import('@/app/api/mobile/v1/search/recent/route') as unknown as { GET: Route; POST: Route; DELETE: Route }
    expect(await (await route.GET(request('search/recent'), undefined)).json()).toEqual({ searches: ['tanker'] })
    expect(mocks.isRankingEnabled).toHaveBeenCalledWith('search', USER.id)
    expect(mocks.log.recent).toHaveBeenCalledWith(USER.id)
    const recorded = await route.POST(request('search/recent', { method: 'POST', body: JSON.stringify({ query: 'tanker', resultCount: 3, clickedKind: 'post' }) }), undefined)
    expect(await recorded.json()).toEqual({ recorded: true })
    expect(mocks.log.record).toHaveBeenCalledWith(USER.id, 'tanker', { resultCount: 3, clickedKind: 'post' })
    expect(await (await route.DELETE(request('search/recent', { method: 'DELETE' }), undefined)).json()).toEqual({ cleared: true })
    expect(mocks.log.clear).toHaveBeenCalledWith(USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
