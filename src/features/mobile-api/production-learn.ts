import { userCan } from '@/features/access/server'
import { enrollmentRepository } from '@/features/learning/enrollment-repository'
import { learnerCourseRepository } from '@/features/learning/learner-course-repository'
import { learnerProgressRepository } from '@/features/learning/learner-progress-repository'
import { courseVideoSource } from '@/features/learning/lesson-media-source'
import { marketplaceRepository } from '@/features/learning/marketplace-repository'
import { createMediaReadUrl } from '@/lib/aws/storage'
import { cdnImageSrc } from '@/lib/media-cdn/media-cdn'
import { siteOrigin } from '@/lib/site-url'
import { createMobileLearn } from './learn'

export const mobileLearn = createMobileLearn({
  listPublishedCourses: (filters) => marketplaceRepository.listPublishedCourses(filters),
  getPublishedCourseBySlug: (slug) => marketplaceRepository.getPublishedCourseBySlug(slug),
  getOverview: (courseId) => marketplaceRepository.getPublishedCourseOverview(courseId),
  listEnrollments: (learnerId) => enrollmentRepository.listLearnerEnrollments(learnerId),
  getLearnerCourse: (learnerId, slug) => learnerCourseRepository.getLearnerCourse(learnerId, slug),
  canEnroll: (profileId) => userCan(profileId, 'course.enroll'),
  enrollFree: (profileId, courseId) => enrollmentRepository.enrollFreeCourse(profileId, courseId, null),
  completeLesson: (learnerId, slug, lessonId) => learnerProgressRepository.completeLesson(learnerId, slug, lessonId),
  savePosition: (learnerId, slug, lessonId, position, duration, watched) => (
    learnerProgressRepository.savePlaybackPosition(learnerId, slug, lessonId, position, duration, watched)
  ),
  videoSource: courseVideoSource,
  // As the website's course player: images from their CDN size when the media CDN is configured, else a signed URL.
  readUrl: async (path, imageWidth) => (imageWidth ? cdnImageSrc(path, imageWidth) : null) ?? createMediaReadUrl(path),
  siteOrigin,
})
