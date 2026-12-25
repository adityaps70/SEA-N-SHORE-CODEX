import { createAssignmentAttachmentDownloadUrl, createPendingAssignmentUpload, verifyAssignmentUpload } from '@/features/learning/assignment-attachments'
import { courseRatingRepository } from '@/features/learning/course-rating-repository'
import { learnerAssignmentRepository } from '@/features/learning/learner-assignment-repository'
import { learnerCourseRepository } from '@/features/learning/learner-course-repository'
import { learnerQuizRepository } from '@/features/learning/learner-quiz-repository'
import { marketplaceRepository } from '@/features/learning/marketplace-repository'
import { createMobileLearnWork } from './learn-work'

type SubmissionUuid = `${string}-${string}-${string}-${string}-${string}`

/** Bearer-bound: every repository call takes the id of the member behind the app's token (never the cookie session). */
export const mobileLearnWork = createMobileLearnWork({
  getPublishedCourseBySlug: (slug) => marketplaceRepository.getPublishedCourseBySlug(slug),
  getQuiz: (learnerId, slug, lessonId) => learnerQuizRepository.getQuizForLearner(learnerId, slug, lessonId),
  startQuiz: (learnerId, slug, lessonId) => learnerQuizRepository.startQuizAttempt(learnerId, slug, lessonId),
  saveQuizAnswers: (learnerId, slug, lessonId, sessionId, answers) => learnerQuizRepository.saveQuizAnswers(learnerId, slug, lessonId, sessionId, answers),
  submitQuiz: (learnerId, slug, lessonId, answers, submissionKey, sessionId) => (
    sessionId
      ? learnerQuizRepository.submitQuizAttempt(learnerId, slug, lessonId, answers, submissionKey as SubmissionUuid, sessionId)
      : learnerQuizRepository.submitQuizAttempt(learnerId, slug, lessonId, answers, submissionKey as SubmissionUuid)
  ),
  getAssignment: (learnerId, slug, lessonId) => learnerAssignmentRepository.getState(learnerId, slug, lessonId),
  getLearnerCourse: (learnerId, slug) => learnerCourseRepository.getLearnerCourse(learnerId, slug),
  getSubmissionTarget: (learnerId, slug, lessonId) => learnerAssignmentRepository.getSubmissionTarget(learnerId, slug, lessonId),
  createUpload: (input) => createPendingAssignmentUpload(input),
  verifyUpload: (input) => verifyAssignmentUpload(input),
  submitAssignment: (learnerId, slug, lessonId, submission) => learnerAssignmentRepository.submit(learnerId, slug, lessonId, submission),
  getAttachment: (viewerId, attachmentId) => learnerAssignmentRepository.getAttachmentForViewer(viewerId, attachmentId),
  attachmentUrl: (attachment) => createAssignmentAttachmentDownloadUrl(attachment),
  // Parity F2: the website's rating write, for the member behind the token.
  saveReview: (learnerId, courseId, input) => courseRatingRepository.saveReview(learnerId, courseId, input),
})
