import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INCIDENT_COURSE, madeUpIncident } from '@/features/learning/incident-test-fixtures'

const mocks = vi.hoisted(() => ({
  getVerifiedUser: vi.fn(),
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
  incidentRepository: { getPublishedIncident: mocks.getPublishedIncident, memberQuizAccess: mocks.memberQuizAccess },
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

afterEach(() => cleanup())

describe('/learn/incidents/[slug] (26 Dec)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getVerifiedUser.mockResolvedValue(null)
    mocks.getPublishedIncident.mockImplementation(async (slug: string) => (slug === INCIDENT_COURSE.slug ? madeUpIncident() : null))
    mocks.memberQuizAccess.mockResolvedValue(null)
    mocks.getLearnerCourse.mockResolvedValue(null)
    mocks.getQuizForLearner.mockResolvedValue(null)
    mocks.courseVideoSource.mockResolvedValue({ url: 'https://media.example/video.mp4?signed', expiresAt: null })
    mocks.createMediaReadUrl.mockImplementation(async (path: string) => `https://media.example/${path}?signed`)
  })

  it('shows the full article whole on the incident page, under "What happened and what to learn" (named test 1, website half)', async () => {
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

  it('lets a signed-out visitor watch the video with captions and read the article with Free preview off, while the quiz stays signed-in only (named test 2)', async () => {
    // madeUpIncident's lessons are open by the incident rule; none of them is marked Free preview.
    const { container } = render(await IncidentPage(params()))
    const video = container.querySelector('video')!
    expect(video).toHaveAttribute('src', 'https://media.example/video.mp4?signed')
    expect(video.querySelector('track[kind="captions"]')).toHaveAttribute('src', '/api/learn/captions/33333333-3333-4333-8333-333333333333')
    expect(mocks.courseVideoSource).toHaveBeenCalledWith('learning/made-up/video.mp4', 'preview')
    expect(screen.getByTestId('incident-article')).toHaveTextContent('Correction to the video')

    const quiz = screen.getByRole('region', { name: 'Quiz' })
    expect(within(quiz).getByRole('link', { name: 'Sign in to take the quiz' })).toHaveAttribute('href', `/auth/sign-in?next=%2Flearn%2Fincidents%2F${INCIDENT_COURSE.slug}`)
    // No quiz content or answers are read for a signed-out visitor.
    expect(mocks.getQuizForLearner).not.toHaveBeenCalled()
    expect(mocks.memberQuizAccess).not.toHaveBeenCalled()
    expect(within(quiz).queryByRole('radio')).not.toBeInTheDocument()
  })

  it('describes the page to search engines as a VideoObject and an Article, never a Course (named test 5)', async () => {
    const { container } = render(await IncidentPage(params()))
    const data = jsonLd(container)
    const types = data['@graph'].map((node: { '@type': string }) => node['@type'])
    expect(types).toEqual(['VideoObject', 'Article'])
    expect(JSON.stringify(data)).not.toMatch(/"Course"|CourseInstance/)
    expect(data['@graph'][0]).toMatchObject({ name: INCIDENT_COURSE.title, duration: 'PT10M', uploadDate: INCIDENT_COURSE.publishedAt })
    expect(data['@graph'][1]).toMatchObject({ headline: INCIDENT_COURSE.title, datePublished: INCIDENT_COURSE.publishedAt })
    expect(data['@graph'][1].url).toMatch(new RegExp(`/learn/incidents/${INCIDENT_COURSE.slug}$`))

    const metadata = await generateMetadata(params())
    expect(metadata).toMatchObject({
      title: INCIDENT_COURSE.title,
      description: INCIDENT_COURSE.description,
      alternates: { canonical: `/learn/incidents/${INCIDENT_COURSE.slug}` },
      openGraph: { type: 'article', url: `/learn/incidents/${INCIDENT_COURSE.slug}`, images: [{ url: '/api/learning-media/learning/made-up/cover.jpg' }] },
      twitter: { card: 'summary_large_image' },
    })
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
    render(await IncidentPage(params()))
    const partial = screen.getByRole('region', { name: 'Key facts' })
    expect(within(partial).getAllByRole('term').map((term) => term.textContent)).toEqual(['Place'])
    cleanup()

    mocks.getPublishedIncident.mockResolvedValue(madeUpIncident({ facts: {} }))
    render(await IncidentPage(params()))
    expect(screen.queryByRole('region', { name: 'Key facts' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Source:/)).not.toBeInTheDocument()
  })

  it('never uses the words course, enrol, trainer, level or certificate, signed out or signed in', async () => {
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

  it('is not found for a real course or an unpublished incident', async () => {
    await expect(IncidentPage(params('sire-2-readiness'))).rejects.toThrow('NEXT_NOT_FOUND')
    expect(await generateMetadata(params('sire-2-readiness'))).toMatchObject({ robots: { index: false } })
  })
})
