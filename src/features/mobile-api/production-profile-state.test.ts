import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 3 (profile connection state and counts): GET /api/mobile/v1/profiles/:slug through the real route, the
 * production wiring (production-profiles.ts mobileProfiles) and the website's real relationship and count code
 * (features/network/queries.ts getRelationshipStateFor, features/profiles/profile-network-stats.ts), for a member
 * signed in with a bearer token and no website cookie session. Only storage reads are replaced; every cookie-bound
 * read throws, as it would for an app request.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') }),
    verifyMobileRequest: vi.fn(),
    query: vi.fn(),
    loadViewerGraphWith: vi.fn(),
    getAwsPublicProfileBySlug: vi.fn(),
    profileQueriesFor: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/profiles/aws-queries', () => ({
  profileQueriesFor: mocks.profileQueriesFor,
  getAwsProfileCards: mocks.noCookie,
  getAwsPublicProfilesByIds: mocks.noCookie,
}))
vi.mock('@/features/network/repository', () => ({ networkRepository: { loadViewerGraphWith: mocks.loadViewerGraphWith } }))
vi.mock('@/lib/db/client', () => ({ query: mocks.query, withTransaction: vi.fn(), setDatabaseWriteHook: vi.fn(), writesCachedTable: vi.fn(() => false), listenForNotifications: vi.fn() }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const MEMBER = '22222222-2222-4222-8222-222222222222'
const CONNECTION = '33333333-3333-4333-8333-333333333333'
type Route = (request: Request, context: { params: Promise<{ slug: string }> }) => Promise<Response>
const get = (slug: string) => new Request(`https://seanshore.example/api/mobile/v1/profiles/${slug}`, { headers: { authorization: 'Bearer t' } })
const profile = (id: string) => ({
  id, slug: 'placeholder.member', profileType: 'individual', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, coverPath: null, coverUrl: null,
  location: null, headline: null, summary: null, rank: null, currentCompany: null, currentOrganization: null, currentVessel: null,
  sailingExperienceYears: null, vesselTypes: [], tradingAreas: [], shoreCareerPreference: false, availability: null, skills: [],
})

describe('production profile connection state and counts (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.profileQueriesFor.mockImplementation(() => ({ getAwsPublicProfileBySlug: mocks.getAwsPublicProfileBySlug }))
    mocks.getAwsPublicProfileBySlug.mockResolvedValue(profile(MEMBER))
    mocks.loadViewerGraphWith.mockResolvedValue({
      followedIds: new Set([MEMBER]),
      connections: [{ id: CONNECTION, user_low_id: USER.id, user_high_id: MEMBER, requested_by: USER.id, status: 'pending' }],
    })
    mocks.query.mockImplementation(async (text: string) => {
      if (text.includes('as connections')) return [{ connections: '12', followers: '30', following: '4' }]
      if (text.includes('connections_visibility')) return [{ connections_visibility: 'connections' }]
      return []
    })
  })

  it('shows the bearer member’s pending request and follow, and the website’s counts', async () => {
    const { GET } = await import('@/app/api/mobile/v1/profiles/[slug]/route') as unknown as { GET: Route }
    const response = await GET(get('placeholder.member'), { params: Promise.resolve({ slug: 'placeholder.member' }) })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.relationship).toEqual({ following: true, connection: { kind: 'outgoing_pending', connectionId: CONNECTION } })
    // Not connected, and the member lets only connections see the lists: the numbers only.
    expect(body.network).toEqual({ connections: 12, followers: 30, following: 4, isOwner: false, canViewLists: false, visibility: null, note: expect.stringMatching(/connections can see who is in these lists\.$/) })
    expect(mocks.profileQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.loadViewerGraphWith).toHaveBeenCalledWith(USER.id, [MEMBER])
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('shows the owner their own counts with no relationship', async () => {
    mocks.getAwsPublicProfileBySlug.mockResolvedValue(profile(USER.id))
    const { GET } = await import('@/app/api/mobile/v1/profiles/[slug]/route') as unknown as { GET: Route }
    const body = await (await GET(get('me'), { params: Promise.resolve({ slug: 'me' }) })).json()
    expect(body.relationship).toBeNull()
    expect(body.network).toMatchObject({ isOwner: true, canViewLists: true, visibility: 'connections', note: 'Your connections can see who is in these lists. Other members see only the numbers.' })
    expect(mocks.loadViewerGraphWith).not.toHaveBeenCalled()
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
