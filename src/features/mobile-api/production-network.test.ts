import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * H1 (grouped Discover, connections sort): the production wiring, through the real route, for a member signed in with
 * a bearer token and no website cookie session. The cookie-bound reads the website's /network page uses
 * (getNetworkHub, getPeopleSuggestions, isPeopleRankingEnabled, the production profile queries) throw here.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => noCookie()),
    verifyMobileRequest: vi.fn(),
    isRankingEnabled: vi.fn(async () => true),
    list: vi.fn(),
    getAwsProfileCards: vi.fn(),
    profileQueriesFor: vi.fn(),
    loadViewerGraph: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/ranking/switches', () => ({ isRankingEnabled: mocks.isRankingEnabled }))
vi.mock('@/features/ranking/people-suggestions', () => ({ peopleSuggestions: { list: mocks.list } }))
vi.mock('@/features/ranking/people-candidates', () => ({ peopleCandidateRepository: {} }))
vi.mock('@/features/signals/repository', () => ({ incrementRankingMetric: vi.fn(async () => undefined) }))
vi.mock('@/features/network/member-actions', () => ({ networkMemberActions: {} }))
vi.mock('@/features/network/repository', () => ({ networkRepository: { loadViewerGraph: mocks.loadViewerGraph } }))
vi.mock('@/features/profiles/aws-queries', () => ({
  profileQueriesFor: mocks.profileQueriesFor,
  getAwsProfileCards: mocks.noCookie,
  getAwsPublicProfilesByIds: mocks.noCookie,
}))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, context: unknown) => Promise<Response>
const request = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })
const card = (id: string) => ({ id, slug: id, fullName: `Member ${id}`, headline: null, rank: null, location: null, avatarUrl: null })

describe('production network grouped Discover (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.loadViewerGraph.mockResolvedValue({ followedIds: new Set(), connections: [] })
    // Precomputed suggestions per section; the live card read leaves out blocked, hidden and suspended members.
    mocks.list.mockImplementation(async (_viewerId: string, options: { section?: string | null }) => {
      const ids = options.section === 'mutual' ? ['visible-1', 'blocked-1'] : options.section === 'shipmate' ? ['hidden-1', 'visible-2'] : options.section ? [] : ['visible-1', 'visible-3', 'suspended-1']
      return ids.map((candidateId) => ({ candidateId, reason: null, source: 'precomputed' }))
    })
    mocks.getAwsProfileCards.mockImplementation(async (ids: string[]) => ids.filter((id) => id.startsWith('visible')).map(card))
    mocks.profileQueriesFor.mockReturnValue({ getAwsProfileCards: mocks.getAwsProfileCards })
  })

  it('GET /network?tab=discover groups suggestions for the member behind the bearer token, without hidden members', async () => {
    const { GET } = await import('@/app/api/mobile/v1/network/route') as unknown as { GET: Route }
    const response = await GET(request('network?tab=discover'), undefined)
    expect(response.status).toBe(200)
    const body = await response.json() as { people: Array<{ id: string }>; sections: Array<{ key: string; people: Array<{ id: string }> }>; more: Array<{ id: string }> }
    expect(body.people.map((entry) => entry.id)).toEqual(['visible-1', 'visible-3'])
    expect(body.sections.map((entry) => [entry.key, entry.people.map((p) => p.id)])).toEqual([['mutual', ['visible-1']], ['shipmate', ['visible-2']]])
    expect(body.more.map((entry) => entry.id)).toEqual(['visible-3'])
    expect(mocks.isRankingEnabled).toHaveBeenCalledWith('people', USER.id)
    expect(mocks.list).toHaveBeenCalledWith(USER.id, { limit: 12, section: 'mutual' })
    expect(mocks.profileQueriesFor).toHaveBeenCalledWith(USER)
    expect(JSON.stringify(body)).not.toMatch(/blocked-1|hidden-1|suspended-1/)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /network?tab=discover&section=shipmate lists that section (40) for the member', async () => {
    const { GET } = await import('@/app/api/mobile/v1/network/route') as unknown as { GET: Route }
    const body = await (await GET(request('network?tab=discover&section=shipmate'), undefined)).json()
    expect(body).toMatchObject({ section: 'shipmate', sectionLabel: 'Shipmates', people: [{ id: 'visible-2' }] })
    expect(mocks.list).toHaveBeenCalledWith(USER.id, { limit: 40, section: 'shipmate' })
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
