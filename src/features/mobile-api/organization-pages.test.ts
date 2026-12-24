import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { CalendarEvent } from '@/features/events/calendar-types'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'
import type { UserOrganizationMembershipSummary } from '@/features/organizations/repository'
import type { CompanyAccessRequestSummary, CompanySearchResult, UserOrganizationState } from '@/features/organizations/types'
import type { OrganizationCard, OrganizationPerson, OrganizationWorkspace } from '@/features/organizations/workspace-repository'
import { createMobileOrganizationPages } from './organization-pages'

const USER: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const REQUEST_ID = '00000000-0000-4000-8000-0000000000a1'

function workspace(overrides: Partial<OrganizationWorkspace> = {}): OrganizationWorkspace {
  return {
    id: 'company-1', slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoPath: 'companies/c1/logo.webp',
    companyType: 'Ship manager', organizationType: 'ship_manager' as OrganizationWorkspace['organizationType'],
    details: {} as OrganizationWorkspace['details'], website: null, description: null, fleetSummary: null, vesselTypes: [],
    officeLocations: [], verified: true, coverPath: null, tagline: null, companySize: null, specialties: [], ...overrides,
  }
}

function card(overrides: Partial<OrganizationCard> = {}): OrganizationCard {
  return {
    id: 'company-1', slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoPath: 'companies/c1/logo.webp', coverPath: null,
    tagline: null, description: 'First line.\nSecond.', companyType: 'Ship manager',
    organizationType: 'ship_manager' as OrganizationCard['organizationType'], headquarters: 'Mumbai', verified: true,
    followerCount: 12, following: false, ...overrides,
  }
}

function accessRequest(overrides: Partial<CompanyAccessRequestSummary> = {}): CompanyAccessRequestSummary {
  return {
    id: REQUEST_ID, status: 'pending', requestedRole: 'member', grantedRole: null, requestType: 'join_company', message: 'private',
    requestedAt: '2026-12-20T10:00:00.000Z', reviewedAt: null, reviewerNote: null, decidedVia: null, escalatedAt: null,
    escalationNote: null, company: { id: 'company-1', slug: 'placeholder-shipping', name: 'Placeholder Shipping', verified: true },
    ...overrides,
  }
}

function setup() {
  const deps = {
    getBySlug: vi.fn(async (): Promise<OrganizationWorkspace | null> => workspace()),
    getUserOrganizationState: vi.fn(async (): Promise<UserOrganizationState> => ({ kind: 'none' })),
    listUserAccessRequests: vi.fn(async (): Promise<CompanyAccessRequestSummary[]> => []),
    listUserOrganizations: vi.fn(async (): Promise<UserOrganizationMembershipSummary[]> => []),
    listFollowedOrganizations: vi.fn(async (): Promise<OrganizationWorkspace[]> => []),
    listOrganizationCards: vi.fn(async (): Promise<OrganizationCard[]> => []),
    countPendingForManager: vi.fn(async (): Promise<Record<string, number>> => ({})),
    discoverForYou: vi.fn(async (): Promise<Array<OrganizationCard & { reason: string | null }> | null> => null),
    discoverVerified: vi.fn(async (): Promise<OrganizationCard[]> => []),
    searchCompanies: vi.fn(async (): Promise<CompanySearchResult[]> => []),
    requestCompanyAccess: vi.fn(async () => ({ requestId: REQUEST_ID })),
    withdrawAccessRequest: vi.fn(async () => ({ companyId: 'company-1' })),
    listOrganizationEvents: vi.fn(async (): Promise<CalendarEvent[]> => []),
    listPublishedCoursesForCompany: vi.fn(async (): Promise<MarketplaceCourse[]> => []),
    listPeople: vi.fn(async (): Promise<OrganizationPerson[]> => []),
    countPeople: vi.fn(async () => 0),
    sign: vi.fn(async (path: string) => `https://media.example/${path}`),
    readUrl: vi.fn(async (path: string) => `https://read.example/${path}`),
    webUrl: (path: string) => `https://seanshore.example${path}`,
  }
  return { deps, pages: createMobileOrganizationPages(deps) }
}

const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`)
const post = (body?: string, type = 'application/json') => new Request('https://seanshore.example/api/mobile/v1/organizations/placeholder-shipping/access-request', {
  method: 'POST', ...(body === undefined ? {} : { body, headers: { 'content-type': type } }),
})

describe('GET /organizations (the website’s Organizations page)', () => {
  it('answers pages, the application, requests, following, discover and the register link', async () => {
    const { pages, deps } = setup()
    deps.listUserOrganizations.mockResolvedValue([
      { id: 'company-1', slug: 'placeholder-shipping', name: 'Placeholder Shipping', verified: true, role: 'administrator' },
      { id: 'company-gone', slug: 'gone', name: 'Gone', verified: false, role: 'member' },
    ])
    deps.listOrganizationCards.mockResolvedValue([card()])
    deps.countPendingForManager.mockResolvedValue({ 'company-1': 3 })
    deps.getUserOrganizationState.mockResolvedValue({
      kind: 'application', applicationId: 'app-1', status: 'changes_requested', submittedAt: 'x', updatedAt: 'x',
      adminReviewNote: 'Add the registration number.', membership: null,
      company: { id: 'company-9', slug: 'new-line', name: 'New Line', verified: false },
    })
    deps.listUserAccessRequests.mockResolvedValue([
      accessRequest(),
      accessRequest({ id: 'r-2', status: 'approved', grantedRole: 'recruiter', reviewerNote: 'Welcome', reviewedAt: '2026-12-21T00:00:00.000Z' }),
      accessRequest({ id: 'r-3', status: 'cancelled', reviewerNote: 'hidden once withdrawn' }),
      accessRequest({ id: 'r-4', escalatedAt: '2026-12-22T00:00:00.000Z' }),
      accessRequest({ id: 'r-5', status: 'rejected' }),
    ])
    deps.listFollowedOrganizations.mockResolvedValue([workspace({ id: 'company-2', slug: 'followed', name: 'Followed', logoPath: null, verified: false })])
    deps.discoverForYou.mockResolvedValue([{ ...card({ id: 'company-3', slug: 'suggested', name: 'Suggested', logoPath: null }), reason: '2 connections work here' }])

    const response = await pages.hub(USER, get('organizations'))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.pages).toEqual([{
      slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoUrl: 'https://media.example/companies/c1/logo.webp', verified: true,
      roleLabel: 'Administrator', waitingRequests: 3, manageUrl: 'https://seanshore.example/organizations/placeholder-shipping/manage',
    }])
    expect(body.application).toEqual({
      name: 'New Line', status: 'changes_requested', reviewNote: 'Add the registration number.',
      url: 'https://seanshore.example/organizations#update-application',
    })
    expect(body.requests[0]).toEqual({
      id: REQUEST_ID, organization: { slug: 'placeholder-shipping', name: 'Placeholder Shipping', verified: true },
      requestedRole: 'member', requestedRoleLabel: 'Member / employee', status: 'pending', statusLabel: 'Waiting for the organization',
      requestedAt: '2026-12-20T10:00:00.000Z', reviewedAt: null, reviewerNote: null, canWithdraw: true,
    })
    expect(body.requests.map((request: { statusLabel: string }) => request.statusLabel))
      .toEqual(['Waiting for the organization', 'Approved as Recruiter / HR', 'Withdrawn', 'With Sea N Shore', 'Not approved'])
    expect(body.requests[1]).toMatchObject({ reviewerNote: 'Welcome', canWithdraw: false })
    expect(body.requests[2].reviewerNote).toBeNull()
    // The member's own request message is not sent back (the website does not show it either).
    expect(JSON.stringify(body)).not.toContain('private')
    expect(body.following).toEqual([{ slug: 'followed', name: 'Followed', logoUrl: null, verified: false }])
    expect(body.discover).toEqual([{
      slug: 'suggested', name: 'Suggested', logoUrl: null, tagline: 'First line.', type: 'Ship manager', headquarters: 'Mumbai',
      verified: true, followers: 12, following: false, reason: '2 connections work here',
    }])
    expect(body.links).toEqual({ register: 'https://seanshore.example/organizations?register=1#update-application' })
    expect(deps.listOrganizationCards).toHaveBeenCalledWith(['company-1', 'company-gone'], USER.id)
    expect(deps.discoverVerified).not.toHaveBeenCalled()
  })

  it('a pending application has no review note and links to its page; none once approved', async () => {
    const { pages, deps } = setup()
    const state = (status: 'pending' | 'approved' | 'suspended'): UserOrganizationState => ({
      kind: 'application', applicationId: 'app-1', status, submittedAt: 'x', updatedAt: 'x', adminReviewNote: 'note', membership: null,
      company: { id: 'company-9', slug: 'new-line', name: 'New Line', verified: false },
    })
    deps.getUserOrganizationState.mockResolvedValue(state('pending'))
    expect((await (await pages.hub(USER, get('organizations'))).json()).application)
      .toEqual({ name: 'New Line', status: 'pending', reviewNote: null, url: 'https://seanshore.example/organizations/new-line' })
    deps.getUserOrganizationState.mockResolvedValue(state('suspended'))
    expect((await (await pages.hub(USER, get('organizations'))).json()).application).toMatchObject({ status: 'suspended', reviewNote: 'note' })
    deps.getUserOrganizationState.mockResolvedValue(state('approved'))
    expect((await (await pages.hub(USER, get('organizations'))).json()).application).toBeNull()
  })

  it('discover: the verified list when suggestions are off (no reason), null when both fail', async () => {
    const { pages, deps } = setup()
    deps.discoverVerified.mockResolvedValue([card({ id: 'company-4', slug: 'verified' })])
    const body = await (await pages.hub(USER, get('organizations'))).json()
    expect(body.discover).toEqual([expect.objectContaining({ slug: 'verified', reason: null })])
    expect(deps.discoverForYou).toHaveBeenCalledWith(USER, 6)
    expect(deps.discoverVerified).toHaveBeenCalledWith(USER.id, 6)

    deps.discoverForYou.mockRejectedValue(new Error('ranking down'))
    deps.discoverVerified.mockRejectedValue(new Error('db down'))
    const failed = await pages.hub(USER, get('organizations'))
    expect(failed.status).toBe(200)
    expect((await failed.json()).discover).toBeNull()
  })

  it('an empty hub: no pages, requests or follows, and an empty discover list', async () => {
    const { pages } = setup()
    expect(await (await pages.hub(USER, get('organizations'))).json()).toEqual({
      pages: [], application: null, requests: [], following: [], discover: [],
      links: { register: 'https://seanshore.example/organizations?register=1#update-application' },
    })
  })
})

describe('GET /organizations?q= (Find your organization)', () => {
  it('searches the trimmed words (100 characters) and says where the member stands with each', async () => {
    const { pages, deps } = setup()
    deps.searchCompanies.mockResolvedValue([
      { id: 'company-1', slug: 'placeholder-shipping', name: 'Placeholder Shipping', companyType: 'Ship manager', verified: true, website: null },
      { id: 'company-2', slug: 'pending-co', name: 'Pending Co', companyType: null, verified: false, website: null },
      { id: 'company-3', slug: 'unclaimed-co', name: 'Unclaimed Co', companyType: null, verified: false, unclaimed: true, website: 'https://u.example' },
      { id: 'company-9', slug: 'my-application', name: 'Mine', companyType: null, verified: false, website: null },
    ])
    deps.listUserOrganizations.mockResolvedValue([{ id: 'company-1', slug: 'placeholder-shipping', name: 'P', verified: true, role: 'member' }])
    deps.listUserAccessRequests.mockResolvedValue([
      accessRequest({ company: { id: 'company-2', slug: 'pending-co', name: 'Pending Co', verified: false } }),
      accessRequest({ id: 'r-x', status: 'rejected', company: { id: 'company-3', slug: 'unclaimed-co', name: 'U', verified: false } }),
    ])
    deps.getUserOrganizationState.mockResolvedValue({
      kind: 'application', applicationId: 'a', status: 'pending', submittedAt: 'x', updatedAt: 'x', adminReviewNote: null, membership: null,
      company: { id: 'company-9', slug: 'my-application', name: 'Mine', verified: false },
    })
    const body = await (await pages.hub(USER, get(`organizations?q=${encodeURIComponent('  ship ')}`))).json()
    expect(deps.searchCompanies).toHaveBeenCalledWith('ship')
    expect(body).toEqual({
      query: 'ship',
      results: [
        { slug: 'placeholder-shipping', name: 'Placeholder Shipping', type: 'Ship manager', verified: true, unclaimed: false, requestState: 'member' },
        { slug: 'pending-co', name: 'Pending Co', type: null, verified: false, unclaimed: false, requestState: 'pending' },
        { slug: 'unclaimed-co', name: 'Unclaimed Co', type: null, verified: false, unclaimed: true, requestState: 'none' },
        { slug: 'my-application', name: 'Mine', type: null, verified: false, unclaimed: false, requestState: 'member' },
      ],
    })
    await pages.hub(USER, get(`organizations?q=${'a'.repeat(150)}`))
    expect(deps.searchCompanies).toHaveBeenLastCalledWith('a'.repeat(100))
  })

  it('answers no results under 2 characters without searching', async () => {
    const { pages, deps } = setup()
    expect(await (await pages.hub(USER, get('organizations?q=%20a%20'))).json()).toEqual({ query: 'a', results: [] })
    expect(await (await pages.hub(USER, get('organizations?q='))).json()).toEqual({ query: '', results: [] })
    expect(deps.searchCompanies).not.toHaveBeenCalled()
  })
})

describe('POST /organizations/:slug/access-request', () => {
  it('asks to join as a member when no role is sent, with no message, and answers the request (201)', async () => {
    const { pages, deps } = setup()
    deps.listUserAccessRequests.mockResolvedValue([accessRequest()])
    const response = await pages.requestAccess(USER, 'placeholder-shipping', post())
    expect(response.status).toBe(201)
    expect(deps.requestCompanyAccess).toHaveBeenCalledWith(USER.id, 'company-1', 'member', null)
    expect((await response.json()).request).toMatchObject({ id: REQUEST_ID, status: 'pending', canWithdraw: true, statusLabel: 'Waiting for the organization' })
  })

  it('takes one of the website’s roles, and builds the answer if the list cannot be re-read', async () => {
    const { pages, deps } = setup()
    deps.listUserAccessRequests.mockRejectedValue(new Error('read failed'))
    const response = await pages.requestAccess(USER, 'placeholder-shipping', post(JSON.stringify({ role: 'event_manager' })))
    expect(response.status).toBe(201)
    expect(deps.requestCompanyAccess).toHaveBeenCalledWith(USER.id, 'company-1', 'event_manager', null)
    expect((await response.json()).request).toMatchObject({
      id: REQUEST_ID, organization: { slug: 'placeholder-shipping', name: 'Placeholder Shipping', verified: true },
      requestedRole: 'event_manager', requestedRoleLabel: 'Events manager', status: 'pending', canWithdraw: true,
    })
  })

  it('refuses a message, an unknown role or other fields (strict, no free text) with the website’s words', async () => {
    const { pages, deps } = setup()
    for (const body of [JSON.stringify({ role: 'member', message: 'hello' }), JSON.stringify({ role: 'owner' }), '[]', JSON.stringify({ role: 1 })]) {
      const response = await pages.requestAccess(USER, 'placeholder-shipping', post(body))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: { code: 'invalid_request', message: 'Check the organization access request and try again.' } })
    }
    expect((await pages.requestAccess(USER, 'placeholder-shipping', post('role=member', 'text/plain'))).status).toBe(415)
    expect(deps.requestCompanyAccess).not.toHaveBeenCalled()
  })

  it('is not found for an unknown or closed organisation', async () => {
    const { pages, deps } = setup()
    deps.getBySlug.mockResolvedValueOnce(null)
    const missing = await pages.requestAccess(USER, 'nope', post())
    expect(missing.status).toBe(404)
    expect((await missing.json()).error.message).toBe('This organization could not be found. Search again and choose an existing organization.')
    deps.getBySlug.mockResolvedValueOnce(workspace({ closure: { closedAt: 'x' } as OrganizationWorkspace['closure'] }))
    expect((await pages.requestAccess(USER, 'placeholder-shipping', post())).status).toBe(404)
    deps.requestCompanyAccess.mockRejectedValueOnce(new Error('organization_company_not_found'))
    expect((await pages.requestAccess(USER, 'placeholder-shipping', post())).status).toBe(404)
  })

  it('maps the repository’s refusals to 409 conflict with the website’s words, anything else to 500', async () => {
    const cases: Array<[string, number, string]> = [
      ['organization_access_request_exists', 409, 'You already have a request waiting for this organization and role. You can follow it under "Your requests".'],
      ['organization_membership_exists', 409, 'You are already linked to this organization. Open it from "Your organizations".'],
      ['organization_unclaimed', 409, 'Nobody manages this organization page yet, so nobody could approve a request. If you own or manage it, claim the page instead.'],
      ['boom', 500, 'We could not submit the organization access request. Please try again.'],
    ]
    for (const [code, status, message] of cases) {
      const { pages, deps } = setup()
      deps.requestCompanyAccess.mockRejectedValue(new Error(code))
      const response = await pages.requestAccess(USER, 'placeholder-shipping', post())
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({ error: { code: status === 409 ? 'conflict' : 'server_error', message } })
    }
  })
})

describe('DELETE /organizations/:slug/access-requests/:requestId', () => {
  it('withdraws the member’s own waiting request and answers it cancelled', async () => {
    const { pages, deps } = setup()
    deps.listUserAccessRequests
      .mockResolvedValueOnce([accessRequest()])
      .mockResolvedValueOnce([accessRequest({ status: 'cancelled', reviewedAt: '2026-12-24T00:00:00.000Z' })])
    const response = await pages.withdrawRequest(USER, 'placeholder-shipping', REQUEST_ID)
    expect(response.status).toBe(200)
    expect(deps.withdrawAccessRequest).toHaveBeenCalledWith(USER.id, REQUEST_ID)
    expect((await response.json()).request).toMatchObject({ id: REQUEST_ID, status: 'cancelled', statusLabel: 'Withdrawn', canWithdraw: false })
  })

  it('tells a missing request (404) from one already decided (409), with the website’s words', async () => {
    const { pages, deps } = setup()
    deps.listUserAccessRequests.mockResolvedValue([])
    const missing = await pages.withdrawRequest(USER, 'placeholder-shipping', REQUEST_ID)
    expect(missing.status).toBe(404)
    expect((await missing.json()).error.message).toBe('This request could not be found. It may have been withdrawn. Reload the page to see the latest requests.')
    // Another organisation's slug in the path: not found.
    deps.listUserAccessRequests.mockResolvedValue([accessRequest()])
    expect((await pages.withdrawRequest(USER, 'other-org', REQUEST_ID)).status).toBe(404)
    deps.listUserAccessRequests.mockResolvedValue([accessRequest({ status: 'approved' })])
    const decided = await pages.withdrawRequest(USER, 'placeholder-shipping', REQUEST_ID)
    expect(decided.status).toBe(409)
    expect(await decided.json()).toEqual({ error: { code: 'conflict', message: 'Only requests that are still waiting can be withdrawn. Reload the page to see the latest status.' } })
    expect(deps.withdrawAccessRequest).not.toHaveBeenCalled()
  })

  it('a request decided meanwhile is 409; a failure is 500; a malformed id is 400', async () => {
    const { pages, deps } = setup()
    deps.listUserAccessRequests.mockResolvedValue([accessRequest()])
    deps.withdrawAccessRequest.mockRejectedValueOnce(new Error('company_access_request_not_withdrawable'))
    expect((await pages.withdrawRequest(USER, 'placeholder-shipping', REQUEST_ID)).status).toBe(409)
    deps.withdrawAccessRequest.mockRejectedValueOnce(new Error('db down'))
    const failed = await pages.withdrawRequest(USER, 'placeholder-shipping', REQUEST_ID)
    expect(failed.status).toBe(500)
    expect((await failed.json()).error.message).toBe('We could not save this change. Check your connection and try again.')
    const bad = await pages.withdrawRequest(USER, 'placeholder-shipping', 'not-a-uuid')
    expect(bad.status).toBe(400)
    expect((await bad.json()).error.message).toBe('This request link is invalid. Reload the page and try again.')
  })
})

describe('GET /organizations/:slug/events, /courses and /people', () => {
  it('events: the upcoming list (30) for this member, as the app’s event rows', async () => {
    const { pages, deps } = setup()
    deps.listOrganizationEvents.mockResolvedValue([{
      id: 'event-1', title: 'Ballast water briefing', summary: 's', category: 'training', eventType: 'webinar', format: 'online',
      status: 'published', startAt: 'a', endAt: 'b', timezone: 'Asia/Kolkata', locationName: null, locationAddress: null, city: null,
      country: null, bannerUrl: null, publisherType: 'organization', publisherName: 'Placeholder Shipping', publisherSlug: 'placeholder-shipping',
      publisherVerified: true, pricing: 'free', priceMinor: null, currency: null, capacity: null, attendeeCount: 2, isPast: false,
      registrationOpen: true, viewerIsAttending: false, viewerHasPaid: false, viewerIsHost: false,
    } as unknown as CalendarEvent])
    const body = await (await pages.events(USER, 'placeholder-shipping')).json()
    expect(deps.listOrganizationEvents).toHaveBeenCalledWith(USER.id, 'company-1', 30)
    expect(body.events).toHaveLength(1)
    expect(body.events[0]).toMatchObject({ id: 'event-1', registration: 'open', webUrl: 'https://seanshore.example/events/event-1' })
  })

  it('courses: free recorded courses only, and whether others were left out', async () => {
    const { pages, deps } = setup()
    const course = (id: string, overrides: Partial<MarketplaceCourse>) => ({
      id, slug: id, title: id, subtitle: null, category: 'Deck', level: 'beginner', language: 'English', mentorName: 'Placeholder Shipping',
      thumbnailPath: null, certificateEnabled: false, accessType: 'free', priceMinor: 0, courseFormat: 'recorded', ...overrides,
    }) as unknown as MarketplaceCourse
    deps.listPublishedCoursesForCompany.mockResolvedValue([
      course('free-recorded', { thumbnailPath: 'courses/t.webp' }),
      course('paid', { accessType: 'paid', priceMinor: 5000 }),
      course('live', { courseFormat: 'live_cohort' }),
    ])
    const body = await (await pages.courses(USER, 'placeholder-shipping')).json()
    expect(deps.listPublishedCoursesForCompany).toHaveBeenCalledWith('company-1', 30)
    expect(body.courses.map((entry: { slug: string }) => entry.slug)).toEqual(['free-recorded'])
    expect(body.courses[0].thumbnailUrl).toBe('https://read.example/courses/t.webp')
    expect(body.hiddenPaidCourses).toBe(true)
    expect(JSON.stringify(body)).not.toMatch(/price/i)

    deps.listPublishedCoursesForCompany.mockResolvedValue([course('free-recorded', {})])
    expect((await (await pages.courses(USER, 'placeholder-shipping')).json()).hiddenPaidCourses).toBe(false)
  })

  it('people: the website’s list for this viewer (blocks and inactive accounts are left out there), its count and labels', async () => {
    const { pages, deps } = setup()
    deps.listPeople.mockResolvedValue([
      { id: 'p-1', fullName: 'Owner One', slug: 'owner-one', headline: null, avatarPath: 'avatars/1.webp', memberRole: 'owner' },
      { id: 'p-2', fullName: 'Recruiter Two', slug: 'recruiter-two', headline: 'HR', avatarPath: null, memberRole: 'recruiter' },
      { id: 'p-3', fullName: 'Listed Three', slug: null, headline: 'Chief Officer', avatarPath: null, memberRole: null },
    ])
    deps.countPeople.mockResolvedValue(4)
    const body = await (await pages.people(USER, 'placeholder-shipping')).json()
    expect(deps.listPeople).toHaveBeenCalledWith('company-1', USER.id, 60)
    expect(body).toEqual({
      total: 4,
      people: [
        { slug: 'owner-one', fullName: 'Owner One', headline: null, avatarUrl: 'https://media.example/avatars/1.webp', roleLabel: 'Team · Owner' },
        { slug: 'recruiter-two', fullName: 'Recruiter Two', headline: 'HR', avatarUrl: null, roleLabel: 'Team member' },
        { slug: null, fullName: 'Listed Three', headline: 'Chief Officer', avatarUrl: null, roleLabel: null },
      ],
    })
    // Nobody the repository leaves out (a blocked or inactive member) is added back, and no profile id is sent.
    expect(JSON.stringify(body)).not.toContain('p-1')
    deps.countPeople.mockRejectedValue(new Error('count failed'))
    expect((await (await pages.people(USER, 'placeholder-shipping')).json()).total).toBe(3)
  })

  it('all three: 404 for an unknown or closed organisation, 500 with the website’s load-failure words', async () => {
    const { pages, deps } = setup()
    for (const tab of ['events', 'courses', 'people'] as const) {
      deps.getBySlug.mockResolvedValueOnce(null)
      const missing = await pages[tab](USER, 'nope')
      expect(missing.status).toBe(404)
      expect(await missing.json()).toEqual({ error: { code: 'not_found', message: 'This organisation isn’t available.' } })
      deps.getBySlug.mockResolvedValueOnce(workspace({ closure: { closedAt: 'x' } as OrganizationWorkspace['closure'] }))
      expect((await pages[tab](USER, 'placeholder-shipping')).status).toBe(404)
      expect((await pages[tab](USER, 'x'.repeat(201))).status).toBe(404)
    }
    deps.listOrganizationEvents.mockRejectedValue(new Error('x'))
    deps.listPublishedCoursesForCompany.mockRejectedValue(new Error('x'))
    deps.listPeople.mockRejectedValue(new Error('x'))
    for (const [tab, what] of [['events', 'Events'], ['courses', 'Courses'], ['people', 'People']] as const) {
      const failed = await pages[tab](USER, 'placeholder-shipping')
      expect(failed.status).toBe(500)
      expect(await failed.json()).toEqual({ error: { code: 'server_error', message: `${what} could not be loaded right now. Reload the page to try again.` } })
    }
  })
})
