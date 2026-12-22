import { jobsRepository } from '@/features/jobs/repository'
import { siteOrigin } from '@/lib/site-url'
import { createMobileJobs } from './jobs'

export const mobileJobs = createMobileJobs({ repository: jobsRepository, siteOrigin })
