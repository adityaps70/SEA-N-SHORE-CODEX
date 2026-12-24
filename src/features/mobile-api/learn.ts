import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { articlePlainText, sanitizeArticleHtml, ARTICLE_IMAGE_PATH_ATTRIBUTE } from '@/features/learning/article-html'
import { isPaidCourse } from '@/features/learning/course-pricing'
import type { LearnerCourseEnrollment } from '@/features/learning/enrollment-repository'
import type { LearnerCourse, LearnerLesson } from '@/features/learning/learner-course-repository'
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
 * GET  /learn/courses[?q=]              { courses: MobileCourseSummary[], myCourses: MobileMyCourse[] }
 * GET  /learn/courses/:slug             { course: MobileCourse }   overview, curriculum, the member's progress
 * POST /learn/courses/:slug/enroll      { enrolled: true }         the website's free enrolment
 * GET  /learn/courses/:slug/lessons/:id { lesson: MobileLesson }   what the app shows for one lesson
 * POST /learn/progress { slug, lessonId, action: 'complete' | 'position', ... }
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
  listPublishedCourses: (filters: { search?: string | null }) => Promise<MarketplaceCourse[]>
  getPublishedCourseBySlug: (slug: string) => Promise<MarketplaceCourse | null>
  getOverview: (courseId: string) => Promise<PublishedCourseOverview>
  listEnrollments: (learnerId: string) => Promise<LearnerCourseEnrollment[]>
  getLearnerCourse: (learnerId: string, slug: string) => Promise<LearnerCourse | null>
  canEnroll: (profileId: string) => Promise<boolean>
  enrollFree: (profileId: string, courseId: string) => Promise<{ enrollmentId: string; alreadyEnrolled: boolean }>
  completeLesson: (learnerId: string, slug: string, lessonId: string) => Promise<{ progressPercent: number; enrollmentCompleted: boolean }>
  savePosition: (learnerId: string, slug: string, lessonId: string, position: number, duration?: number, watched?: number) => Promise<{ completed?: boolean }>
  /** A signed lesson video or audio source (the website's courseVideoSource). */
  videoSource: (assetPath: string, use: 'lesson' | 'audio') => Promise<LessonMediaSource>
  /** A signed read URL for a course file, image or thumbnail. */
  readUrl: (storagePath: string, imageWidth?: number) => Promise<string | null>
  siteOrigin: () => string
  now?: () => Date
}

const QUERY_MAX = 120
const slugSchema = z.string().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const uuid = z.string().uuid()
const NOT_IN_APP = 'This course isn’t available in the app.'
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

  return {
    async list(user: AwsVerifiedUser, request: Request) {
      const q = (new URL(request.url).searchParams.get('q') ?? '').trim()
      if (q.length > QUERY_MAX) return mobileError(400, 'invalid_request', 'Shorten your search and try again.')
      const [published, enrollments] = await Promise.all([
        deps.listPublishedCourses({ search: q || null }),
        q ? Promise.resolve([]) : deps.listEnrollments(user.id),
      ])
      const free = published.filter(isAppCourse)
      // My courses (no search only): the member's own enrolments in courses the app shows (free and recorded).
      const appCourseIds = new Set(free.map((course) => course.id))
      const mine = enrollments.filter((enrollment) => appCourseIds.has(enrollment.courseId) && !enrollment.courseArchived)
      return mobileJson({
        courses: await Promise.all(free.slice(0, 60).map(summary)),
        myCourses: await Promise.all(mine.map(async (enrollment): Promise<MobileMyCourse> => ({
          ...await summary({ ...enrollment, id: enrollment.courseId }),
          status: enrollment.enrollmentStatus,
          completedLessons: enrollment.completedLessons,
          totalLessons: enrollment.totalLessons,
          progressPercent: enrollment.progressPercent,
        }))),
      })
    },

    async course(user: AwsVerifiedUser, slug: string) {
      const course = await appCourse(slug)
      if (!course) return mobileError(404, 'not_found', NOT_IN_APP)
      const [overview, learner] = await Promise.all([deps.getOverview(course.id), deps.getLearnerCourse(user.id, slug)])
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
      }
      return mobileJson({ course: result })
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
      if (!course) return mobileError(404, 'not_found', NOT_IN_APP)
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
      if (!await appCourse(input.slug)) return mobileError(404, 'not_found', NOT_IN_APP)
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
