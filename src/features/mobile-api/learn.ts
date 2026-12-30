import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { articlePlainText, sanitizeArticleHtml, ARTICLE_IMAGE_PATH_ATTRIBUTE } from '@/features/learning/article-html'
import { isIncidentInvestigation, PUBLIC_COURSE_CATEGORIES } from '@/features/learning/course-categories'
import type { CourseAnnouncement } from '@/features/learning/course-announcement-repository'
import type { CourseDiscussion } from '@/features/learning/course-community-repository'
import type { CoursePublisherCard } from '@/features/learning/course-page-repository'
import { isPaidCourse } from '@/features/learning/course-pricing'
import type { CourseReviewEligibility, PublicCourseReviews } from '@/features/learning/course-rating-repository'
import type { LearnerCourseEnrollment } from '@/features/learning/enrollment-repository'
import type { LearnerCourse, LearnerLesson } from '@/features/learning/learner-course-repository'
import type { ResumeCourse } from '@/features/learning/learner-home-repository'
import { lessonTypeLabel } from '@/features/learning/lesson-type-labels'
import type { LessonMediaSource } from '@/features/learning/lesson-media-source'
import type { MarketplaceCourse, PublishedCourseOverview } from '@/features/learning/marketplace-repository'
import { curriculumLessons } from '@/features/learning/next-lesson'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): Learn, free courses only. The app never shows a price, a paid course or a way to buy one
 * (store rules: payments stay on the website). Recorded courses only: live and hybrid courses need a batch and
 * sessions, which stay on the website for now.
 *
 * GET  /learn/courses[?q=&category=]   { courses, myCourses, categories, recommended, resume }   incidents are never in
 *                                       these lists (26 Dec): GET /learn/incidents (incidents.ts) lists them
 * GET  /learn/courses/:slug             { course: MobileCourse }   overview, curriculum, the member's progress, and (25 Dec)
 *                                       "About the trainer" with the trainer's other free courses
 * GET  /learn/courses/:slug/reviews     { averageRating, reviewCount, reviews, eligibility }   (parity F2)
 * GET  /learn/courses/:slug/announcements { announcements }                                  (parity F3)
 * POST /learn/courses/:slug/discussion  { community: { slug } }    "Ask the trainer / Discuss" (parity F3)
 * POST /learn/courses/:slug/enroll      { enrolled: true }         the website's free enrolment
 * GET  /learn/courses/:slug/lessons/:id { lesson: MobileLesson }   what the app shows for one lesson
 * POST /learn/progress { slug, lessonId, action: 'complete' | 'position', ... }
 *
 * Private training (owner, 30 Dec 2026): a course the member's organization gave them from its plan that is not in the
 * app answers the course, lesson and progress routes with the same 404, the message "Open this course on the website"
 * and two added fields, openOnWebsite: true and url (the course page on the website).
 *
 * Every access rule is the website's own: the learner course (getLearnerCourse) decides which lessons are open
 * (release, drip, prerequisites, access end), lesson media is signed only for an open lesson, and a lesson is
 * completed by hand only when its rule is manual or view (SCORM stays on the website; quizzes and assignments: learn-work.ts).
 */

export type MobileCourseSummary = {
  id: string
  slug: string
  title: string
  subtitle: string | null
  category: string
  level: 'beginner' | 'intermediate' | 'advanced' | 'all_levels'
  language: string
  publisherName: string
  /** Absolute and short-lived, or null. */
  thumbnailUrl: string | null
  certificate: boolean
}

export type MobileMyCourse = MobileCourseSummary & {
  status: 'active' | 'completed'
  completedLessons: number
  totalLessons: number
  progressPercent: number
  /** Parity F3: My learning's filter ("In progress" / "Completed"); archived courses are not in the app's list. */
  group: 'in_progress' | 'completed'
}

/** Parity F1: "Recommended for you" (the website's reason line, e.g. "Popular with members in your rank"). */
export type MobileRecommendedCourse = MobileCourseSummary & { reason: string | null }

/** Parity F3: My learning's "Pick up where you left off" card. */
export type MobileResumeCourse = {
  slug: string
  title: string
  kind: 'next' | 'all_done' | 'waiting'
  lesson: { id: string; title: string; typeLabel: string } | null
  position: number | null
  total: number | null
  opensAt: string | null
}

export type MobileLessonType = 'video' | 'audio' | 'article' | 'image' | 'file' | 'link' | 'website'

export type MobileCurriculumLesson = {
  id: string
  title: string
  /** The website's name for the material ("Video", "Quiz"…). */
  typeLabel: string
  /** How the app shows it; 'website' opens the lesson on the website. */
  type: MobileLessonType
  durationSeconds: number | null
  completed: boolean
  available: boolean
  lockMessage: string | null
}

export type MobileCourse = MobileCourseSummary & {
  description: string
  learningOutcomes: string[]
  requirements: string[]
  targetAudience: string[]
  lessonCount: number
  durationSeconds: number
  learnerCount: number
  /** The course outline everyone sees; the member's own curriculum (with progress) is `curriculum` once enrolled. */
  outline: { title: string; lessonCount: number }[]
  enrollment: null | { status: 'active' | 'completed'; completedLessons: number; totalLessons: number; progressPercent: number; accessEnded: boolean }
  curriculum: { id: string; title: string; lessons: MobileCurriculumLesson[] }[]
  /** The course's page on the website (certificates, discussions). */
  url: string
  /** Parity F1: the trailer, signed as the website's course page signs it; null without one. */
  trailer: { url: string; hlsUrl: string | null; expiresAt: string | null } | null
  /** Parity F1: who publishes it ("Verified organization" / "Verified trainer"); null without a public page. */
  publisher: { kind: 'organization' | 'trainer'; slug: string; name: string; label: string } | null
  /** Parity F1: "Learners also took" (courses the app shows only); null while course suggestions are off. */
  alsoTook: MobileCourseSummary[] | null
  /** Parity F1: the average of approved reviews; null with none. */
  rating: { average: number; count: number } | null
  /** Parity F3: the course's discussion community ("Ask the trainer / Discuss"), for enrolled members only. */
  discussion: { name: string } | null
  /** 25 Dec: the course page's "About the trainer" (courses by a trainer only; null for an organization's courses). */
  aboutTrainer: MobileAboutTrainer | null
}

/**
 * 25 Dec: the website's "About the trainer" card (features/learning/components/course-publisher-card.tsx, read by
 * coursePageRepository.getPublisherCard): the name on the trainer's approved application, short bio and profile photo,
 * and "More courses by {name}", here only the free recorded courses the app shows (of the website's three), never a
 * paid one. No price, purchase or website link.
 */
export type MobileAboutTrainer = {
  name: string
  /** Opens GET /profiles/:slug ("View trainer profile"); null when the member can't open that profile (no page, a block either way, or the account is suspended): show the name without a link. */
  slug: string | null
  bio: string | null
  photoUrl: string | null
  label: 'Verified trainer'
  otherCourses: MobileCourseSummary[]
}

export type MobileCourseReview = {
  id: string
  rating: number
  body: string
  reviewedAt: string
  /** The website links the name to the profile when it has a slug. */
  reviewer: { slug: string | null; name: string }
  reply: { body: string; repliedAt: string } | null
}

export type ArticleBlock =
  | { kind: 'heading' | 'paragraph' | 'item' | 'quote' | 'code'; text: string }
  | { kind: 'image'; url: string; alt: string | null }

export type MobileLesson = {
  id: string
  title: string
  typeLabel: string
  completed: boolean
  /** manual: the app shows "Mark as complete"; view: completed on opening; media: from playback; website: there. */
  completion: 'manual' | 'view' | 'media' | 'website'
  /** The lesson on the website. */
  url: string
  /**
   * Batch 8: a quiz or an assignment the app answers natively (GET …/quiz or …/assignment, POST /learn/answers).
   * `content` stays { type: 'website' } for these, for app versions that open them on the website.
   */
  task: 'quiz' | 'assignment' | null
  content:
    | { type: 'video' | 'audio'; url: string; hlsUrl: string | null; expiresAt: string | null; resumeAt: number; watermark: string | null }
    | { type: 'article'; blocks: ArticleBlock[] }
    | { type: 'image'; url: string }
    | { type: 'file'; url: string; downloadable: boolean }
    | { type: 'link'; url: string }
    | { type: 'website'; reason: string }
}

export type MobileLearnDependencies = {
  listPublishedCourses: (filters: { search?: string | null; category?: string | null }) => Promise<MarketplaceCourse[]>
  getPublishedCourseBySlug: (slug: string) => Promise<MarketplaceCourse | null>
  getOverview: (courseId: string) => Promise<PublishedCourseOverview>
  listEnrollments: (learnerId: string) => Promise<LearnerCourseEnrollment[]>
  getLearnerCourse: (learnerId: string, slug: string) => Promise<LearnerCourse | null>
  /**
   * Private training (owner, 30 Dec 2026), change B: true when the member holds an open free seat from their
   * organization's plan for this course. Such a course that is not in the app (paid, live, archived) answers
   * "Open this course on the website" instead of "not available in the app". Optional: left out, nothing changes.
   */
  includedOnWebsite?: (learnerId: string, slug: string) => Promise<boolean>
  canEnroll: (profileId: string) => Promise<boolean>
  enrollFree: (profileId: string, courseId: string) => Promise<{ enrollmentId: string; alreadyEnrolled: boolean }>
  completeLesson: (learnerId: string, slug: string, lessonId: string) => Promise<{ progressPercent: number; enrollmentCompleted: boolean }>
  savePosition: (learnerId: string, slug: string, lessonId: string, position: number, duration?: number, watched?: number) => Promise<{ completed?: boolean }>
  /** A signed lesson video or audio source, or a course trailer (the website's courseVideoSource). */
  videoSource: (assetPath: string, use: 'lesson' | 'audio' | 'trailer') => Promise<LessonMediaSource>
  /** The website's "Recommended for you" (null while course suggestions are off for this member). */
  getRecommendedCourses: (viewerId: string) => Promise<{ course: MarketplaceCourse; reason: string | null }[] | null>
  /** The website's "Learners also took" (null while course suggestions are off for this member). */
  getLearnersAlsoTook: (courseId: string, viewerId: string) => Promise<MarketplaceCourse[] | null>
  getPublicReviews: (courseId: string) => Promise<PublicCourseReviews>
  getReviewEligibility: (learnerId: string, courseId: string) => Promise<CourseReviewEligibility>
  /**
   * The owner's 24 Dec rule: of these profile ids, the ones a block stands between with the viewer (either direction).
   * An id the lookup could not check counts as blocked.
   */
  blockedAmong: (viewerId: string, profileIds: string[]) => Promise<Set<string>>
  getResumeCourse: (learnerId: string) => Promise<ResumeCourse | null>
  /** Null when the member may not see the course's announcements (not enrolled). */
  listAnnouncements: (learnerId: string, courseId: string) => Promise<CourseAnnouncement[] | null>
  getDiscussion: (courseId: string) => Promise<CourseDiscussion | null>
  openDiscussion: (learnerId: string, courseId: string) => Promise<{ slug: string; granted: boolean }>
  /** A signed read URL for a course file, image or thumbnail. */
  readUrl: (storagePath: string, imageWidth?: number) => Promise<string | null>
  /** 25 Dec: the course page's trainer or organization card (coursePageRepository.getPublisherCard). */
  getPublisherCard?: (courseId: string) => Promise<CoursePublisherCard | null>
  /** 25 Dec: published courses by id, to keep the card's other courses to those the app shows (listPublishedCoursesByIds). */
  coursesByIds?: (ids: string[]) => Promise<MarketplaceCourse[]>
  /** 25 Dec: whether the member may open this profile (the website's /people/[slug] read for the member behind the token). */
  profileAvailable?: (user: AwsVerifiedUser, slug: string) => Promise<boolean>
  siteOrigin: () => string
  now?: () => Date
}

const QUERY_MAX = 120
const CATEGORY_MAX = 80
/** The website's words when "Ask the trainer / Discuss" cannot open (course-community-actions.ts). */
const DISCUSSION_ERRORS: Record<string, { status: 403 | 404; message: string }> = {
  discussion_not_enrolled: { status: 403, message: 'The course discussion is for learners enrolled in this course.' },
  discussion_unavailable: { status: 404, message: 'This course doesn’t have a discussion community at the moment.' },
  discussion_removed: { status: 403, message: 'A community admin removed you from this course’s community, so it can’t add you back. Contact the trainer if you think this is a mistake.' },
}
const slugSchema = z.string().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const uuid = z.string().uuid()
const NOT_IN_APP = 'This course isn’t available in the app.'
/** Change B (owner, 30 Dec 2026): a course an organization gave its staff that is not in the app. */
export const OPEN_ON_WEBSITE = 'Open this course on the website'
const NOT_ENROLLED = 'Start this course to open its lessons.'
const progressBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('complete'), slug: slugSchema, lessonId: uuid }).strict(),
  z.object({
    action: z.literal('position'), slug: slugSchema, lessonId: uuid,
    positionSeconds: z.number().int().nonnegative(),
    durationSeconds: z.number().positive().max(24 * 60 * 60).optional(),
    watchedSeconds: z.number().int().nonnegative().optional(),
  }).strict(),
])

/** Free and recorded: what the app may show. */
/**
 * A course the app lists (course lists, suggestions, "Learners also took", the trainer's other courses). Incidents
 * (26 Dec) are never listed as courses: GET /learn/incidents lists them. Their detail, lesson and quiz routes still
 * work (isAppCourse), which the app's incident screen uses for the quiz.
 */
export function isListedAppCourse(course: MarketplaceCourse) {
  return isAppCourse(course) && !isIncidentInvestigation(course)
}

export function isAppCourse(course: MarketplaceCourse) {
  return !isPaidCourse(course) && course.courseFormat === 'recorded'
}

function appType(lesson: Pick<LearnerLesson, 'lessonType' | 'externalUrl'>): MobileLessonType {
  switch (lesson.lessonType) {
    case 'video':
    case 'audio':
    case 'article':
    case 'image':
      return lesson.lessonType
    case 'pdf':
    case 'presentation_document':
    case 'downloadable_resource':
      return 'file'
    case 'external_embed':
      return lesson.externalUrl && /^https:\/\//i.test(lesson.externalUrl) ? 'link' : 'website'
    default:
      return 'website'
  }
}

/** The website's words (material-player.tsx), without "renew": nothing is bought in the app. */
export function lockMessage(lesson: Pick<LearnerLesson, 'lockReason' | 'releaseAt' | 'dripDelayDays' | 'isAvailable'>): string | null {
  if (lesson.isAvailable) return null
  switch (lesson.lockReason) {
    case 'scheduled':
      return lesson.releaseAt
        ? `Opens on ${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(lesson.releaseAt))}.`
        : 'This lesson has a scheduled release.'
    case 'drip': {
      const days = lesson.dripDelayDays ?? 0
      return `Opens ${days} day${days === 1 ? '' : 's'} after you started the course.`
    }
    case 'prerequisite':
      return 'Complete the earlier lesson it needs first.'
    case 'access_expired':
      return 'Your access to this course has ended. Your progress and certificate are kept.'
    default:
      return 'This lesson is not available yet.'
  }
}

const WEBSITE_REASONS: Record<string, string> = {
  quiz: 'Quizzes are taken on the website for now.',
  assignment: 'Assignments are submitted on the website.',
  scorm: 'Interactive modules open on the website.',
  live_session: 'Live sessions are joined from the website.',
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': '\'', apos: '\'', nbsp: ' ' }
function decode(text: string) {
  return text
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, name: string) => ENTITIES[name] ?? '')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
}
function textOf(html: string) {
  return decode(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim()
}

const BLOCK_PATTERN = new RegExp(
  `<(h2|h3|h4|p|li|blockquote|pre|figcaption|th|td)\\b[^>]*>([\\s\\S]*?)</\\1>|<img [^>]*${ARTICLE_IMAGE_PATH_ATTRIBUTE}="([^"]+)"[^>]*>`,
  'gi',
)

/**
 * An article as blocks the app lays out natively (no web view): headings, paragraphs, list items, quotes, code and
 * course images (signed). The HTML is the website's own sanitized form, so only its allowed tags can occur.
 */
export async function articleBlocks(body: string, format: 'plain' | 'html', signImage: (path: string) => Promise<string | null>): Promise<ArticleBlock[]> {
  if (format === 'plain') {
    return body.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean).map((text) => ({ kind: 'paragraph' as const, text }))
  }
  const blocks: ArticleBlock[] = []
  for (const match of sanitizeArticleHtml(body).matchAll(BLOCK_PATTERN)) {
    if (match[3]) {
      const url = await signImage(match[3]).catch(() => null)
      const alt = /alt="([^"]*)"/.exec(match[0])?.[1]
      if (url) blocks.push({ kind: 'image', url, alt: alt ? decode(alt) : null })
      continue
    }
    const tag = match[1]!.toLowerCase()
    const inner = match[2] ?? ''
    // An image inside a paragraph or figure comes first, then the text around it.
    for (const image of inner.matchAll(new RegExp(`<img [^>]*${ARTICLE_IMAGE_PATH_ATTRIBUTE}="([^"]+)"[^>]*>`, 'gi'))) {
      const url = await signImage(image[1]!).catch(() => null)
      const alt = /alt="([^"]*)"/.exec(image[0])?.[1]
      if (url) blocks.push({ kind: 'image', url, alt: alt ? decode(alt) : null })
    }
    const text = textOf(inner)
    if (!text) continue
    const kind = tag.startsWith('h') && tag.length === 2 ? 'heading'
      : tag === 'li' ? 'item'
        : tag === 'blockquote' ? 'quote'
          : tag === 'pre' ? 'code'
            : 'paragraph'
    blocks.push({ kind, text })
  }
  if (!blocks.length) {
    const text = articlePlainText(body, 'html')
    if (text) blocks.push({ kind: 'paragraph', text })
  }
  return blocks
}

/** The website's video watermark (a code from the profile id and today's date; never a name or email). */
export function videoWatermark(profileId: string, now: Date) {
  const code = `SNS-${profileId.replace(/-/g, '').slice(0, 8).toUpperCase()}`
  const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(now)
  return `${code} · ${date}`
}

type SummaryCourse = Pick<MarketplaceCourse, 'id' | 'slug' | 'title' | 'subtitle' | 'category' | 'level' | 'language' | 'mentorName' | 'thumbnailPath' | 'certificateEnabled'>

/** One course as the app's lists show it (also an organisation's Courses tab: organization-pages.ts). */
export async function mobileCourseSummary(
  course: SummaryCourse,
  readUrl: MobileLearnDependencies['readUrl'],
): Promise<MobileCourseSummary> {
  return {
    id: course.id,
    slug: course.slug,
    title: course.title,
    subtitle: course.subtitle,
    category: course.category,
    level: course.level,
    language: course.language,
    publisherName: course.mentorName,
    thumbnailUrl: course.thumbnailPath ? await readUrl(course.thumbnailPath, 768).catch(() => null) : null,
    certificate: course.certificateEnabled,
  }
}

export function createMobileLearn(deps: MobileLearnDependencies) {
  const origin = () => deps.siteOrigin()
  const now = () => deps.now?.() ?? new Date()

  function summary(course: SummaryCourse): Promise<MobileCourseSummary> {
    return mobileCourseSummary(course, deps.readUrl)
  }

  async function appCourse(slug: string) {
    if (!slugSchema.safeParse(slug).success) return null
    const course = await deps.getPublishedCourseBySlug(slug)
    return course && isAppCourse(course) ? course : null
  }

  /**
   * The answer for a course that is not in the app. Change B (owner, 30 Dec 2026): when the member's organization gave
   * it to them free from its plan (an open free seat), the same 404 with the message "Open this course on the website"
   * and two added fields, openOnWebsite and url (the course page on the website). Every other course: unchanged.
   */
  async function notInApp(user: AwsVerifiedUser, slug: string) {
    const given = deps.includedOnWebsite && slugSchema.safeParse(slug).success
      ? await deps.includedOnWebsite(user.id, slug).catch(() => false)
      : false
    if (!given) return mobileError(404, 'not_found', NOT_IN_APP)
    return mobileJson({
      error: { code: 'not_found', message: OPEN_ON_WEBSITE },
      openOnWebsite: true,
      message: OPEN_ON_WEBSITE,
      url: new URL(`/learn/courses/${slug}`, origin()).toString(),
    }, { status: 404 })
  }

  /**
   * 25 Dec: "About the trainer" for a trainer's course, as the website's course page shows it (a convenience: null when
   * it cannot be read, as the website then shows no card). Organization courses: null.
   */
  async function aboutTrainer(user: AwsVerifiedUser, courseId: string): Promise<MobileAboutTrainer | null> {
    if (!deps.getPublisherCard) return null
    const card = await deps.getPublisherCard(courseId).catch(() => null)
    if (!card || card.kind !== 'person') return null
    const slug = card.href?.startsWith('/people/') ? card.href.slice('/people/'.length) : null
    const otherIds = card.otherCourses.map((course) => course.id)
    const [others, available, photoUrl] = await Promise.all([
      otherIds.length && deps.coursesByIds ? deps.coursesByIds(otherIds).catch(() => [] as MarketplaceCourse[]) : [] as MarketplaceCourse[],
      slug && deps.profileAvailable ? deps.profileAvailable(user, slug).catch(() => false) : false,
      card.photoPath ? deps.readUrl(card.photoPath, 256).catch(() => null) : null,
    ])
    const byId = new Map(others.filter(isListedAppCourse).map((course) => [course.id, course]))
    return {
      name: card.name,
      slug: available ? slug : null,
      bio: card.bio,
      photoUrl,
      label: 'Verified trainer',
      // The website's order; paid courses (and live or hybrid ones) never leave the server.
      otherCourses: await Promise.all(otherIds.flatMap((id) => byId.has(id) ? [summary(byId.get(id)!)] : [])),
    }
  }

  /** My learning's Continue card, when its course is one the app shows (the website's card, ResumeCourseCard). */
  async function resumeCard(user: AwsVerifiedUser): Promise<MobileResumeCourse | null> {
    // A shortcut, as on the website: when it cannot be worked out, the list still answers.
    const resume = await deps.getResumeCourse(user.id).catch(() => null)
    if (!resume || resume.point.kind === 'empty' || !await appCourse(resume.slug)) return null
    const { point } = resume
    return {
      slug: resume.slug,
      title: resume.title,
      kind: point.kind,
      lesson: point.kind === 'next' ? { id: point.lesson.id, title: point.lesson.title, typeLabel: lessonTypeLabel(point.lesson.lessonType) } : null,
      position: point.kind === 'next' ? point.position : null,
      total: point.total,
      opensAt: point.kind === 'waiting' && point.opensAt ? point.opensAt.toISOString() : null,
    }
  }

  return {
    async list(user: AwsVerifiedUser, request: Request) {
      const params = new URL(request.url).searchParams
      const q = (params.get('q') ?? '').trim()
      if (q.length > QUERY_MAX) return mobileError(400, 'invalid_request', 'Shorten your search and try again.')
      // Parity F1: the website's category chips (any category it has, as an old ?category= link keeps working there).
      const category = (params.get('category') ?? '').trim()
      if (category.length > CATEGORY_MAX) return mobileError(400, 'invalid_request', 'No published courses match these filters yet.')
      const filtered = Boolean(q || category)
      const [published, enrollments, recommended, resume] = await Promise.all([
        deps.listPublishedCourses(category ? { search: q || null, category } : { search: q || null }),
        filtered ? Promise.resolve([]) : deps.listEnrollments(user.id),
        // "Recommended for you" only without filters, as on the website; a convenience the list works without.
        filtered ? Promise.resolve(null) : deps.getRecommendedCourses(user.id).catch(() => null),
        filtered ? Promise.resolve(null) : resumeCard(user),
      ])
      const free = published.filter(isListedAppCourse)
      // My courses (no search or category only): the member's own enrolments in courses the app shows (free and recorded).
      const appCourseIds = new Set(free.map((course) => course.id))
      const mine = enrollments.filter((enrollment) => appCourseIds.has(enrollment.courseId) && !enrollment.courseArchived)
      // Incidents (26 Dec): not a course category in the app either (listed from GET /learn/incidents).
      const categories: string[] = [...PUBLIC_COURSE_CATEGORIES]
      if (category && !categories.includes(category)) categories.push(category)
      return mobileJson({
        courses: await Promise.all(free.slice(0, 60).map(summary)),
        myCourses: await Promise.all(mine.map(async (enrollment): Promise<MobileMyCourse> => ({
          ...await summary({ ...enrollment, id: enrollment.courseId }),
          status: enrollment.enrollmentStatus,
          completedLessons: enrollment.completedLessons,
          totalLessons: enrollment.totalLessons,
          progressPercent: enrollment.progressPercent,
          group: enrollment.enrollmentStatus === 'completed' ? 'completed' : 'in_progress',
        }))),
        categories,
        recommended: recommended
          ? await Promise.all(recommended.filter(({ course }) => isListedAppCourse(course)).map(async ({ course, reason }): Promise<MobileRecommendedCourse> => ({ ...await summary(course), reason })))
          : null,
        resume,
      })
    },

    async course(user: AwsVerifiedUser, slug: string) {
      const course = await appCourse(slug)
      if (!course) return notInApp(user, slug)
      // Parity F1/F3: the trailer, reviews, "Learners also took" and the discussion are conveniences, as on the
      // website's course page and player: each one is left out when it cannot be loaded.
      const [overview, learner, trailer, reviews, alsoTook, trainer] = await Promise.all([
        deps.getOverview(course.id),
        deps.getLearnerCourse(user.id, slug),
        course.trailerPath ? deps.videoSource(course.trailerPath, 'trailer').catch(() => null) : Promise.resolve(null),
        deps.getPublicReviews(course.id).catch(() => null),
        deps.getLearnersAlsoTook(course.id, user.id).catch(() => null),
        aboutTrainer(user, course.id),
      ])
      const discussion = learner ? await deps.getDiscussion(course.id).catch(() => null) : null
      const result: MobileCourse = {
        ...await summary(course),
        description: course.description,
        learningOutcomes: course.learningOutcomes,
        requirements: course.requirements,
        targetAudience: course.targetAudience,
        lessonCount: overview.lessonCount,
        durationSeconds: overview.durationSeconds,
        learnerCount: overview.learnerCount,
        outline: overview.sections,
        enrollment: learner ? {
          status: learner.enrollmentStatus,
          completedLessons: learner.completedLessons,
          totalLessons: learner.totalLessons,
          progressPercent: learner.progressPercent,
          accessEnded: Boolean(learner.accessExpired),
        } : null,
        curriculum: learner ? learner.sections.map((section) => ({
          id: section.id,
          title: section.title,
          lessons: section.lessons.map((lesson) => ({
            id: lesson.id,
            title: lesson.title,
            typeLabel: lessonTypeLabel(lesson.lessonType),
            type: appType(lesson),
            durationSeconds: lesson.durationSeconds,
            completed: lesson.completed,
            available: lesson.isAvailable,
            lockMessage: lockMessage(lesson),
          })),
        })) : [],
        url: new URL(`/learn/courses/${course.slug}`, origin()).toString(),
        trailer: trailer ? { url: trailer.url, hlsUrl: trailer.stream?.hls ?? null, expiresAt: trailer.expiresAt } : null,
        publisher: overview.publisher ? {
          kind: overview.publisher.kind === 'organization' ? 'organization' : 'trainer',
          slug: overview.publisher.slug,
          name: course.mentorName,
          label: overview.publisher.kind === 'organization' ? 'Verified organization' : 'Verified trainer',
        } : null,
        alsoTook: alsoTook ? await Promise.all(alsoTook.filter(isListedAppCourse).map(summary)) : null,
        rating: reviews && reviews.reviewCount > 0 && reviews.averageRating !== null ? { average: reviews.averageRating, count: reviews.reviewCount } : null,
        discussion: discussion ? { name: discussion.name } : null,
        aboutTrainer: trainer,
      }
      return mobileJson({ course: result })
    },

    /** Parity F2: the course page's approved reviews and the member's own rating state (the player's widget). */
    async reviews(user: AwsVerifiedUser, slug: string) {
      const course = await appCourse(slug)
      if (!course) return mobileError(404, 'not_found', NOT_IN_APP)
      const [reviews, eligibility] = await Promise.all([deps.getPublicReviews(course.id), deps.getReviewEligibility(user.id, course.id)])
      // The owner's 24 Dec rule: the app hides the written reviews of people a block stands between with the member
      // (either direction); the average and count stay the website's. If the block lookup fails, no review is shown,
      // so a blocked person never is.
      const reviewerIds = [...new Set(reviews.reviews.map((review) => review.reviewer.id))]
      const blocked = reviewerIds.length
        ? await deps.blockedAmong(user.id, reviewerIds).catch(() => null)
        : new Set<string>()
      const shown = blocked ? reviews.reviews.filter((review) => !blocked.has(review.reviewer.id)) : []
      return mobileJson({
        averageRating: reviews.averageRating,
        reviewCount: reviews.reviewCount,
        // As the website's list: approved reviews, suspended and deleting members already left out by the repository.
        reviews: shown.map((review): MobileCourseReview => ({
          id: review.id,
          rating: review.rating,
          body: review.body,
          reviewedAt: review.reviewedAt,
          reviewer: { slug: review.reviewer.slug, name: review.reviewer.name },
          reply: review.reply ? { body: review.reply.body, repliedAt: review.reply.repliedAt } : null,
        })),
        eligibility: {
          canReview: eligibility.canReview,
          reason: eligibility.reason,
          progressPercent: eligibility.progressPercent,
          review: eligibility.review,
        },
      })
    },

    /** Parity F3: the player's Announcements tab, for enrolled members (newest first, 50 at most). */
    async announcements(user: AwsVerifiedUser, slug: string) {
      const course = await appCourse(slug)
      if (!course) return mobileError(404, 'not_found', NOT_IN_APP)
      const announcements = await deps.listAnnouncements(user.id, course.id)
      if (!announcements) return mobileError(403, 'not_permitted', NOT_ENROLLED)
      return mobileJson({
        announcements: announcements.map((item) => ({ id: item.id, title: item.title, body: item.body, createdAt: item.createdAt })),
      })
    },

    /**
     * Parity F3: "Ask the trainer / Discuss". The website's own check and grant (openDiscussion re-checks the
     * enrolment and makes the learner a member of a private community); the app then opens the community.
     */
    async openDiscussion(user: AwsVerifiedUser, slug: string) {
      const course = await appCourse(slug)
      if (!course) return mobileError(404, 'not_found', NOT_IN_APP)
      try {
        const { slug: communitySlug } = await deps.openDiscussion(user.id, course.id)
        return mobileJson({ community: { slug: communitySlug } })
      } catch (error) {
        const code = error instanceof Error ? error.message : ''
        const known = DISCUSSION_ERRORS[code]
        if (known) return mobileError(known.status, known.status === 404 ? 'not_found' : 'not_permitted', known.message)
        console.error('[mobile_course_discussion_failed]', { code: code.slice(0, 80) || 'unknown_error' })
        return mobileError(500, 'server_error', 'We could not open the discussion. Please try again.')
      }
    },

    async enroll(user: AwsVerifiedUser, slug: string) {
      const course = await appCourse(slug)
      if (!course) return mobileError(404, 'not_found', NOT_IN_APP)
      if (!await deps.canEnroll(user.id)) return mobileError(403, 'not_permitted', 'Your account cannot enroll in courses right now.')
      try {
        const result = await deps.enrollFree(user.id, course.id)
        return mobileJson({ enrolled: true, alreadyEnrolled: result.alreadyEnrolled })
      } catch (error) {
        const code = error instanceof Error ? error.message : ''
        if (code === 'course_not_enrollable') return mobileError(409, 'conflict', 'This course is not currently available for free enrollment.')
        if (code === 'enrollment_revoked') return mobileError(403, 'not_permitted', 'Your access to this course has been revoked. Please contact Sea N Shore support.')
        return mobileError(500, 'server_error', 'We could not enroll you in this course. Please try again.')
      }
    },

    async lesson(user: AwsVerifiedUser, slug: string, lessonId: string) {
      if (!uuid.safeParse(lessonId).success) return mobileError(404, 'not_found', 'This lesson isn’t available.')
      const course = await appCourse(slug)
      if (!course) return notInApp(user, slug)
      const learner = await deps.getLearnerCourse(user.id, slug)
      if (!learner) return mobileError(403, 'not_permitted', NOT_ENROLLED)
      const lesson = curriculumLessons(learner).find((item) => item.id === lessonId)
      if (!lesson) return mobileError(404, 'not_found', 'This lesson isn’t available.')
      if (!lesson.isAvailable) return mobileError(403, 'not_permitted', lockMessage(lesson) ?? 'This lesson is not available yet.')

      const url = new URL(`/learn/courses/${learner.slug}/learn?lesson=${lesson.id}`, origin()).toString()
      const type = appType(lesson)
      const rule = lesson.completionRule
      let content: MobileLesson['content']
      try {
        if ((type === 'video' || type === 'audio') && lesson.assetPath) {
          const source = await deps.videoSource(lesson.assetPath, type === 'video' ? 'lesson' : 'audio')
          content = {
            type, url: source.url, hlsUrl: source.stream?.hls ?? null, expiresAt: source.expiresAt,
            resumeAt: lesson.lastPositionSeconds, watermark: type === 'video' ? videoWatermark(user.id, now()) : null,
          }
        } else if (type === 'article') {
          content = { type, blocks: await articleBlocks(lesson.articleBody ?? '', lesson.articleFormat, (path) => deps.readUrl(path, 1600)) }
        } else if ((type === 'image' || type === 'file') && lesson.assetPath) {
          const signed = await deps.readUrl(lesson.assetPath, type === 'image' ? 1600 : undefined)
          if (!signed) throw new Error('lesson_media_unavailable')
          content = type === 'image' ? { type, url: signed } : { type, url: signed, downloadable: lesson.isDownloadable }
        } else if (type === 'link' && lesson.externalUrl) {
          content = { type, url: lesson.externalUrl }
        } else {
          content = { type: 'website', reason: WEBSITE_REASONS[lesson.lessonType] ?? 'This lesson opens on the website.' }
        }
      } catch {
        return mobileError(500, 'server_error', 'We couldn’t load this lesson. Try again.')
      }

      const completion: MobileLesson['completion'] = content.type === 'website' ? 'website'
        : rule === 'media_percentage' && (content.type === 'video' || content.type === 'audio') ? 'media'
          : rule === 'view' ? 'view'
            : rule === 'manual' ? 'manual'
              : 'website'
      const task = lesson.lessonType === 'quiz' || lesson.lessonType === 'assignment' ? lesson.lessonType : null
      const result: MobileLesson = { id: lesson.id, title: lesson.title, typeLabel: lessonTypeLabel(lesson.lessonType), completed: lesson.completed, completion, url, task, content }
      return mobileJson({ lesson: result })
    },

    async progress(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = progressBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Invalid course or lesson.')
      const input = parsed.data
      if (!await appCourse(input.slug)) return notInApp(user, input.slug)
      try {
        if (input.action === 'complete') {
          const result = await deps.completeLesson(user.id, input.slug, input.lessonId)
          return mobileJson({ completed: true, progressPercent: result.progressPercent, courseCompleted: result.enrollmentCompleted })
        }
        const result = await deps.savePosition(user.id, input.slug, input.lessonId, input.positionSeconds, input.durationSeconds, input.watchedSeconds)
        return mobileJson({ saved: true, completed: Boolean(result.completed) })
      } catch (error) {
        if (error instanceof Error && error.message === 'lesson_not_accessible') {
          return mobileError(403, 'not_permitted', 'This lesson is not available in your learning enrollment.')
        }
        return mobileError(500, 'server_error', 'We could not update your lesson progress. Please try again.')
      }
    },
  }
}
