import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { sanitizeArticleHtml } from '@/features/learning/article-html'
import { incidentPath } from '@/features/learning/course-categories'
import { incidentPlaceMonth, type IncidentFacts } from '@/features/learning/incident-facts'
import { incidentQuizResult } from '@/features/learning/incident-quiz-result'
import type { IncidentCardData, PublishedIncident } from '@/features/learning/incident-repository'
import type { LearnerQuiz } from '@/features/learning/learner-quiz-repository'
import type { LessonMediaSource } from '@/features/learning/lesson-media-source'
import { mobileError, mobileJson } from './http'
import { articleBlocks, type ArticleBlock } from './learn'

/**
 * Mobile app (API v1): Incidents (owner, 26 Dec), their own section of Learn, never courses. Bearer only.
 *
 * GET /learn/incidents        { incidents: MobileIncidentSummary[] }   every published incident, newest first
 * GET /learn/incidents/:slug  { incident: MobileIncident }              one incident: video (with captions), the full
 *                                                                       article, key facts, what to learn and the quiz
 *
 * Incident Investigation is members only (owner, 26 Dec): these routes are Bearer only, and any signed-in member gets the
 * video, captions and article of a published incident with no enrolment (not by the lesson's "Free preview" flag). The
 * player cannot send the Bearer token for a captions track, so `captionsUrl` is a short-lived signed address (two hours, never shorter than the video address,
 * incident-caption-link.ts) that the captions route accepts for that incident video only. The quiz itself is the existing course quiz: the app starts
 * it with POST /learn/courses/:slug/enroll (silent for incidents: no notice or email) and then the existing
 * GET /learn/courses/:slug/lessons/:lessonId/quiz and POST /learn/answers (docs/mobile/incidents-for-app.md).
 */

export type MobileIncidentSummary = {
  slug: string
  title: string
  /** The short intro (the incident's description). */
  intro: string
  coverUrl: string | null
  minutes: number | null
  incidentType: string | null
  /** The Place fact in full ("Mobile, USA"). */
  place: string | null
  /** "January 2025" from the Date fact. */
  month: string | null
  /** The website card's line ("Mobile, Jan 2025"); null when there is neither a place nor a date. */
  placeAndMonth: string | null
  publishedAt: string
}

export type MobileIncidentKeyFacts = {
  incidentType?: string
  /** "4 January 2025" */
  date?: string
  /** "2025-01-04" */
  dateIso?: string
  place?: string
  shipType?: string
  result?: string
  source?: string
  sourceUrl?: string
}

export type MobileIncident = Omit<MobileIncidentSummary, 'incidentType' | 'place' | 'month' | 'placeAndMonth'> & {
  video: null | {
    lessonId: string
    title: string
    /** upload: `url` is a signed MP4 (with `hlsUrl` when ready); youtube / vimeo: `url` is the video's page. */
    kind: 'upload' | 'youtube' | 'vimeo'
    url: string
    hlsUrl: string | null
    expiresAt: string | null
    resumeAt: number
    watermark: string | null
    /**
     * WebVTT. A signed address that works without a session or header for two hours (load it with the video; fetch this
     * route again for a fresh one). Null without captions.
     */
    captionsUrl: string | null
    durationSeconds: number | null
  }
  /** The full article ("What happened and what to learn"), whole. */
  article: null | { lessonId: string; title: string; format: 'plain' | 'html'; body: string; blocks: ArticleBlock[] }
  keyFacts: MobileIncidentKeyFacts
  whatToLearn: string[]
  shareUrl: string
  quiz: null | { lessonId: string; title: string; signedIn: true; result?: { score: number; total: number; passed: boolean; awaitingGrading: boolean } }
}

export type MobileIncidentDependencies = {
  listIncidentCards: () => Promise<IncidentCardData[]>
  getPublishedIncident: (slug: string) => Promise<PublishedIncident | null>
  cardsFor: PublishedIncidentCards
  /** A signed video (the website's courseVideoSource with its 'preview' use; the member is checked by the route). */
  videoSource: (assetPath: string) => Promise<LessonMediaSource>
  /** The short-lived signed captions address for one incident video (null when signing is not configured). */
  captionsUrl: (lessonId: string, origin: string) => string | null
  readUrl: (storagePath: string, imageWidth?: number) => Promise<string | null>
  /** The member's quiz (attempts included), null when they have not started it (the website's getQuizForLearner). */
  getQuiz: (learnerId: string, slug: string, lessonId: string) => Promise<LearnerQuiz | null>
  siteOrigin: () => string
}
type PublishedIncidentCards = (courses: PublishedIncident['course'][]) => Promise<IncidentCardData[]>

const slugSchema = z.string().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const NOT_FOUND = 'This incident isn’t available.'

function keyFacts(facts: IncidentFacts): MobileIncidentKeyFacts {
  return {
    ...(facts.incidentType ? { incidentType: facts.incidentType } : {}),
    ...(facts.date ? { date: facts.date.label, dateIso: facts.date.iso } : {}),
    ...(facts.place ? { place: facts.place } : {}),
    ...(facts.shipType ? { shipType: facts.shipType } : {}),
    ...(facts.result ? { result: facts.result } : {}),
    ...(facts.source ? { source: facts.source } : {}),
    ...(facts.sourceUrl ? { sourceUrl: facts.sourceUrl } : {}),
  }
}

export function createMobileIncidents(deps: MobileIncidentDependencies) {
  const cover = (path: string | null) => (path ? deps.readUrl(path, 768).catch(() => null) : Promise.resolve(null))

  return {
    /** The same list for every member (Bearer auth is checked by the route). */
    async list() {
      const cards = await deps.listIncidentCards()
      return mobileJson({
        incidents: await Promise.all(cards.map(async (card): Promise<MobileIncidentSummary> => ({
          slug: card.slug,
          title: card.title,
          intro: card.intro,
          coverUrl: await cover(card.thumbnailPath),
          minutes: card.minutes,
          incidentType: card.facts.incidentType ?? null,
          place: card.facts.place ?? null,
          month: card.facts.date?.month ?? null,
          placeAndMonth: incidentPlaceMonth(card.facts),
          publishedAt: card.publishedAt,
        }))),
      })
    },

    async incident(user: AwsVerifiedUser, slug: string) {
      if (!slugSchema.safeParse(slug).success) return mobileError(404, 'not_found', NOT_FOUND)
      const incident = await deps.getPublishedIncident(slug)
      if (!incident) return mobileError(404, 'not_found', NOT_FOUND)
      const { course, video, article } = incident
      const origin = deps.siteOrigin()
      try {
        const [card, coverUrl, source, quiz, blocks] = await Promise.all([
          deps.cardsFor([course]).then((cards) => cards[0] ?? null).catch(() => null),
          cover(course.thumbnailPath),
          video?.lessonType === 'video' && video.assetPath ? deps.videoSource(video.assetPath) : Promise.resolve(null),
          // The member's own result, from their existing attempts (null until they start the quiz).
          incident.quiz ? deps.getQuiz(user.id, course.slug, incident.quiz.lessonId).catch(() => null) : Promise.resolve(null),
          article?.articleBody ? articleBlocks(article.articleBody, article.articleFormat, (path) => deps.readUrl(path, 1600)) : Promise.resolve([] as ArticleBlock[]),
        ])
        const embedKind = video && video.lessonType !== 'video' && (video.embedKind === 'youtube' || video.embedKind === 'vimeo') ? video.embedKind : null
        const videoUrl = source?.url ?? (embedKind || (video?.lessonType === 'video' && !video.assetPath) ? video?.externalUrl ?? null : null)
        const result = quiz ? incidentQuizResult(quiz.attemptHistory) : null
        const body: MobileIncident = {
          slug: course.slug,
          title: course.title,
          intro: course.description,
          coverUrl,
          minutes: card?.minutes ?? null,
          publishedAt: course.publishedAt,
          video: video && videoUrl ? {
            lessonId: video.id,
            title: video.title,
            kind: source ? 'upload' : video.embedKind === 'youtube' || video.embedKind === 'vimeo' ? video.embedKind : 'upload',
            url: videoUrl,
            hlsUrl: source?.stream?.hls ?? null,
            expiresAt: source?.expiresAt ?? null,
            resumeAt: 0,
            watermark: null,
            captionsUrl: video.lessonType === 'video' && video.captionPath ? deps.captionsUrl(video.id, origin) : null,
            durationSeconds: video.durationSeconds,
          } : null,
          article: article?.articleBody ? {
            lessonId: article.id,
            title: article.title,
            format: article.articleFormat,
            // The whole article, in the website's own sanitized form (images also come signed in `blocks`).
            body: article.articleFormat === 'html' ? sanitizeArticleHtml(article.articleBody) : article.articleBody,
            blocks,
          } : null,
          keyFacts: keyFacts(incident.facts),
          whatToLearn: course.learningOutcomes,
          shareUrl: new URL(incidentPath(course.slug), origin).toString(),
          quiz: incident.quiz ? {
            lessonId: incident.quiz.lessonId,
            title: incident.quiz.title,
            signedIn: true,
            ...(result ? { result } : {}),
          } : null,
        }
        return mobileJson({ incident: body })
      } catch {
        return mobileError(500, 'server_error', 'We couldn’t load this incident. Try again.')
      }
    },
  }
}
