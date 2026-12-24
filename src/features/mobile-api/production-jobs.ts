import { jobsQueriesFor } from '@/features/jobs/queries'
import { jobsRepository } from '@/features/jobs/repository'
import { rankingSwitches } from '@/features/ranking/switches'
import { ensureRoleCatalog } from '@/features/roles/catalog-runtime'
import { incrementRankingMetric, signalsRepository } from '@/features/signals/repository'
import { siteOrigin } from '@/lib/site-url'
import { createMobileJobs } from './jobs'

/**
 * Bearer-bound: the Jobs list is the website's own read for the member behind the token (jobsQueriesFor(user), never
 * the cookie-bound getJobsDiscovery), and "Not interested" is the plain signals repository the website's server action
 * (features/signals/actions.ts) calls, with the member's id.
 */
export const mobileJobs = createMobileJobs({
  repository: jobsRepository,
  siteOrigin,
  matchingV2: (profileId) => rankingSwitches.isEnabled('jobs', profileId),
  ensureRoleCatalog,
  discover: (user, params) => jobsQueriesFor(user).getJobsDiscovery(params),
  dismissJob: (viewerId, jobId) => signalsRepository.dismissSuggestion(viewerId, 'job', jobId),
  undoDismissJob: (viewerId, jobId) => signalsRepository.undoDismissSuggestion(viewerId, 'job', jobId),
  countNotInterested: () => { void incrementRankingMetric('jobs.not_interested') },
})
