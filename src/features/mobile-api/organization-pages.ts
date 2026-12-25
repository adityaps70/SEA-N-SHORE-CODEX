import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { CalendarEvent } from '@/features/events/calendar-types'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'
import { accessRoleLabel, requesterStatusLabel } from '@/features/organizations/access-request-labels'
import { organizationManageHref, organizationTagline } from '@/features/organizations/organization-page-profile'
import type { UserOrganizationMembershipSummary } from '@/features/organizations/repository'
import {
  COMPANY_ACCESS_REQUEST_ROLES,
  type CompanyAccessRequestRole,
  type CompanyAccessRequestStatus,
  type CompanyAccessRequestSummary,
  type CompanySearchResult,
  type UserOrganizationState,
} from '@/features/organizations/types'
import type { OrganizationCard, OrganizationPerson, OrganizationWorkspace } from '@/features/organizations/workspace-repository'
import { mobileEventFrom, type MobileEvent } from './events'
import { mobileError, mobileJson, readMobileJsonBody } from './http'
import { isAppCourse, mobileCourseSummary, type MobileCourseSummary, type MobileLearnDependencies } from './learn'

/**
 * Mobile app (API v1, Part E): the website's Organizations page (app/(app)/organizations/page.tsx), asking to join an
 * organisation and withdrawing the request, and an organisation page's Events, Courses and People tabs
 * (app/(public)/organizations/[slug]/signed-in-page.tsx). The same repository calls as the website, with the bearer
 * member's id; the website's server actions (organizations/actions.ts, access-request-actions.ts) find the member
 * from the cookie session and are never used here. Managing an organisation, registering one, claiming a page and
 * asking Sea N Shore to step in on a request stay on the website (the answers carry website links).
 *
 * GET    /organizations                                   { pages, application, requests, following, discover, links }
 * GET    /organizations?q=                                { query, results }  the website's "Find your organization"
 * POST   /organizations/:slug/access-request { role? }    201 { request }  no message: this path carries no free text
 * DELETE /organizations/:slug/access-requests/:requestId  { request }  status 'cancelled'
 * GET    /organizations/:slug/events                      { events }  upcoming, 30 at most
 * GET    /organizations/:slug/courses                     { courses, hiddenPaidCourses }  free recorded courses only
 * GET    /organizations/:slug/people                      { total, people }  60 at most; blocks either way and inactive accounts left out
 */

export type MobileAccessRequest = {
  id: string
  organization: { slug: string; name: string; verified: boolean }
  requestedRole: CompanyAccessRequestRole
  requestedRoleLabel: string
  status: CompanyAccessRequestStatus
  /** The website's chip: "Waiting for the organization", "With Sea N Shore", "Approved as {role}", "Not approved", "Withdrawn". */
  statusLabel: string
  requestedAt: string
  reviewedAt: string | null
  /** The reviewer's note, as the website shows it (not on a withdrawn request). */
  reviewerNote: string | null
  canWithdraw: boolean
}

export type MobileOrganizationPerson = {
  /** null for a member without a public profile address (the website shows the name without a link). */
  slug: string | null
  fullName: string
  headline: string | null
  avatarUrl: string | null
  /** The website's line: "Team · Owner", "Team · Administrator", "Team member", or null for people who list it. */
  roleLabel: string | null
}

type DiscoverCard = OrganizationCard & { reason?: string | null }

export type MobileOrganizationPagesDependencies = {
  getBySlug: (slug: string) => Promise<OrganizationWorkspace | null>
  getUserOrganizationState: (userId: string) => Promise<UserOrganizationState>
  listUserAccessRequests: (userId: string) => Promise<CompanyAccessRequestSummary[]>
  listUserOrganizations: (userId: string) => Promise<UserOrganizationMembershipSummary[]>
  listFollowedOrganizations: (followerId: string) => Promise<OrganizationWorkspace[]>
  listOrganizationCards: (companyIds: string[], viewerId: string) => Promise<OrganizationCard[]>
  countPendingForManager: (actorId: string) => Promise<Record<string, number>>
  /** The website's personalised Discover list (ranking/suggestions.ts getDiscoverOrganizationsForYouFor): null when switched off. */
  discoverForYou: (user: AwsVerifiedUser, limit: number) => Promise<DiscoverCard[] | null>
  /** The verified list the website falls back to (workspace-repository listDiscoverOrganizations). */
  discoverVerified: (viewerId: string, limit: number) => Promise<OrganizationCard[]>
  searchCompanies: (term: string) => Promise<CompanySearchResult[]>
  requestCompanyAccess: (userId: string, companyId: string, role: CompanyAccessRequestRole, message: string | null) => Promise<{ requestId: string }>
  withdrawAccessRequest: (userId: string, requestId: string) => Promise<{ companyId: string }>
  listOrganizationEvents: (viewerId: string, companyId: string, limit: number) => Promise<CalendarEvent[]>
  listPublishedCoursesForCompany: (companyId: string, limit: number) => Promise<MarketplaceCourse[]>
  listPeople: (companyId: string, viewerId: string, limit: number) => Promise<OrganizationPerson[]>
  countPeople: (companyId: string) => Promise<number>
  /** The website's media link for a logo or avatar (createMediaImageSrc). */
  sign: (path: string) => Promise<string>
  /** Course thumbnails, as the app's Learn tab signs them (production-learn.ts readUrl). */
  readUrl: MobileLearnDependencies['readUrl']
  /** Absolute URL of a path on the website. */
  webUrl: (path: string) => string
}

const UNAVAILABLE = 'This organisation isn’t available.'
const SEARCH_MAX = 100
const DISCOVER_LIMIT = 6
const TAB_LIMIT = 30
const PEOPLE_LIMIT = 60
const uuid = z.string().uuid()
const accessRequestBody = z.object({ role: z.enum(COMPANY_ACCESS_REQUEST_ROLES).optional() }).strict()

/** The website's words (features/organizations/actions.ts requestOrganizationAccess). */
const REQUEST_INVALID = 'Check the organization access request and try again.'
const REQUEST_NOT_FOUND = 'This organization could not be found. Search again and choose an existing organization.'
const REQUEST_CONFLICTS: Record<string, string> = {
  organization_access_request_exists: 'You already have a request waiting for this organization and role. You can follow it under "Your requests".',
  organization_membership_exists: 'You are already linked to this organization. Open it from "Your organizations".',
  organization_unclaimed: 'Nobody manages this organization page yet, so nobody could approve a request. If you own or manage it, claim the page instead.',
}
const REQUEST_FAILED = 'We could not submit the organization access request. Please try again.'
/** The website's words (features/organizations/access-request-messages.ts, access-request-actions.ts). */
const WITHDRAW_INVALID = 'This request link is invalid. Reload the page and try again.'
const WITHDRAW_NOT_FOUND = 'This request could not be found. It may have been withdrawn. Reload the page to see the latest requests.'
const WITHDRAW_NOT_PENDING = 'Only requests that are still waiting can be withdrawn. Reload the page to see the latest status.'
const WITHDRAW_FAILED = 'We could not save this change. Check your connection and try again.'

const loadFailed = (what: 'Events' | 'Courses' | 'People') => `${what} could not be loaded right now. Reload the page to try again.`

function errorCode(error: unknown) {
  return error instanceof Error ? error.message : ''
}

export function toMobileAccessRequest(request: CompanyAccessRequestSummary): MobileAccessRequest {
  return {
    id: request.id,
    organization: { slug: request.company.slug, name: request.company.name, verified: request.company.verified },
    requestedRole: request.requestedRole,
    requestedRoleLabel: accessRoleLabel(request.requestedRole),
    status: request.status,
    statusLabel: requesterStatusLabel(request),
    requestedAt: request.requestedAt,
    reviewedAt: request.reviewedAt,
    reviewerNote: request.status === 'cancelled' ? null : request.reviewerNote,
    canWithdraw: request.status === 'pending',
  }
}

/** The website's People tab line (features/organizations/components/organization-page-content.tsx). */
function personRoleLabel(role: OrganizationPerson['memberRole']) {
  if (!role) return null
  return role === 'owner' || role === 'administrator' ? `Team · ${accessRoleLabel(role)}` : 'Team member'
}

export function createMobileOrganizationPages(deps: MobileOrganizationPagesDependencies) {
  const signed = (path: string | null) => path ? deps.sign(path).catch(() => null) : Promise.resolve(null)

  /** A known, open organisation (a closed one is not found for anyone outside it, as on the website). */
  async function openWorkspace(slug: string): Promise<OrganizationWorkspace | null> {
    if (!slug || slug.length > 200) return null
    const workspace = await deps.getBySlug(slug)
    return workspace && !workspace.closure ? workspace : null
  }

  async function search(user: AwsVerifiedUser, raw: string) {
    const query = raw.trim().slice(0, SEARCH_MAX)
    // "Enter at least 2 characters to search." (the website searches from 2 characters).
    if (query.length < 2) return mobileJson({ query, results: [] })
    const [results, memberships, state, requests] = await Promise.all([
      deps.searchCompanies(query),
      deps.listUserOrganizations(user.id),
      deps.getUserOrganizationState(user.id),
      deps.listUserAccessRequests(user.id),
    ])
    const memberIds = new Set(memberships.map((organization) => organization.id))
    if (state.kind === 'application') memberIds.add(state.company.id)
    const pendingIds = new Set(requests.filter((request) => request.status === 'pending').map((request) => request.company.id))
    return mobileJson({
      query,
      results: results.map((organization) => ({
        slug: organization.slug,
        name: organization.name,
        type: organization.companyType,
        verified: organization.verified,
        unclaimed: organization.unclaimed === true,
        requestState: memberIds.has(organization.id) ? 'member' : pendingIds.has(organization.id) ? 'pending' : 'none',
      })),
    })
  }

  async function hub(user: AwsVerifiedUser) {
    const [state, requests, memberships, followed, pendingCounts, discover] = await Promise.all([
      deps.getUserOrganizationState(user.id),
      deps.listUserAccessRequests(user.id),
      deps.listUserOrganizations(user.id),
      deps.listFollowedOrganizations(user.id),
      deps.countPendingForManager(user.id),
      // Personalised when the website's suggestions switch is on; else the verified list; null when both fail.
      deps.discoverForYou(user, DISCOVER_LIMIT).catch(() => null)
        .then((personal): Promise<DiscoverCard[] | null> | DiscoverCard[] => personal ?? deps.discoverVerified(user.id, DISCOVER_LIMIT).catch(() => null)),
    ])
    const applicationInProgress = state.kind === 'application' && state.status !== 'approved'
      && !memberships.some((organization) => organization.id === state.company.id)
    const cards = await deps.listOrganizationCards(memberships.map((organization) => organization.id), user.id)
    const cardById = new Map(cards.map((card) => [card.id, card]))

    const pages = await Promise.all(memberships.flatMap((organization) => {
      const card = cardById.get(organization.id)
      // The website shows a page only when its card loads (an organisation closed since is left out).
      if (!card) return []
      return [signed(card.logoPath).then((logoUrl) => ({
        slug: organization.slug,
        name: organization.name,
        logoUrl,
        verified: organization.verified,
        roleLabel: accessRoleLabel(organization.role),
        waitingRequests: pendingCounts[organization.id] ?? 0,
        manageUrl: deps.webUrl(organizationManageHref(organization.slug)),
      }))]
    }))

    const editable = state.kind === 'application' && (state.status === 'changes_requested' || state.status === 'rejected')
    const application = applicationInProgress && state.kind === 'application' && state.status !== 'approved'
      ? {
          name: state.company.name,
          status: state.status,
          // The website shows Sea N Shore's note when it asks for changes, does not approve, or suspends.
          reviewNote: state.status === 'pending' ? null : state.adminReviewNote,
          url: deps.webUrl(editable ? '/organizations#update-application' : `/organizations/${state.company.slug}`),
        }
      : null

    const following = await Promise.all(followed.map(async (organization) => ({
      slug: organization.slug,
      name: organization.name,
      logoUrl: await signed(organization.logoPath),
      verified: organization.verified,
    })))

    const suggestions = discover === null ? null : await Promise.all(discover.map(async (organization) => ({
      slug: organization.slug,
      name: organization.name,
      logoUrl: await signed(organization.logoPath),
      tagline: organizationTagline(organization),
      type: organization.companyType || null,
      headquarters: organization.headquarters,
      verified: organization.verified,
      followers: organization.followerCount,
      following: organization.following,
      // The personalised list's one reason line (Round G, G5); the verified list has none.
      reason: organization.reason ?? null,
    })))

    return mobileJson({
      pages,
      application,
      requests: requests.map(toMobileAccessRequest),
      following,
      discover: suggestions,
      links: { register: deps.webUrl('/organizations?register=1#update-application') },
    })
  }

  return {
    /** GET /api/mobile/v1/organizations[?q=] */
    async hub(user: AwsVerifiedUser, request: Request) {
      const params = new URL(request.url).searchParams
      if (params.has('q')) return search(user, params.get('q') ?? '')
      return hub(user)
    },

    /** POST /api/mobile/v1/organizations/:slug/access-request { role? } */
    async requestAccess(user: AwsVerifiedUser, slug: string, request: Request) {
      let role: CompanyAccessRequestRole = 'member'
      const text = await request.clone().text().catch(() => '')
      if (text.trim()) {
        const body = await readMobileJsonBody(request)
        if (!body.ok) return body.response
        const parsed = accessRequestBody.safeParse(body.body)
        if (!parsed.success) return mobileError(400, 'invalid_request', REQUEST_INVALID)
        role = parsed.data.role ?? 'member'
      }
      const workspace = await openWorkspace(slug)
      if (!workspace) return mobileError(404, 'not_found', REQUEST_NOT_FOUND)
      let requestId: string
      try {
        // The website's optional message is left out: this path carries no free text.
        requestId = (await deps.requestCompanyAccess(user.id, workspace.id, role, null)).requestId
      } catch (error) {
        const code = errorCode(error)
        if (code === 'organization_company_not_found') return mobileError(404, 'not_found', REQUEST_NOT_FOUND)
        const conflict = REQUEST_CONFLICTS[code]
        if (conflict) return mobileError(409, 'conflict', conflict)
        return mobileError(500, 'server_error', REQUEST_FAILED)
      }
      const saved = (await deps.listUserAccessRequests(user.id).catch((): CompanyAccessRequestSummary[] => []))
        .find((entry) => entry.id === requestId)
      const summary: CompanyAccessRequestSummary = saved ?? {
        id: requestId,
        status: 'pending',
        requestedRole: role,
        grantedRole: null,
        requestType: role === 'member' ? 'join_company' : role === 'recruiter' || role === 'administrator' ? 'recruiter_access' : 'role_access',
        message: null,
        requestedAt: new Date().toISOString(),
        reviewedAt: null,
        reviewerNote: null,
        decidedVia: null,
        escalatedAt: null,
        escalationNote: null,
        company: { id: workspace.id, slug: workspace.slug, name: workspace.name, verified: workspace.verified },
      }
      return mobileJson({ request: toMobileAccessRequest(summary) }, { status: 201 })
    },

    /** DELETE /api/mobile/v1/organizations/:slug/access-requests/:requestId */
    async withdrawRequest(user: AwsVerifiedUser, slug: string, requestId: string) {
      if (!uuid.safeParse(requestId).success) return mobileError(400, 'invalid_request', WITHDRAW_INVALID)
      // The repository refuses any request that is not the member's own pending one in one answer; looking it up
      // first tells "not found" from "already decided", as the website's list does.
      const own = (await deps.listUserAccessRequests(user.id)).find((entry) => entry.id === requestId && entry.company.slug === slug)
      if (!own) return mobileError(404, 'not_found', WITHDRAW_NOT_FOUND)
      if (own.status !== 'pending') return mobileError(409, 'conflict', WITHDRAW_NOT_PENDING)
      try {
        await deps.withdrawAccessRequest(user.id, requestId)
      } catch (error) {
        if (errorCode(error) === 'company_access_request_not_withdrawable') return mobileError(409, 'conflict', WITHDRAW_NOT_PENDING)
        return mobileError(500, 'server_error', WITHDRAW_FAILED)
      }
      const saved = (await deps.listUserAccessRequests(user.id).catch((): CompanyAccessRequestSummary[] => []))
        .find((entry) => entry.id === requestId)
      return mobileJson({ request: toMobileAccessRequest(saved ?? { ...own, status: 'cancelled', reviewedAt: new Date().toISOString() }) })
    },

    /** GET /api/mobile/v1/organizations/:slug/events */
    async events(user: AwsVerifiedUser, slug: string) {
      const workspace = await openWorkspace(slug)
      if (!workspace) return mobileError(404, 'not_found', UNAVAILABLE)
      let events: CalendarEvent[]
      try {
        events = await deps.listOrganizationEvents(user.id, workspace.id, TAB_LIMIT)
      } catch {
        return mobileError(500, 'server_error', loadFailed('Events'))
      }
      return mobileJson({ events: events.map((event): MobileEvent => mobileEventFrom(event, deps.webUrl)) })
    },

    /** GET /api/mobile/v1/organizations/:slug/courses */
    async courses(_user: AwsVerifiedUser, slug: string) {
      const workspace = await openWorkspace(slug)
      if (!workspace) return mobileError(404, 'not_found', UNAVAILABLE)
      let published: MarketplaceCourse[]
      try {
        published = await deps.listPublishedCoursesForCompany(workspace.id, TAB_LIMIT)
      } catch {
        return mobileError(500, 'server_error', loadFailed('Courses'))
      }
      // Free recorded courses only, as everywhere in the app; the rest open on the website.
      const inApp = published.filter(isAppCourse)
      return mobileJson({
        courses: await Promise.all(inApp.map((course): Promise<MobileCourseSummary> => mobileCourseSummary(course, deps.readUrl))),
        hiddenPaidCourses: inApp.length < published.length,
      })
    },

    /** GET /api/mobile/v1/organizations/:slug/people */
    async people(user: AwsVerifiedUser, slug: string) {
      const workspace = await openWorkspace(slug)
      if (!workspace) return mobileError(404, 'not_found', UNAVAILABLE)
      let listed: OrganizationPerson[]
      let total: number | null
      try {
        // listPeople leaves out inactive accounts and members blocked either way, for this viewer.
        ;[listed, total] = await Promise.all([
          deps.listPeople(workspace.id, user.id, PEOPLE_LIMIT),
          deps.countPeople(workspace.id).catch(() => null),
        ])
      } catch {
        return mobileError(500, 'server_error', loadFailed('People'))
      }
      return mobileJson({
        // The website's "People (n)" count; when it cannot be read the website shows no number, the app the list's length.
        total: total ?? listed.length,
        people: await Promise.all(listed.map(async (person): Promise<MobileOrganizationPerson> => ({
          slug: person.slug,
          fullName: person.fullName,
          headline: person.headline,
          avatarUrl: await signed(person.avatarPath),
          roleLabel: personRoleLabel(person.memberRole),
        }))),
      })
    },
  }
}
