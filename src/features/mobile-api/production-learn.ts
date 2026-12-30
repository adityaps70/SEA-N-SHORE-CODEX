import { userCan } from '@/features/access/server'
import { courseAnnouncementRepository } from '@/features/learning/course-announcement-repository'
import { courseCommunityRepository } from '@/features/learning/course-community-repository'
import { coursePageRepository } from '@/features/learning/course-page-repository'
import { courseRatingRepository } from '@/features/learning/course-rating-repository'
import { enrollmentRepository } from '@/features/learning/enrollment-repository'
import { includedCourseOnWebsite } from '@/features/learning/company-training/included-course-website'
import { learnerCourseRepository } from '@/features/learning/learner-course-repository'
import { learnerHomeRepository } from '@/features/learning/learner-home-repository'
import { learnerProgressRepository } from '@/features/learning/learner-progress-repository'
import { courseVideoSource } from '@/features/learning/lesson-media-source'
import { marketplaceRepository } from '@/features/learning/marketplace-repository'
import { networkRepository } from '@/features/network/repository'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { getLearnersAlsoTook, getRecommendedCourses } from '@/features/ranking/course-suggestions'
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
  // Change B (owner, 30 Dec 2026): a course the member's organization gave them from its plan, not in the app.
  includedOnWebsite: (learnerId, slug) => includedCourseOnWebsite(learnerId, slug),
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
  // Parity F1–F3: the website's own reads and the discussion grant, each with the id of the member behind the token.
  getRecommendedCourses: (viewerId) => getRecommendedCourses(viewerId),
  getLearnersAlsoTook: (courseId, viewerId) => getLearnersAlsoTook(courseId, viewerId),
  getPublicReviews: (courseId) => courseRatingRepository.getPublicReviews(courseId),
  getReviewEligibility: (learnerId, courseId) => courseRatingRepository.getEligibility(learnerId, courseId),
  // The owner's 24 Dec rule: the network repository's read-only block lookup (either direction), as messaging uses it.
  // An id it returns no row for counts as blocked.
  blockedAmong: async (viewerId, profileIds) => {
    const access = await networkRepository.loadMessageAccess(viewerId, profileIds)
    return new Set(profileIds.filter((id) => access.get(id)?.blocked !== false))
  },
  getResumeCourse: (learnerId) => learnerHomeRepository.getResumeCourse(learnerId),
  listAnnouncements: (learnerId, courseId) => courseAnnouncementRepository.listForLearner(learnerId, courseId),
  getDiscussion: (courseId) => courseCommunityRepository.getDiscussion(courseId),
  openDiscussion: (learnerId, courseId) => courseCommunityRepository.openDiscussion(learnerId, courseId),
  // 25 Dec: "About the trainer" (the website's course page reads the same card), its other courses kept to those the
  // app shows (as search does), and the trainer's profile link only when the member may open that profile.
  getPublisherCard: (courseId) => coursePageRepository.getPublisherCard(courseId),
  coursesByIds: (ids) => marketplaceRepository.listPublishedCoursesByIds(ids),
  profileAvailable: async (user, slug) => Boolean(await profileQueriesFor(user).getAwsPublicProfileBySlug(slug)),
})
