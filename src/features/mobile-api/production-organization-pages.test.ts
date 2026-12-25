import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Part E (organisations): the production wiring, through the real routes, for a member signed in with a bearer token
 * and no website cookie session. requireAwsUser and every cookie-bound read throw here, as they would for an app
 * request; the routes still answer for the bearer member, by their id.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  const company = { id: '00000000-0000-4000-8000-0000000000c1', slug: 'placeholder-shipping', name: 'Placeholder Shipping', verified: true }
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    company,
    verifyMobileRequest: vi.fn(),
    isRankingEnabled: vi.fn(async () => false),
    organizations: {
      getUserOrganizationState: vi.fn(async () => ({ kind: 'none' })),
      listUserAccessRequests: vi.fn(async () => [{
        id: '00000000-0000-4000-8000-0000000000a1', status: 'pending', requestedRole: 'member', grantedRole: null, requestType: 'join_company',
        message: null, requestedAt: 'x', reviewedAt: null, reviewerNote: null, decidedVia: null, escalatedAt: null, escalationNote: null, company,
      }]),
      listUserOrganizations: vi.fn(async () => []),
      searchCompanies: vi.fn(async () => []),
      requestCompanyAccess: vi.fn(async () => ({ requestId: '00000000-0000-4000-8000-0000000000a1' })),
    },
    workspaces: {
      getBySlug: vi.fn(async () => ({ ...company, closure: null })),
      listFollowedOrganizations: vi.fn(async () => []),
      listOrganizationCards: vi.fn(async () => []),
      listDiscoverOrganizations: vi.fn(async () => []),
      listDiscoverOrganizationsForYou: vi.fn(async () => []),
      listPeople: vi.fn(async () => []),
      countPeople: vi.fn(async () => 0),
      countFollowers: vi.fn(async () => 3),
    },
    accessRequests: {
      countPendingForManager: vi.fn(async () => ({})),
      withdraw: vi.fn(async () => ({ companyId: '00000000-0000-4000-8000-0000000000c1' })),
    },
    listOrganizationEvents: vi.fn(async () => []),
    listPublishedCoursesForCompany: vi.fn(async () => []),
    listPublishedJobsForCompany: vi.fn(async () => []),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/ranking/switches', () => ({ isRankingEnabled: mocks.isRankingEnabled }))
vi.mock('@/features/organizations/repository', () => ({ organizationRepository: mocks.organizations }))
vi.mock('@/features/organizations/workspace-repository', () => ({ organizationWorkspaceRepository: mocks.workspaces }))
vi.mock('@/features/organizations/access-request-repository', () => ({ organizationAccessRequestRepository: mocks.accessRequests }))
vi.mock('@/features/events/calendar-repository', () => ({ calendarEventRepository: { listOrganizationEvents: mocks.listOrganizationEvents } }))
vi.mock('@/features/learning/marketplace-repository', () => ({ marketplaceRepository: { listPublishedCoursesForCompany: mocks.listPublishedCoursesForCompany } }))
vi.mock('@/features/jobs/repository', () => ({ jobsRepository: { listPublishedJobsForCompany: mocks.listPublishedJobsForCompany } }))
vi.mock('@/features/search/search-service', () => ({ searchService: { page: vi.fn() } }))
vi.mock('@/lib/images/media-image-src', () => ({ createMediaImageSrc: vi.fn(async (path: string) => `https://media.example/${path}`) }))
vi.mock('@/lib/aws/storage', () => ({ createMediaReadUrl: vi.fn(async (path: string) => `https://read.example/${path}`) }))
vi.mock('@/lib/media-cdn/media-cdn', () => ({ cdnImageSrc: vi.fn(() => null) }))
vi.mock('@/lib/site-url', () => ({ siteUrlFor: (path: string) => new URL(path, 'https://seanshore.example'), siteOrigin: () => 'https://seanshore.example' }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const COMPANY_ID = '00000000-0000-4000-8000-0000000000c1'
const REQUEST_ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, context: unknown) => Promise<Response>
const slug = { params: Promise.resolve({ slug: 'placeholder-shipping' }) }
const request = (path: string, init: RequestInit = {}) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  ...init, headers: { authorization: 'Bearer t', ...(init.body ? { 'content-type': 'application/json' } : {}) },
})

describe('production organisation pages (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('GET /organizations reads the hub for the bearer member, with the cookie-free Discover list', async () => {
    const { GET } = await import('@/app/api/mobile/v1/organizations/route') as unknown as { GET: Route }
    const response = await GET(request('organizations'), undefined)
    expect(response.status).toBe(200)
    expect(mocks.organizations.listUserOrganizations).toHaveBeenCalledWith(USER.id)
    expect(mocks.accessRequests.countPendingForManager).toHaveBeenCalledWith(USER.id)
    expect(mocks.workspaces.listFollowedOrganizations).toHaveBeenCalledWith(USER.id)
    expect(mocks.isRankingEnabled).toHaveBeenCalledWith('suggestions', USER.id)
    expect(mocks.workspaces.listDiscoverOrganizations).toHaveBeenCalledWith(USER.id, 6)
    expect((await response.json()).discover).toEqual([])
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /organizations?q= searches for the bearer member', async () => {
    const { GET } = await import('@/app/api/mobile/v1/organizations/route') as unknown as { GET: Route }
    expect((await GET(request('organizations?q=placeholder'), undefined)).status).toBe(200)
    expect(mocks.organizations.searchCompanies).toHaveBeenCalledWith('placeholder')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST access-request and DELETE access-requests/:id act for the bearer member', async () => {
    const post = await import('@/app/api/mobile/v1/organizations/[slug]/access-request/route') as unknown as { POST: Route }
    const created = await post.POST(request('organizations/placeholder-shipping/access-request', { method: 'POST', body: JSON.stringify({ role: 'recruiter' }) }), slug)
    expect(created.status).toBe(201)
    expect(mocks.organizations.requestCompanyAccess).toHaveBeenCalledWith(USER.id, COMPANY_ID, 'recruiter', null)

    const del = await import('@/app/api/mobile/v1/organizations/[slug]/access-requests/[requestId]/route') as unknown as { DELETE: Route }
    const withdrawn = await del.DELETE(request(`organizations/placeholder-shipping/access-requests/${REQUEST_ID}`, { method: 'DELETE' }), {
      params: Promise.resolve({ slug: 'placeholder-shipping', requestId: REQUEST_ID }),
    })
    expect(withdrawn.status).toBe(200)
    expect(mocks.accessRequests.withdraw).toHaveBeenCalledWith(USER.id, REQUEST_ID)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET events, courses and people read for the bearer member', async () => {
    const events = await import('@/app/api/mobile/v1/organizations/[slug]/events/route') as unknown as { GET: Route }
    const courses = await import('@/app/api/mobile/v1/organizations/[slug]/courses/route') as unknown as { GET: Route }
    const people = await import('@/app/api/mobile/v1/organizations/[slug]/people/route') as unknown as { GET: Route }
    expect(await (await events.GET(request('organizations/placeholder-shipping/events'), slug)).json()).toEqual({ events: [] })
    expect(mocks.listOrganizationEvents).toHaveBeenCalledWith(USER.id, COMPANY_ID, 30)
    expect(await (await courses.GET(request('organizations/placeholder-shipping/courses'), slug)).json()).toEqual({ courses: [], hiddenPaidCourses: false })
    expect(mocks.listPublishedCoursesForCompany).toHaveBeenCalledWith(COMPANY_ID, 30)
    expect(await (await people.GET(request('organizations/placeholder-shipping/people'), slug)).json()).toEqual({ total: 0, people: [] })
    expect(mocks.workspaces.listPeople).toHaveBeenCalledWith(COMPANY_ID, USER.id, 60)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /organizations/:slug reads the viewer (role and waiting request) for the bearer member', async () => {
    const { GET } = await import('@/app/api/mobile/v1/organizations/[slug]/route') as unknown as { GET: Route }
    const response = await GET(request('organizations/placeholder-shipping'), slug)
    expect(response.status).toBe(200)
    expect((await response.json()).viewer).toEqual({ roleLabel: null, pendingRequest: { id: REQUEST_ID, requestedRole: 'member' } })
    expect(mocks.organizations.listUserOrganizations).toHaveBeenCalledWith(USER.id)
    expect(mocks.organizations.listUserAccessRequests).toHaveBeenCalledWith(USER.id)
    expect(mocks.organizations.getUserOrganizationState).toHaveBeenCalledWith(USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
