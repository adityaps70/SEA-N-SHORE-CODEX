import { jobsRepository } from '@/features/jobs/repository'
import { siteOrigin } from '@/lib/site-url'
import { createMobileMyJobs } from './my-jobs'

export const mobileMyJobs = createMobileMyJobs({ repository: jobsRepository, siteOrigin })
