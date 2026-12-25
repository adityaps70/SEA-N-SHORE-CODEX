import { jobsRepository } from '@/features/jobs/repository'
import { getRelationshipStateFor } from '@/features/network/queries'
import { siteOrigin } from '@/lib/site-url'
import { createMobileMyJobs } from './my-jobs'

export const mobileMyJobs = createMobileMyJobs({
  repository: jobsRepository,
  siteOrigin,
  // The member behind the bearer token (getRelationshipStateFor, not the cookie-bound getRelationshipState).
  isConnected: async (user, profileId) => (await getRelationshipStateFor(user, profileId)).connection.kind === 'connected',
})
