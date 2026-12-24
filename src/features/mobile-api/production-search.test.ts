import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * G1 (search: courses, events, hashtags; people's relationship): the production wiring, through the real route, for a
 * member signed in with a bearer token and no website cookie session. The cookie-bound reads the website's search page
 * uses (getNetworkProfilesByIds, the production profile queries) throw here, as they would for an app request.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => noCookie()),
    verifyMobileRequest: vi.fn(),
    page: vi.fn(async () => ({ groups: {} as Record<string, unknown[]>, hasMore: false, partial: false })),
    profileQueriesFor: vi.fn(),
    getAwsProfileCards: vi.fn(),
    loadViewerGraphWith: vi.fn(),
    loadViewerGraph: vi.fn(),
    listPublishedCoursesByIds: vi.fn(),
    searchHashtags: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/search/search-service', () => ({ searchService: { page: mocks.page } }))
vi.mock('@/features/profiles/aws-queries', () => ({
  profileQueriesFor: mocks.profileQueriesFor,
  // The cookie-bound production reads: never used by the app.
  getAwsProfileCards: mocks.noCookie,
  getAwsPublicProfilesByIds: mocks.noCookie,
}))
vi.mock('@/features/network/repository', () => ({ networkRepository: { loadViewerGraphWith: mocks.loadViewerGraphWith, loadViewerGraph: mocks.loadViewerGraph } }))
vi.mock('@/features/learning/marketplace-repository', () => ({ marketplaceRepository: { listPublishedCoursesByIds: mocks.listPublishedCoursesByIds } }))
vi.mock('@/features/hashtags/repository', () => ({ hashtagRepository: { searchHashtags: mocks.searchHashtags } }))
vi.mock('@/features/jobs/repository', () => ({ jobsRepository: {} }))
vi.mock('@/features/organizations/workspace-repository', () => ({ organizationWorkspaceRepository: {} }))
vi.mock('@/lib/images/media-image-src', () => ({ createMediaImageSrc: vi.fn(async (path: string) => `/m/${path}`) }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const PERSON = '22222222-2222-4222-8222-222222222222'
const COURSE = '33333333-3333-4333-8333-333333333333'
const PAID = '44444444-4444-4444-8444-444444444444'
type Route = (request: Request, context: unknown) => Promise<Response>
const request = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })
const hit = (kind: string, id: string) => ({ kind, id, name: kind, subtitle: null, avatarPath: null, slug: `${kind}-slug`, ownerId: null, score: 1, createdAt: null })

describe('production search (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.getAwsProfileCards.mockResolvedValue([{ id: PERSON }])
    mocks.profileQueriesFor.mockReturnValue({ getAwsProfileCards: mocks.getAwsProfileCards })
    mocks.loadViewerGraphWith.mockResolvedValue({
      followedIds: new Set([PERSON]),
      connections: [{ id: 'c-1', user_low_id: USER.id, user_high_id: PERSON, requested_by: USER.id, status: 'accepted', created_at: '', updated_at: '' }],
    })
    mocks.listPublishedCoursesByIds.mockResolvedValue([
      { id: COURSE, accessType: 'free', priceMinor: 0, courseFormat: 'recorded' },
      { id: PAID, accessType: 'paid', priceMinor: 90_000, courseFormat: 'recorded' },
    ])
    mocks.searchHashtags.mockResolvedValue([{ tag: 'sire', postCount: 4 }])
  })

  it('GET /search (All) reads people, courses and hashtags for the member behind the bearer token', async () => {
    mocks.page.mockResolvedValue({ groups: { person: [hit('person', PERSON)], course: [hit('course', COURSE), hit('course', PAID)], event: [hit('event', 'e-1')] }, hasMore: false, partial: false })
    const { GET } = await import('@/app/api/mobile/v1/search/route') as unknown as { GET: Route }
    const response = await GET(request('search?q=%23sire'), undefined)
    expect(response.status).toBe(200)
    const body = await response.json() as Record<string, unknown>
    expect(body).toMatchObject({
      people: [{ id: PERSON, relationship: { following: true, connection: { kind: 'connected', connectionId: 'c-1' } }, canMessage: true }],
      courses: [{ id: COURSE, slug: 'course-slug' }],
      events: [{ id: 'e-1', slug: null }],
      hashtags: [{ tag: 'sire', postCount: 4 }],
      partial: false,
    })
    expect((body.courses as unknown[]).length).toBe(1)
    expect(mocks.page).toHaveBeenCalledWith(USER.id, '#sire', 'all', 1)
    // The member-taking card read and only the rows between the member and these people.
    expect(mocks.profileQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.getAwsProfileCards).toHaveBeenCalledWith([PERSON])
    expect(mocks.loadViewerGraphWith).toHaveBeenCalledWith(USER.id, [PERSON])
    expect(mocks.loadViewerGraph).not.toHaveBeenCalled()
    expect(mocks.listPublishedCoursesByIds).toHaveBeenCalledWith([COURSE, PAID])
    expect(mocks.searchHashtags).toHaveBeenCalledWith('sire', 20)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /search?type=hashtags needs no search-service call and no cookie', async () => {
    const { GET } = await import('@/app/api/mobile/v1/search/route') as unknown as { GET: Route }
    expect(await (await GET(request('search?q=sire&type=hashtags'), undefined)).json()).toMatchObject({ hashtags: [{ tag: 'sire', postCount: 4 }] })
    expect(mocks.page).not.toHaveBeenCalled()
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
