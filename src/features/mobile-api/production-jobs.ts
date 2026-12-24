import { jobsRepository } from '@/features/jobs/repository'
import { rankingSwitches } from '@/features/ranking/switches'
import { ensureRoleCatalog } from '@/features/roles/catalog-runtime'
import { siteOrigin } from '@/lib/site-url'
import { createMobileJobs } from './jobs'

export const mobileJobs = createMobileJobs({
  repository: jobsRepository,
  siteOrigin,
  matchingV2: (profileId) => rankingSwitches.isEnabled('jobs', profileId),
  ensureRoleCatalog,
})
