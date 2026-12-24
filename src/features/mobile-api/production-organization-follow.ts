import { accessRepository } from '@/features/access/repository'
import { organizationWorkspaceRepository } from '@/features/organizations/workspace-repository'
import { createMobileOrganizationFollow } from './organization-follow'

export const mobileOrganizationFollow = createMobileOrganizationFollow({
  getBySlug: (slug) => organizationWorkspaceRepository.getBySlug(slug),
  accountActive: async (profileId) => (await accessRepository.getAccessContext(profileId)).accountActive,
  getFollowState: (companyId, viewerId) => organizationWorkspaceRepository.getFollowState(companyId, viewerId),
  follow: (followerId, companyId) => organizationWorkspaceRepository.followOrganization(followerId, companyId),
  unfollow: (followerId, companyId) => organizationWorkspaceRepository.unfollowOrganization(followerId, companyId),
})
