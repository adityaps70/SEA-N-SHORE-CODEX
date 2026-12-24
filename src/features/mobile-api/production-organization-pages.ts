import { calendarEventRepository } from '@/features/events/calendar-repository'
import { marketplaceRepository } from '@/features/learning/marketplace-repository'
import { organizationAccessRequestRepository } from '@/features/organizations/access-request-repository'
import { organizationRepository } from '@/features/organizations/repository'
import { organizationWorkspaceRepository } from '@/features/organizations/workspace-repository'
import { getDiscoverOrganizationsForYouFor } from '@/features/ranking/suggestions'
import { createMediaReadUrl } from '@/lib/aws/storage'
import { createMediaImageSrc } from '@/lib/images/media-image-src'
import { cdnImageSrc } from '@/lib/media-cdn/media-cdn'
import { siteUrlFor } from '@/lib/site-url'
import { createMobileOrganizationPages } from './organization-pages'

/**
 * Bearer-bound: every repository call takes the member behind the token (or their id). The website's server actions
 * (organizations/actions.ts requestOrganizationAccess, access-request-actions.ts withdrawOrganizationAccessRequest)
 * and the cookie-bound getDiscoverOrganizationsForYou are not imported: the repositories they call are used directly.
 */
export const mobileOrganizationPages = createMobileOrganizationPages({
  getBySlug: (slug) => organizationWorkspaceRepository.getBySlug(slug),
  getUserOrganizationState: (userId) => organizationRepository.getUserOrganizationState(userId),
  listUserAccessRequests: (userId) => organizationRepository.listUserAccessRequests(userId),
  listUserOrganizations: (userId) => organizationRepository.listUserOrganizations(userId),
  listFollowedOrganizations: (followerId) => organizationWorkspaceRepository.listFollowedOrganizations(followerId),
  listOrganizationCards: (companyIds, viewerId) => organizationWorkspaceRepository.listOrganizationCards(companyIds, viewerId),
  countPendingForManager: (actorId) => organizationAccessRequestRepository.countPendingForManager(actorId),
  discoverForYou: (user, limit) => getDiscoverOrganizationsForYouFor(user, limit),
  discoverVerified: (viewerId, limit) => organizationWorkspaceRepository.listDiscoverOrganizations(viewerId, limit),
  searchCompanies: (term) => organizationRepository.searchCompanies(term),
  requestCompanyAccess: (userId, companyId, role, message) => organizationRepository.requestCompanyAccess(userId, companyId, role, message),
  withdrawAccessRequest: (userId, requestId) => organizationAccessRequestRepository.withdraw(userId, requestId),
  listOrganizationEvents: (viewerId, companyId, limit) => calendarEventRepository.listOrganizationEvents(viewerId, companyId, limit),
  listPublishedCoursesForCompany: (companyId, limit) => marketplaceRepository.listPublishedCoursesForCompany(companyId, limit),
  listPeople: (companyId, viewerId, limit) => organizationWorkspaceRepository.listPeople(companyId, viewerId, limit),
  countPeople: (companyId) => organizationWorkspaceRepository.countPeople(companyId),
  sign: createMediaImageSrc,
  // As the app's Learn tab (production-learn.ts): thumbnails from their CDN size when configured, else a signed URL.
  readUrl: async (path, imageWidth) => (imageWidth ? cdnImageSrc(path, imageWidth) : null) ?? createMediaReadUrl(path),
  webUrl: (path) => siteUrlFor(path).toString(),
})
