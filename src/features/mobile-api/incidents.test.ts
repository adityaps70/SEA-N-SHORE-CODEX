import { describe, expect, it, vi } from 'vitest'
import { INCIDENT_ARTICLE_HTML, INCIDENT_COURSE, madeUpIncident } from '@/features/learning/incident-test-fixtures'
import { signedIncidentCaptionUrl, verifyIncidentCaptionSignature } from '@/features/learning/incident-caption-link'
import type { LearnerQuiz } from '@/features/learning/learner-quiz-repository'
import { createMobileIncidents, type MobileIncidentDependencies } from './incidents'

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const SIGNING = { REALTIME_TICKET_SECRET: 's'.repeat(48) }
const VIDEO_ID = '33333333-3333-4333-8333-333333333333'

function deps(overrides: Partial<MobileIncidentDependencies> = {}): MobileIncidentDependencies {
  return {
    listIncidentCards: vi.fn(async () => [
      { id: 'b', slug: 'yangze-7-miss-peggy-collision', title: 'Newer', intro: 'Newer intro', thumbnailPath: 'learning/b.jpg', minutes: 10, facts: { incidentType: 'Collision', place: 'Houston, USA', date: { iso: '2024-07-19', label: '19 July 2024', month: 'July 2024', shortMonth: 'Jul 2024' } }, publishedAt: '2026-12-21T00:00:00.000Z' },
      { id: 'a', slug: 'lem-verbena-engine-room-fire', title: 'Older', intro: 'Older intro', thumbnailPath: null, minutes: null, facts: {}, publishedAt: '2026-12-20T00:00:00.000Z' },
    ]),
    getPublishedIncident: vi.fn(async (slug: string) => (slug === INCIDENT_COURSE.slug ? madeUpIncident() : null)),
    cardsFor: vi.fn(async () => [{ id: INCIDENT_COURSE.id, slug: INCIDENT_COURSE.slug, title: INCIDENT_COURSE.title, intro: '', thumbnailPath: null, minutes: 10, facts: {}, publishedAt: INCIDENT_COURSE.publishedAt }]),
    videoSource: vi.fn(async () => ({ url: 'https://media.example/video.mp4?sig', expiresAt: '2026-12-26T10:00:00.000Z', stream: { hls: 'https://media.example/video.m3u8' } as never })),
    readUrl: vi.fn(async (path: string) => `https://media.example/${path}`),
    getQuiz: vi.fn(async () => null),
    captionsUrl: vi.fn((lessonId: string, origin: string) => signedIncidentCaptionUrl(lessonId, origin, { environment: SIGNING })),
    siteOrigin: () => 'https://seanshore.in',
    ...overrides,
  }
}

describe('mobile incidents (26 Dec)', () => {
  it('lists every published incident newest first with the small card fields, a missing fact left null', async () => {
    const response = await createMobileIncidents(deps()).list()
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.incidents).toEqual([
      { slug: 'yangze-7-miss-peggy-collision', title: 'Newer', intro: 'Newer intro', coverUrl: 'https://media.example/learning/b.jpg', minutes: 10, incidentType: 'Collision', place: 'Houston, USA', month: 'July 2024', placeAndMonth: 'Houston, Jul 2024', publishedAt: '2026-12-21T00:00:00.000Z' },
      { slug: 'lem-verbena-engine-room-fire', title: 'Older', intro: 'Older intro', coverUrl: null, minutes: null, incidentType: null, place: null, month: null, placeAndMonth: null, publishedAt: '2026-12-20T00:00:00.000Z' },
    ])
  })

  it('returns the full article whole from GET /api/mobile/v1/learn/incidents/:slug (named test 1, app half)', async () => {
    const response = await createMobileIncidents(deps()).incident(USER, INCIDENT_COURSE.slug)
    const { incident } = await response.json()
    // The whole article, timeline and the correction to the video included; not the short intro.
    expect(incident.article).toMatchObject({ lessonId: '44444444-4444-4444-8444-444444444444', title: 'What happened and what to learn', format: 'html', body: INCIDENT_ARTICLE_HTML })
    const text = incident.article.blocks.map((block: { text?: string }) => block.text).join('\n')
    for (const part of ['What happened', '0412 alarm', '0440 fire out', 'Correction to the video', 'The official report says she was alongside.', 'What to learn']) expect(text).toContain(part)
    expect(incident.intro).toBe(INCIDENT_COURSE.description)
  })

  it('gives the video with signed captions, key facts, what to learn, share link and the quiz name, with no quiz content', async () => {
    const response = await createMobileIncidents(deps()).incident(USER, INCIDENT_COURSE.slug)
    const { incident } = await response.json()
    expect(incident.video).toEqual({
      lessonId: VIDEO_ID, title: 'The fire', kind: 'upload', url: 'https://media.example/video.mp4?sig', hlsUrl: 'https://media.example/video.m3u8',
      expiresAt: '2026-12-26T10:00:00.000Z', resumeAt: 0, watermark: null, captionsUrl: expect.any(String), durationSeconds: 600,
    })
    // Members only: the captions address is a short-lived signed address for this video, not an open one.
    const captions = new URL(incident.video.captionsUrl)
    expect(`${captions.origin}${captions.pathname}`).toBe(`https://seanshore.in/api/learn/captions/${VIDEO_ID}`)
    expect(captions.searchParams.get('exp')).toMatch(/^\d{10}$/)
    expect(verifyIncidentCaptionSignature(VIDEO_ID, captions.searchParams, { environment: SIGNING })).toEqual({ ok: true })
    expect(verifyIncidentCaptionSignature(VIDEO_ID, new URL(`https://seanshore.in/api/learn/captions/${VIDEO_ID}`).searchParams, { environment: SIGNING })).toEqual({ ok: false, reason: 'absent' })
    expect(incident.keyFacts).toEqual({ incidentType: 'Engine room fire', date: '4 January 2025', dateIso: '2025-01-04', place: 'Mobile, USA', shipType: 'Bulk carrier', result: 'No injuries', source: 'NTSB MIR-26-08', sourceUrl: 'https://www.ntsb.gov/made-up' })
    expect(incident.whatToLearn).toEqual(INCIDENT_COURSE.learningOutcomes)
    expect(incident.shareUrl).toBe(`https://seanshore.in/learn/incidents/${INCIDENT_COURSE.slug}`)
    expect(incident.quiz).toEqual({ lessonId: '55555555-5555-4555-8555-555555555555', title: 'Quiz', signedIn: true })
    expect(incident.minutes).toBe(10)
  })

  it('gives no captions address when signing is not configured, rather than an open one', async () => {
    const mobile = createMobileIncidents(deps({ captionsUrl: () => null }))
    const { incident } = await (await mobile.incident(USER, INCIDENT_COURSE.slug)).json()
    expect(incident.video.captionsUrl).toBeNull()
  })

  it('adds the member\'s own latest result once they have an attempt', async () => {
    const quiz = { attemptHistory: [
      { attemptNumber: 1, score: 2, totalQuestions: 5, percentage: 40, passed: false, submittedAt: '2026-12-20T00:00:00.000Z' },
      { attemptNumber: 2, score: 4, totalQuestions: 5, percentage: 80, passed: true, submittedAt: '2026-12-21T00:00:00.000Z' },
    ] } as unknown as LearnerQuiz
    const getQuiz = vi.fn(async () => quiz)
    const { incident } = await (await createMobileIncidents(deps({ getQuiz })).incident(USER, INCIDENT_COURSE.slug)).json()
    expect(getQuiz).toHaveBeenCalledWith('profile-1', INCIDENT_COURSE.slug, '55555555-5555-4555-8555-555555555555')
    expect(incident.quiz.result).toEqual({ score: 4, total: 5, passed: true, awaitingGrading: false })
  })

  it('is a 404 for a real course, an unpublished incident or a malformed slug, and leaves out a missing fact', async () => {
    const mobile = createMobileIncidents(deps())
    expect((await mobile.incident(USER, 'sire-2-readiness')).status).toBe(404)
    expect((await mobile.incident(USER, 'Not A Slug')).status).toBe(404)
    const bare = createMobileIncidents(deps({ getPublishedIncident: async () => madeUpIncident({ facts: {}, article: null, quiz: null }) }))
    const { incident } = await (await bare.incident(USER, INCIDENT_COURSE.slug)).json()
    expect(incident.keyFacts).toEqual({})
    expect(incident.article).toBeNull()
    expect(incident.quiz).toBeNull()
  })
})
