import { hashtagRepository } from '@/features/hashtags/repository'
import { jobsRepository } from '@/features/jobs/repository'
import { marketplaceRepository } from '@/features/learning/marketplace-repository'
import { getNetworkProfilesByIdsFor } from '@/features/network/queries'
import { organizationRepository } from '@/features/organizations/repository'
import { organizationWorkspaceRepository } from '@/features/organizations/workspace-repository'
import { searchService } from '@/features/search/search-service'
import { createMediaImageSrc } from '@/lib/images/media-image-src'
import { siteOrigin } from '@/lib/site-url'
import { createMobileOrganizations } from './organizations'
import { createMobileSearch } from './search'

export const mobileSearch = createMobileSearch({
  page: searchService.page,
  sign: createMediaImageSrc,
  people: getNetworkProfilesByIdsFor,
  coursesByIds: (ids) => marketplaceRepository.listPublishedCoursesByIds(ids),
  searchHashtags: (query, limit) => hashtagRepository.searchHashtags(query, limit),
})

export const mobileOrganizations = createMobileOrganizations({
  getBySlug: organizationWorkspaceRepository.getBySlug,
  countFollowers: organizationWorkspaceRepository.countFollowers,
  listJobs: jobsRepository.listPublishedJobsForCompany,
  // The member's own organisations, requests and application, by the bearer member's id (as the website's page reads them).
  listUserOrganizations: (userId) => organizationRepository.listUserOrganizations(userId),
  listUserAccessRequests: (userId) => organizationRepository.listUserAccessRequests(userId),
  getUserOrganizationState: (userId) => organizationRepository.getUserOrganizationState(userId),
  sign: createMediaImageSrc,
  siteOrigin,
})
