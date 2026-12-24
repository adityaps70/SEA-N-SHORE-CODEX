import { learnerCourseRepository } from '@/features/learning/learner-course-repository'
import { sessionRepository } from '@/features/learning/sessions/session-repository'
import { createMediaReadUrl } from '@/lib/aws/storage'
import { createMobileLiveSessions } from './live-sessions'

/** Bearer-bound: every repository call takes the id of the member behind the app's token (never the cookie session). */
export const mobileLiveSessions = createMobileLiveSessions({
  upcomingForLearner: (learnerId) => sessionRepository.upcomingForLearner(learnerId, 20),
  getLearnerCourse: (learnerId, slug) => learnerCourseRepository.getLearnerCourse(learnerId, slug),
  listForLearner: (learnerId, courseId) => sessionRepository.listForLearner(learnerId, courseId),
  getForViewer: (viewer, sessionId) => sessionRepository.getForViewer(viewer, sessionId),
  recordJoin: (learnerId, enrollmentId, sessionId) => sessionRepository.recordJoin(learnerId, enrollmentId, sessionId),
  readUrl: (storagePath) => createMediaReadUrl(storagePath),
})
