import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Part B of the parity plan (edit the whole profile) through the real routes and production wiring, for a member
 * signed in with a bearer token and no website cookie session: requireAwsUser and every cookie-bound read throw, as
 * they would for an app request. The website's own section rules (profiles/profile-section-updates.ts) run; only the
 * storage writes and reads are replaced.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    verifyMobileRequest: vi.fn(),
    getAwsOwnProfileFor: vi.fn(),
    profileQueriesFor: vi.fn(),
    getAwsPublicProfileBySlug: vi.fn(),
    getAwsProfileCards: vi.fn(),
    getProfilePortfolio: vi.fn(),
    updateIdentity: vi.fn(async () => true),
    updateAbout: vi.fn(async () => true),
    updateSummary: vi.fn(async () => true),
    getListableOrganization: vi.fn(async () => null),
    searchListableOrganizations: vi.fn(async () => []),
    listProfileOrganizations: vi.fn(async () => []),
    refreshPeopleSuggestionsQuietly: vi.fn(async () => undefined),
    isRankingEnabled: vi.fn(async () => true),
    listSimilarTo: vi.fn(async () => [] as string[]),
    buildProfileCvPdf: vi.fn(async () => new TextEncoder().encode('%PDF-1.7')),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
// Sign-up protection's reserved words with their defaults, without a database (as the website's action tests).
vi.mock('@/features/auth/name-rules-server', () => import('@/features/auth/testing/name-rules-default'))
// The website's cookie-bound own-profile and card reads throw; only the bearer-bound reads work.
vi.mock('@/features/profiles/aws-queries', () => ({
  getAwsOwnProfileFor: mocks.getAwsOwnProfileFor,
  profileQueriesFor: mocks.profileQueriesFor,
  getAwsOwnProfile: mocks.noCookie,
  getAwsProfileCards: mocks.noCookie,
  getAwsPublicProfilesByIds: mocks.noCookie,
}))
vi.mock('@/features/profiles/profile-portfolio-repository', async (original) => ({
  ...(await original<typeof import('@/features/profiles/profile-portfolio-repository')>()),
  getProfilePortfolio: mocks.getProfilePortfolio,
}))
vi.mock('@/features/profiles/profile-portfolio-queries', () => ({
  getProfilePortfolioById: vi.fn(async () => ({ experiences: [], credentials: [], learningCertificates: [] })),
  getOwnProfilePortfolio: mocks.noCookie,
}))
vi.mock('@/features/profiles/profile-inline-edit-service', async (original) => ({
  ...(await original<typeof import('@/features/profiles/profile-inline-edit-service')>()),
  updateProfileIdentitySectionWithAurora: mocks.updateIdentity,
  updateProfileAboutSectionWithAurora: mocks.updateAbout,
  updateProfileSummaryWithAurora: mocks.updateSummary,
}))
vi.mock('@/features/profiles/organization-link-repository', async (original) => ({
  ...(await original<typeof import('@/features/profiles/organization-link-repository')>()),
  organizationLinkRepository: {
    getListableOrganization: mocks.getListableOrganization,
    searchListableOrganizations: mocks.searchListableOrganizations,
    listProfileOrganizations: mocks.listProfileOrganizations,
  },
}))
vi.mock('@/features/profiles/profile-network-stats', () => ({ getProfileNetworkSummary: vi.fn(async () => null) }))
vi.mock('@/features/network/repository', () => ({ networkRepository: { loadViewerGraphWith: vi.fn(async () => ({ followedIds: new Set(), connections: [] })) } }))
vi.mock('@/features/moderation/repository', () => ({ moderationRepository: { flagContentAutomatically: vi.fn(async () => undefined) } }))
vi.mock('@/features/ranking/people-refresh', () => ({ refreshPeopleSuggestionsQuietly: mocks.refreshPeopleSuggestionsQuietly }))
vi.mock('@/features/ranking/switches', () => ({ isRankingEnabled: mocks.isRankingEnabled }))
vi.mock('@/features/ranking/people-candidates', () => ({ peopleCandidateRepository: { listSimilarTo: mocks.listSimilarTo } }))
vi.mock('@/features/profiles/profile-cv-pdf', () => ({ buildProfileCvPdf: mocks.buildProfileCvPdf }))
vi.mock('@/lib/site-url', async (original) => ({
  ...(await original<typeof import('@/lib/site-url')>()),
  siteOrigin: () => 'https://seanshore.example',
}))
vi.mock('@/lib/db/client', () => ({
  query: vi.fn(async () => { throw new Error('no database in this test') }),
  withTransaction: vi.fn(async () => { throw new Error('no database in this test') }),
  setDatabaseWriteHook: vi.fn(),
  writesCachedTable: vi.fn(() => false),
  listenForNotifications: vi.fn(),
}))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const MEMBER = '22222222-2222-4222-8222-222222222222'
const ORG = '44444444-4444-4444-8444-444444444444'
type Route = (request: Request, context?: unknown) => Promise<Response>
const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })
const post = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/profile', {
  method: 'POST',
  headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
const ownProfile = {
  id: USER.id, slug: 'a-member', fullName: 'A Member', typedFullName: 'A Member', profileType: 'seafarer', persona: 'seafarer',
  identityRoot: 'professional', headline: 'Second Officer', summary: 'Ten years at sea on tankers.', location: 'Mumbai',
  rank: 'Second Officer', currentCompany: null, currentOrganization: null, currentVessel: null, sailingExperienceYears: 10,
  vesselTypes: [], tradingAreas: [], shoreCareerPreference: false, availability: null, skills: ['ECDIS'], avatarPath: null,
  avatarUrl: null, coverUrl: null, contactVisibility: 'members', onboardingCompletedAt: '2026-01-01', profileIntents: ['find_jobs'],
}

describe('production part B profile routes (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.getAwsOwnProfileFor.mockResolvedValue(ownProfile)
    mocks.getProfilePortfolio.mockResolvedValue({ experiences: [], credentials: [] })
    mocks.profileQueriesFor.mockImplementation(() => ({ getAwsPublicProfileBySlug: mocks.getAwsPublicProfileBySlug, getAwsProfileCards: mocks.getAwsProfileCards }))
  })

  it('POST /profile identity runs the website’s header rules and write for the bearer member', async () => {
    const { POST } = await import('@/app/api/mobile/v1/profile/route') as unknown as { POST: Route }
    const response = await POST(post({ action: 'identity', fullName: 'A Member', headline: 'Chief Officer', contactVisibility: 'public' }))
    expect(response.status).toBe(200)
    expect(mocks.updateIdentity).toHaveBeenCalledWith(
      USER.id,
      expect.objectContaining({ fullName: 'A Member', slug: 'a-member', headline: 'Chief Officer', location: 'Mumbai', contactVisibility: 'public' }),
      true,
      { rankSubmitted: false },
    )
    expect(mocks.getAwsOwnProfileFor).toHaveBeenCalledWith(USER)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST /profile identity answers the website’s field words (400, never 401)', async () => {
    const { POST } = await import('@/app/api/mobile/v1/profile/route') as unknown as { POST: Route }
    const response = await POST(post({ action: 'identity', fullName: 'A', headline: 'Chief Officer', contactVisibility: 'public' }))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatchObject({ code: 'invalid_request', fields: { fullName: ['Add your full name.'] } })
    expect(mocks.updateIdentity).not.toHaveBeenCalled()
  })

  it('POST /profile about: skills through the website’s About card; without skills only the summary (older builds)', async () => {
    const { POST } = await import('@/app/api/mobile/v1/profile/route') as unknown as { POST: Route }
    expect((await POST(post({ action: 'about', summary: 'Twelve years at sea, now ashore.', skills: ['ECDIS', 'Cargo planning'] }))).status).toBe(200)
    expect(mocks.updateAbout).toHaveBeenCalledWith(USER.id, { summary: 'Twelve years at sea, now ashore.', skills: ['ECDIS', 'Cargo planning'] })
    expect(mocks.refreshPeopleSuggestionsQuietly).toHaveBeenCalledWith(USER.id)
    expect((await POST(post({ action: 'about', summary: 'Twelve years at sea, now ashore.' }))).status).toBe(200)
    expect(mocks.updateSummary).toHaveBeenCalledWith(USER.id, 'Twelve years at sea, now ashore.')
    expect(mocks.updateAbout).toHaveBeenCalledTimes(1)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST /profile professional on a profile that is not a Seafarer’s: 403 with the website’s words', async () => {
    mocks.getAwsOwnProfileFor.mockResolvedValue({ ...ownProfile, persona: 'shore_professional', profileType: 'shore_professional' })
    const { POST } = await import('@/app/api/mobile/v1/profile/route') as unknown as { POST: Route }
    const response = await POST(post({ action: 'professional', rank: 'Chief Officer' }))
    expect(response.status).toBe(403)
    expect((await response.json()).error).toEqual({ code: 'not_permitted', message: 'Maritime experience is available only for Seafarer profiles.' })
  })

  it('GET /profile/organization-search searches for the bearer member', async () => {
    mocks.searchListableOrganizations.mockResolvedValueOnce([
      { id: ORG, slug: 'ocean-lines', name: 'Ocean Lines', logoUrl: `/api/public/company-logo/${ORG}`, verified: true, type: 'Ship manager', location: 'Mumbai' },
    ] as never)
    const { GET } = await import('@/app/api/mobile/v1/profile/organization-search/route') as unknown as { GET: Route }
    const response = await GET(get('profile/organization-search?q=ocean'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      query: 'ocean',
      organizations: [{ id: ORG, slug: 'ocean-lines', name: 'Ocean Lines', logoUrl: `https://seanshore.example/api/public/company-logo/${ORG}`, verified: true, type: 'Ship manager', location: 'Mumbai' }],
    })
    expect(mocks.searchListableOrganizations).toHaveBeenCalledWith('ocean')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /taxonomy answers the website’s lists', async () => {
    const { GET } = await import('@/app/api/mobile/v1/taxonomy/route') as unknown as { GET: Route }
    const body = await (await GET(get('taxonomy?kind=rank'))).json()
    expect(body.kind).toBe('rank')
    expect(body.options.length).toBeGreaterThan(5)
    expect((await GET(get('taxonomy?kind=port'))).status).toBe(400)
  })

  it('GET /profile/cv makes the CV from the bearer member’s profile and portfolio', async () => {
    const { GET } = await import('@/app/api/mobile/v1/profile/cv/route') as unknown as { GET: Route }
    const response = await GET(get('profile/cv'))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="a-member-maritime-cv.pdf"')
    expect(mocks.buildProfileCvPdf).toHaveBeenCalledWith(expect.objectContaining({ publicProfileUrl: 'https://seanshore.example/people/a-member' }))
    expect(mocks.getProfilePortfolio).toHaveBeenCalledWith(USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /me adds the completion for the bearer member', async () => {
    const { GET } = await import('@/app/api/mobile/v1/me/route') as unknown as { GET: Route }
    const body = await (await GET(get('me'))).json()
    expect(body.completion).toEqual({ percent: 70, hint: 'Add your current organization' })
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /profiles/:slug reads Organizations and People similar to for the bearer member', async () => {
    mocks.getAwsPublicProfileBySlug.mockResolvedValue({ ...ownProfile, id: MEMBER, slug: 'someone' })
    mocks.listSimilarTo.mockResolvedValueOnce(['55555555-5555-4555-8555-555555555555'])
    mocks.getAwsProfileCards.mockResolvedValueOnce([{ id: '55555555-5555-4555-8555-555555555555', slug: 'similar', fullName: 'Similar Member', headline: null, rank: null, location: null, avatarUrl: null }])
    const { GET } = await import('@/app/api/mobile/v1/profiles/[slug]/route') as unknown as { GET: Route }
    const body = await (await GET(get('profiles/someone'), { params: Promise.resolve({ slug: 'someone' }) })).json()
    expect(body.organizations).toEqual([])
    expect(body.similarPeople).toMatchObject([{ slug: 'similar', relationship: { following: false, connection: { kind: 'none', connectionId: null } } }])
    expect(mocks.listProfileOrganizations).toHaveBeenCalledWith(MEMBER)
    expect(mocks.isRankingEnabled).toHaveBeenCalledWith('people', USER.id)
    expect(mocks.listSimilarTo).toHaveBeenCalledWith(USER.id, MEMBER, 5)
    expect(mocks.profileQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.noCookie).not.toHaveBeenCalled()

    // People suggestions off for this member: no similar people (as the website).
    mocks.isRankingEnabled.mockResolvedValueOnce(false)
    const off = await (await GET(get('profiles/someone'), { params: Promise.resolve({ slug: 'someone' }) })).json()
    expect(off.similarPeople).toEqual([])
  })
})
