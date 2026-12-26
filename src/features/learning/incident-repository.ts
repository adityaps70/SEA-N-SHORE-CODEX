import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { enrollmentAccessOpenSql } from './course-access'
import { isIncidentInvestigation } from './course-categories'
import { coursePageRepository } from './course-page-repository'
import type { CourseVideoFacts } from './course-videos'
import { parseIncidentFacts, type IncidentFacts } from './incident-facts'
import { INCIDENT_FROM, isPublishedIncidentSlugWith, publishedIncidentSql } from './incident-sql'
import { marketplaceRepository, type MarketplaceCourse } from './marketplace-repository'

/**
 * Incident Investigation (owner, 26 Dec): the reads behind a PUBLISHED incident (a course in the Incident Investigation
 * category). Members only: getPublishedIncidentSummary is all a signed-out visitor's page needs (the course row: cover,
 * title, intro and key facts; no lesson is read), and getPublishedIncident (the video with captions, and the written
 * article) is called only after the caller has checked for a signed-in member. Not by the lesson "Free preview" flag
 * (which stays off). Checked in SQL: the course is open to new learners, live (not a draft revision) and an incident;
 * the lesson is published and not removed. Quiz content and answers never leave here: of a quiz only its lesson id and
 * title are read. Read-only; nothing about the stored courses changes.
 */

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

/** Material types an incident shows to signed-in members. A quiz is only named here (its content is read elsewhere). */
export const INCIDENT_OPEN_LESSON_TYPES = ['video', 'external_embed', 'article'] as const

export type IncidentLesson = {
  id: string
  title: string
  lessonType: (typeof INCIDENT_OPEN_LESSON_TYPES)[number]
  summary: string | null
  articleBody: string | null
  articleFormat: 'plain' | 'html'
  assetPath: string | null
  externalUrl: string | null
  embedKind: 'youtube' | 'vimeo' | 'generic' | null
  durationSeconds: number | null
  isDownloadable: boolean
  captionPath: string | null
}

/** What anyone may see of a published incident: the course row (cover, title, intro) and its key facts. */
export type PublishedIncidentSummary = {
  course: MarketplaceCourse
  facts: IncidentFacts
}

export type PublishedIncident = PublishedIncidentSummary & {
  /** The incident's video: the first published uploaded video (or YouTube/Vimeo video) in curriculum order. */
  video: IncidentLesson | null
  /** The full written article: the first published article after the video (or the first article at all). */
  article: IncidentLesson | null
  /** The quiz lesson, named only. */
  quiz: { lessonId: string; title: string } | null
}

/** What a small incident card shows (owner's mockup, 26 Dec). */
export type IncidentCardData = {
  id: string
  slug: string
  title: string
  /** The short intro (the description). */
  intro: string
  thumbnailPath: string | null
  /** Total video minutes, to the nearest minute (at least 1); null when not known. */
  minutes: number | null
  facts: IncidentFacts
  publishedAt: string
}

type LessonRow = QueryResultRow & {
  id: string
  title: string
  lesson_type: string
  summary: string | null
  article_body: string | null
  article_format: string | null
  asset_path: string | null
  external_url: string | null
  embed_kind: IncidentLesson['embedKind']
  duration_seconds: string | number | null
  is_downloadable: boolean | null
  caption_path: string | null
}

function mapLesson(row: LessonRow): IncidentLesson {
  return {
    id: row.id,
    title: row.title,
    lessonType: row.lesson_type as IncidentLesson['lessonType'],
    summary: row.summary,
    articleBody: row.article_body,
    articleFormat: row.article_format === 'html' ? 'html' : 'plain',
    assetPath: row.asset_path,
    externalUrl: row.external_url,
    embedKind: row.embed_kind,
    durationSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
    isDownloadable: row.is_downloadable === true,
    captionPath: row.caption_path,
  }
}

function isPlayableVideo(row: LessonRow) {
  if (row.lesson_type === 'video') return Boolean(row.asset_path || row.external_url)
  return row.lesson_type === 'external_embed' && (row.embed_kind === 'youtube' || row.embed_kind === 'vimeo') && Boolean(row.external_url)
}

/**
 * Total video minutes for a card, to the nearest minute and at least 1 (owner, 26 Dec: a 10:02 video reads "10 min",
 * not 11); null when any video's length is unknown or there are none.
 */
export function incidentMinutes(facts: CourseVideoFacts | null | undefined) {
  if (!facts?.videoCount || !facts.durationSeconds) return null
  return Math.max(1, Math.round(facts.durationSeconds / 60))
}

export function createIncidentRepository(input: {
  query?: Query
  getCourseBySlug?: (slug: string) => Promise<MarketplaceCourse | null>
  listIncidents?: (filters?: { search?: string | null }) => Promise<MarketplaceCourse[]>
  listVideoFacts?: (courseIds: readonly string[]) => Promise<Map<string, CourseVideoFacts>>
} = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))
  const getCourseBySlug = input.getCourseBySlug ?? ((slug: string) => marketplaceRepository.getPublishedCourseBySlug(slug))
  const listIncidents = input.listIncidents ?? ((filters) => marketplaceRepository.listPublishedIncidents(filters))
  const listVideoFacts = input.listVideoFacts ?? ((ids) => coursePageRepository.listCourseVideoFacts(ids))

  /**
   * A published incident's course row and key facts only (what a signed-out visitor's page shows); null for anything
   * else (a real course too). Reads no lesson: no video address, caption or article text can come from here.
   */
  async function getPublishedIncidentSummary(slug: string): Promise<PublishedIncidentSummary | null> {
    const course = await getCourseBySlug(slug)
    if (!course || !isIncidentInvestigation(course)) return null
    return { course, facts: parseIncidentFacts(course.requirements) }
  }

  /**
   * One published incident with its video, article and quiz name; null for anything else (a real course too). For
   * signed-in members only: callers check the session first.
   */
  async function getPublishedIncident(slug: string): Promise<PublishedIncident | null> {
    const summary = await getPublishedIncidentSummary(slug)
    if (!summary) return null
    const { course } = summary
    const rows = await queryRows(
      `select lesson.id, lesson.title, lesson.lesson_type,
              -- A quiz is named only: none of its content is read here.
              case when lesson.lesson_type = any($2::text[]) then lesson.summary end as summary,
              case when lesson.lesson_type = any($2::text[]) then lesson.article_body end as article_body,
              lesson.article_format,
              case when lesson.lesson_type = any($2::text[]) then lesson.asset_path end as asset_path,
              case when lesson.lesson_type = any($2::text[]) then lesson.external_url end as external_url,
              lesson.embed_kind, lesson.duration_seconds, lesson.is_downloadable,
              case when lesson.lesson_type = 'video' then lesson.caption_path end as caption_path
       ${INCIDENT_FROM}
       inner join public.learning_course_sections section
         on section.course_id = course.id
        and section.removed_at is null
       inner join public.learning_lessons lesson
         on lesson.section_id = section.id
        and lesson.is_published = true
        and lesson.removed_at is null
       where course.id = $1
         and ${publishedIncidentSql()}
         and lesson.lesson_type = any($3::text[])
       order by section.position asc, section.id asc, lesson.position asc, lesson.id asc`,
      [course.id, [...INCIDENT_OPEN_LESSON_TYPES], [...INCIDENT_OPEN_LESSON_TYPES, 'quiz']],
    ) as LessonRow[]

    const videoIndex = rows.findIndex(isPlayableVideo)
    const articleAfterVideo = videoIndex >= 0 ? rows.slice(videoIndex + 1).find((row) => row.lesson_type === 'article') : undefined
    const article = articleAfterVideo ?? rows.find((row) => row.lesson_type === 'article')
    const quiz = rows.find((row) => row.lesson_type === 'quiz')
    return {
      ...summary,
      video: videoIndex >= 0 ? mapLesson(rows[videoIndex]!) : null,
      article: article ? mapLesson(article) : null,
      quiz: quiz ? { lessonId: quiz.id, title: quiz.title } : null,
    }
  }

  /** Whether a slug is a published incident (the proxy's permanent redirects from the old course addresses). */
  async function isPublishedIncidentSlug(slug: string): Promise<boolean> {
    return isPublishedIncidentSlugWith(queryRows, slug)
  }

  /** Cards for these incidents (in the order given): cover, minutes and key facts. Minutes are a convenience. */
  async function cardsFor(courses: readonly MarketplaceCourse[]): Promise<IncidentCardData[]> {
    const videoFacts = courses.length
      ? await listVideoFacts(courses.map((course) => course.id)).catch(() => new Map<string, CourseVideoFacts>())
      : new Map<string, CourseVideoFacts>()
    return courses.map((course) => ({
      id: course.id,
      slug: course.slug,
      title: course.title,
      intro: course.description,
      thumbnailPath: course.thumbnailPath,
      minutes: incidentMinutes(videoFacts.get(course.id)),
      facts: parseIncidentFacts(course.requirements),
      publishedAt: course.publishedAt,
    }))
  }

  /** Every published incident as a card, newest first (by published date). */
  async function listIncidentCards(filters: { search?: string | null } = {}): Promise<IncidentCardData[]> {
    return cardsFor(await listIncidents(filters))
  }

  /**
   * The member's enrolment state for an incident: 'open' (they can take the quiz), 'revoked' (access removed or
   * ended), or null (none yet: "Take the quiz" makes one, silently). Read only.
   */
  async function memberQuizAccess(learnerId: string, courseId: string): Promise<'open' | 'revoked' | null> {
    const rows = await queryRows(
      `select enrollment.status, ${enrollmentAccessOpenSql()} as access_open
       from public.learning_enrollments enrollment
       where enrollment.learner_id = $1 and enrollment.course_id = $2
       order by enrollment.created_at desc
       limit 1`,
      [learnerId, courseId],
    )
    const row = rows[0] as { status?: string; access_open?: boolean } | undefined
    if (!row) return null
    return (row.status === 'active' || row.status === 'completed') && row.access_open === true ? 'open' : 'revoked'
  }

  return { getPublishedIncidentSummary, getPublishedIncident, isPublishedIncidentSlug, cardsFor, listIncidentCards, memberQuizAccess }
}

export const incidentRepository = createIncidentRepository()
