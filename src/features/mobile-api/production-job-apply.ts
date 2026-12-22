import { userCan } from '@/features/access/server'
import { createPendingJobApplicationCvUpload, removeJobApplicationCv, verifyPendingJobApplicationCv } from '@/features/jobs/application-media'
import { evaluateApplyGate } from '@/features/jobs/apply-gate'
import { scoreJobMatch } from '@/features/jobs/matching'
import { jobsRepository } from '@/features/jobs/repository'
import { getAwsOwnProfileFor } from '@/features/profiles/aws-queries'
import { incrementRankingMetric } from '@/features/signals/repository'
import { createMobileJobApply } from './job-apply'

export const mobileJobApply = createMobileJobApply({
  canApplyAtAll: (profileId) => userCan(profileId, 'job.apply'),
  isMemberReady: (profileId) => jobsRepository.isMemberReady(profileId),
  getPublishedJob: (jobId) => jobsRepository.getPublishedJob(jobId),
  isAcceptingApplications: (jobId) => jobsRepository.isAcceptingApplications(jobId),
  hasApplied: (jobId, profileId) => jobsRepository.hasApplied(jobId, profileId),
  // The website's applyGateFor (features/jobs/actions.ts): the same match the member sees.
  gate: async (job, profileId) => {
    const profile = await jobsRepository.getCandidateProfile(profileId)
    return evaluateApplyGate(job, profile ? scoreJobMatch(job, profile) : null)
  },
  ownProfile: getAwsOwnProfileFor,
  createCvUpload: createPendingJobApplicationCvUpload,
  verifyCv: verifyPendingJobApplicationCv,
  removeCv: removeJobApplicationCv,
  createApplication: (jobId, profileId, cv, coverNote, source) => jobsRepository.createApplication(jobId, profileId, cv, coverNote, source),
  metric: (name) => incrementRankingMetric(name),
})
