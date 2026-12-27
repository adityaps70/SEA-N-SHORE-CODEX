import { cleanup, render, screen, within } from '@testing-library/react'
import { isValidElement, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INCIDENT_COURSE, madeUpIncident } from '@/features/learning/incident-test-fixtures'

const mocks = vi.hoisted(() => ({
  getVerifiedUser: vi.fn(),
  getPublishedIncidentSummary: vi.fn(),
  getPublishedIncident: vi.fn(),
  memberQuizAccess: vi.fn(),
  getLearnerCourse: vi.fn(),
  getQuizForLearner: vi.fn(),
  courseVideoSource: vi.fn(),
  createMediaReadUrl: vi.fn(),
  notFound: vi.fn(() => { throw new Error('NEXT_NOT_FOUND') }),
}))

vi.mock('next/navigation', () => ({ notFound: mocks.notFound, useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.getVerifiedUser }))
vi.mock('@/features/learning/incident-repository', () => ({
  incidentRepository: {
    getPublishedIncidentSummary: mocks.getPublishedIncidentSummary,
    getPublishedIncident: mocks.getPublishedIncident,
    memberQuizAccess: mocks.memberQuizAccess,
  },
}))
vi.mock('@/features/learning/learner-course-repository', () => ({ learnerCourseRepository: { getLearnerCourse: mocks.getLearnerCourse } }))
vi.mock('@/features/learning/learner-quiz-repository', () => ({ learnerQuizRepository: { getQuizForLearner: mocks.getQuizForLearner } }))
vi.mock('@/features/learning/lesson-media-source', () => ({ courseVideoSource: mocks.courseVideoSource }))
vi.mock('@/lib/aws/storage', () => ({ createMediaReadUrl: mocks.createMediaReadUrl }))
vi.mock('@/features/learning/incident-actions', () => ({ startIncidentQuiz: vi.fn() }))
vi.mock('@/features/learning/learner-quiz-actions', () => ({}))

import IncidentPage, { generateMetadata } from './page'

const params = (slug = INCIDENT_COURSE.slug) => ({ params: Promise.resolve({ slug }) })
const FORBIDDEN = /\b(course|courses|enrol|enroll|enrolled|enrolment|enrollment|trainer|trainers|level|levels|certificate|certificates)\b/i

function visibleText(container: HTMLElement) {
  const clone = container.cloneNode(true) as HTMLElement
  clone.querySelectorAll('script').forEach((script) => script.remove())
  const attributes = [...clone.querySelectorAll('*')].flatMap((element) => ['aria-label', 'title', 'alt', 'placeholder'].map((name) => element.getAttribute(name) ?? ''))
  return `${clone.textContent ?? ''} ${attributes.join(' ')}`
}

function jsonLd(container: HTMLElement) {
  return JSON.parse(container.querySelector('script[type="application/ld+json"]')!.textContent!)
}

/**
 * Everything the server hands on for a page: every element's props in the tree the page returns, the server
 * components' own props included (stricter than the RSC flight payload, which carries only client components' props).
 */
function serializedTree(node: ReactNode): string {
  const seen = new WeakSet<object>()
  return JSON.stringify(node, (key, value) => {
    if (typeof value === 'function') return value.name ? `[fn ${value.name}]` : '[fn]'
    if (value && typeof value === 'object') {
      if (seen.has(value)) return '[seen]'
      seen.add(value)
      if (isValidElement(value)) return { type: typeof value.type === 'string' ? value.type : '[component]', props: value.props }
    }
    return value
  })
}

/** What a signed-out visitor must never be sent: the video address, captions, article text and what to learn. */
const MEMBERS_ONLY = [
  'learning/made-up/video.mp4', 'media.example', '/api/learn/captions/', 'video.vtt', '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444', 'Timeline', '0412 alarm', 'Correction to the video', 'The official report says she was alongside.',
  'Keep fuel lines lagged', 'Check the shields on hot surfaces', 'Know when to stop the fuel pumps', 'What happened and what to learn',
]

const summaryOf = (incident: ReturnType<typeof madeUpIncident>) => ({ course: incident.course, facts: incident.facts })

afterEach(() => cleanup())

describe('/learn/incidents/[slug] (26 Dec, members only)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Most tests are a signed-in member; the signed-out tests say so.
    mocks.getVerifiedUser.mockResolvedValue({ id: 'profile-1' })
    mocks.getPublishedIncidentSummary.mockImplementation(async (slug: string) => (slug === INCIDENT_COURSE.slug ? summaryOf(madeUpIncident()) : null))
    mocks.getPublishedIncident.mockImplementation(async (slug: string) => (slug === INCIDENT_COURSE.slug ? madeUpIncident() : null))
    mocks.memberQuizAccess.mockResolvedValue(null)
    mocks.getLearnerCourse.mockResolvedValue(null)
    mocks.getQuizForLearner.mockResolvedValue(null)
    mocks.courseVideoSource.mockResolvedValue({ url: 'https://media.example/video.mp4?signed', expiresAt: null })
    mocks.createMediaReadUrl.mockImplementation(async (path: string) => `https://media.example/${path}?signed`)
  })

  it('shows a signed-in member the full article whole, under "What happened and what to learn" (named test 1, website half)', async () => {
    const { container } = render(await IncidentPage(params()))
    const section = screen.getByRole('region', { name: 'What happened and what to learn' })
    const article = within(section).getByTestId('incident-article')
    for (const part of ['What happened', 'Timeline', '0412 alarm', '0415 muster', '0440 fire out', 'Correction to the video', 'The official report says she was alongside.', 'Keep fuel lines lagged']) {
      expect(article).toHaveTextContent(part)
    }
    expect(within(article).getAllByRole('listitem')).toHaveLength(3)
    // The description is only the short intro, above the video.
    expect(screen.getByText(INCIDENT_COURSE.description)).toBeInTheDocument()
    expect(container.querySelector('h1')).toHaveTextContent(INCIDENT_COURSE.title)
  })

  it('shows a signed-out visitor only the cover, title, type, intro, key facts, Share and the sign-up box', async () => {
    mocks.getVerifiedUser.mockResolvedValue(null)
    const { container } = render(await IncidentPage(params()))
    const path = `%2Flearn%2Fincidents%2F${INCIDENT_COURSE.slug}`
    expect(container.querySelector('h1')).toHaveTextContent(INCIDENT_COURSE.title)
    expect(screen.getByText('Engine room fire')).toBeInTheDocument()
    expect(screen.getByText(INCIDENT_COURSE.description)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: `${INCIDENT_COURSE.title}: cover image` })).toHaveAttribute('src', '/api/learning-media/learning/made-up/cover.jpg')
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Key facts' })).getByText('Mobile, USA')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /NTSB MIR-26-08/ })).toBeInTheDocument()

    const box = screen.getByRole('region', { name: 'Sign up free to watch the full video' })
    expect(box).toHaveClass('incident-members-only')
    expect(within(box).getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', `/auth/sign-up?next=${path}`)
    expect(within(box).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', `/auth/sign-in?next=${path}`)

    // Nothing members only: no video, captions, what to learn, article or quiz.
    expect(container.querySelector('video, track, iframe')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Video' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'What to learn' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'What happened and what to learn' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Quiz' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Sign in to take the quiz/)).not.toBeInTheDocument()
  })

  it('never loads or sends the video address, captions or article text signed out, whatever the lessons\' "Free preview" mark: not in the HTML, the page tree, the page data or the metadata', async () => {
    mocks.getVerifiedUser.mockResolvedValue(null)
    const tree = await IncidentPage(params())
    // The session is checked before any lesson is read: signed out, none is.
    expect(mocks.getPublishedIncident).not.toHaveBeenCalled()
    expect(mocks.courseVideoSource).not.toHaveBeenCalled()
    expect(mocks.createMediaReadUrl).not.toHaveBeenCalled()
    expect(mocks.memberQuizAccess).not.toHaveBeenCalled()
    expect(mocks.getQuizForLearner).not.toHaveBeenCalled()

    const html = renderToString(tree)
    const payload = serializedTree(tree)
    const metadata = JSON.stringify(await generateMetadata(params()))
    for (const secret of MEMBERS_ONLY) {
      expect(html).not.toContain(secret)
      expect(payload).not.toContain(secret)
      expect(metadata).not.toContain(secret)
    }
    // The page itself is there (the control for the checks above).
    expect(html).toContain('Sign up free to watch the full video')
    expect(payload).toContain(INCIDENT_COURSE.title)
  })

  it('shows a signed-in member everything with no extra step: the video with captions, what to learn, the article and the quiz', async () => {
    const tree = await IncidentPage(params())
    const { container } = render(tree)
    const video = container.querySelector('video')!
    expect(video).toHaveAttribute('src', 'https://media.example/video.mp4?signed')
    expect(video.querySelector('track[kind="captions"]')).toHaveAttribute('src', '/api/learn/captions/33333333-3333-4333-8333-333333333333')
    expect(mocks.courseVideoSource).toHaveBeenCalledWith('learning/made-up/video.mp4', 'preview')
    expect(screen.getByRole('region', { name: 'Video' })).toHaveClass('incident-members-only')
    expect(screen.getByRole('region', { name: 'What to learn' })).toHaveTextContent('Check the shields on hot surfaces')
    expect(screen.getByTestId('incident-article')).toHaveTextContent('Correction to the video')
    expect(within(screen.getByRole('region', { name: 'Quiz' })).getByRole('button', { name: 'Take the quiz' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Sign up free to watch the full video' })).not.toBeInTheDocument()
    expect(mocks.getPublishedIncident).toHaveBeenCalledWith(INCIDENT_COURSE.slug)
    // The sign-in check came first.
    expect(mocks.getVerifiedUser.mock.invocationCallOrder[0]).toBeLessThan(mocks.getPublishedIncident.mock.invocationCallOrder[0]!)
    // The member's page holds what the signed-out one never does (the control for the test above).
    const html = renderToString(tree)
    for (const shown of ['media.example', '/api/learn/captions/33333333-3333-4333-8333-333333333333', 'Correction to the video', 'Check the shields on hot surfaces']) {
      expect(html).toContain(shown)
    }
  })

  it('describes the page to search engines as an Article not free to read without an account, never a Course or a video address (named test 5)', async () => {
    for (const user of [null, { id: 'profile-1' }]) {
      mocks.getVerifiedUser.mockResolvedValue(user)
      const { container } = render(await IncidentPage(params()))
      const data = jsonLd(container)
      expect(data).toMatchObject({
        '@type': 'Article',
        headline: INCIDENT_COURSE.title,
        datePublished: INCIDENT_COURSE.publishedAt,
        isAccessibleForFree: false,
        hasPart: { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.incident-members-only' },
        isPartOf: { '@type': 'CollectionPage', name: 'Incident Investigation' },
      })
      expect(data.url).toMatch(new RegExp(`/learn/incidents/${INCIDENT_COURSE.slug}$`))
      const text = JSON.stringify(data)
      expect(text).not.toMatch(/"Course"|CourseInstance|VideoObject|contentUrl|embedUrl/)
      for (const secret of MEMBERS_ONLY) expect(text).not.toContain(secret)
      expect(container.querySelector('.incident-members-only')).not.toBeNull()
      cleanup()
    }

    mocks.getPublishedIncident.mockClear()
    const metadata = await generateMetadata(params())
    expect(metadata).toMatchObject({
      title: `${INCIDENT_COURSE.title} · Incident Investigation`,
      description: INCIDENT_COURSE.description,
      alternates: { canonical: `/learn/incidents/${INCIDENT_COURSE.slug}` },
      openGraph: {
        type: 'article', siteName: 'Sea N Shore · Incident Investigation', title: `${INCIDENT_COURSE.title} · Incident Investigation`,
        url: `/learn/incidents/${INCIDENT_COURSE.slug}`, images: [{ url: '/api/learning-media/learning/made-up/cover.jpg' }],
      },
      twitter: { card: 'summary_large_image', title: `${INCIDENT_COURSE.title} · Incident Investigation` },
    })
    // Metadata reads the course row only, never the lessons.
    expect(mocks.getPublishedIncident).not.toHaveBeenCalled()
  })

  it('shows key facts, what to learn, Share and the source, and leaves out a missing fact', async () => {
    render(await IncidentPage(params()))
    const facts = screen.getByRole('region', { name: 'Key facts' })
    expect(within(facts).getByText('4 January 2025')).toBeInTheDocument()
    expect(within(facts).getByText('Mobile, USA')).toBeInTheDocument()
    expect(within(facts).getByText('Bulk carrier')).toBeInTheDocument()
    expect(within(facts).getByText('No injuries')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'What to learn' })).toHaveTextContent('Check the shields on hot surfaces')
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /NTSB MIR-26-08/ })).toHaveAttribute('href', 'https://www.ntsb.gov/made-up')
    cleanup()

    mocks.getPublishedIncident.mockResolvedValue(madeUpIncident({ facts: { place: 'Houston, USA' } }))
    mocks.getPublishedIncidentSummary.mockResolvedValue(summaryOf(madeUpIncident({ facts: { place: 'Houston, USA' } })))
    render(await IncidentPage(params()))
    const partial = screen.getByRole('region', { name: 'Key facts' })
    expect(within(partial).getAllByRole('term').map((term) => term.textContent)).toEqual(['Place'])
    cleanup()

    mocks.getPublishedIncident.mockResolvedValue(madeUpIncident({ facts: {} }))
    mocks.getPublishedIncidentSummary.mockResolvedValue(summaryOf(madeUpIncident({ facts: {} })))
    render(await IncidentPage(params()))
    expect(screen.queryByRole('region', { name: 'Key facts' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Source:/)).not.toBeInTheDocument()
  })

  it('never uses the words course, enrol, trainer, level or certificate, signed out or signed in', async () => {
    mocks.getVerifiedUser.mockResolvedValue(null)
    const signedOut = render(await IncidentPage(params()))
    expect(visibleText(signedOut.container)).not.toMatch(FORBIDDEN)
    cleanup()

    mocks.getVerifiedUser.mockResolvedValue({ id: 'profile-1' })
    const start = render(await IncidentPage(params()))
    expect(screen.getByRole('button', { name: 'Take the quiz' })).toBeInTheDocument()
    expect(visibleText(start.container)).not.toMatch(FORBIDDEN)
    // Every word of the page data (the cover's storage address aside).
    const metadata = await generateMetadata(params())
    const words = JSON.stringify(metadata, (key, value) => (key === 'url' && typeof value === 'string' && value.startsWith('/api/learning-media/') ? '' : value))
    expect(words).not.toMatch(FORBIDDEN)
    expect(JSON.stringify(jsonLd(start.container))).not.toMatch(FORBIDDEN)
  })

  it('offers "Take the quiz" to a member who has not started it, and shows an existing result to one who has', async () => {
    mocks.getVerifiedUser.mockResolvedValue({ id: 'profile-1' })
    render(await IncidentPage(params()))
    expect(screen.getByRole('button', { name: 'Take the quiz' })).toBeInTheDocument()
    expect(mocks.memberQuizAccess).toHaveBeenCalledWith('profile-1', INCIDENT_COURSE.id)
    expect(mocks.getQuizForLearner).not.toHaveBeenCalled()
    cleanup()

    mocks.memberQuizAccess.mockResolvedValue('open')
    mocks.getQuizForLearner.mockResolvedValue({
      id: 'quiz-1', lessonId: '55555555-5555-4555-8555-555555555555', passPercentage: 70, instructions: null, maxAttempts: null, attemptsUsed: 1, questions: [],
      attemptHistory: [{ attemptNumber: 1, score: 4, totalQuestions: 5, percentage: 80, passed: true, submittedAt: '2026-12-21T00:00:00.000Z' }],
    })
    const { container } = render(await IncidentPage(params()))
    expect(screen.getByText('Your result: 4/5, passed')).toBeInTheDocument()
    expect(mocks.getQuizForLearner).toHaveBeenCalledWith('profile-1', INCIDENT_COURSE.slug, '55555555-5555-4555-8555-555555555555')
    expect(visibleText(container)).not.toMatch(FORBIDDEN)
  })

  it('says "Incident Investigation", never the old "Incidents", signed out and signed in, in the page and its titles', async () => {
    for (const user of [null, { id: 'profile-1' }]) {
      mocks.getVerifiedUser.mockResolvedValue(user)
      const { container } = render(await IncidentPage(params()))
      expect(screen.getByRole('link', { name: 'Back to Incident Investigation' })).toHaveAttribute('href', '/learn/incidents')
      expect(visibleText(container)).not.toMatch(/\bIncidents\b|\bIncident\b(?! Investigation)/)
      cleanup()
    }
    const metadata = JSON.stringify(await generateMetadata(params()))
    expect(metadata).toContain('Incident Investigation')
    expect(metadata).not.toMatch(/\bIncidents\b|\bIncident\b(?! Investigation)/)
  })

  it('is not found for a real course or an unpublished incident', async () => {
    await expect(IncidentPage(params('sire-2-readiness'))).rejects.toThrow('NEXT_NOT_FOUND')
    expect(await generateMetadata(params('sire-2-readiness'))).toMatchObject({ robots: { index: false } })
  })
})
