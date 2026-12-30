import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { LearnerCourse } from '@/features/learning/learner-course-repository'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'
import { createMobileLearn, OPEN_ON_WEBSITE, type MobileLearnDependencies } from './learn'
import { createMobileLearnWork, type MobileLearnWorkDependencies } from './learn-work'

/**
 * Change B (owner, 30 Dec 2026): a course the member's organization gave them from its private training plan that is
 * not in the app answers "Open this course on the website" (same 404, added fields). Every other course: unchanged.
 * Placeholders only.
 */
const viewer: AwsVerifiedUser = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const LESSON = '00000000-0000-4000-8000-0000000000b1'

function course(slug: string, overrides: Partial<MarketplaceCourse> = {}): MarketplaceCourse {
  return {
    id: `id-${slug}`, mentorId: 'placeholder-mentor', mentorName: 'Placeholder', slug, title: `Course ${slug}`, subtitle: null, description: '',
    category: 'Safety', level: 'beginner', language: 'English', thumbnailPath: null, trailerPath: null, learningOutcomes: [],
    requirements: [], targetAudience: [], certificateEnabled: true, courseFormat: 'recorded', accessType: 'free', priceMinor: 0,
    currency: 'INR', publishedAt: '2026-11-01T00:00:00Z', ...overrides,
  }
}

function setup(given: string[], withCheck = true) {
  const catalog = [course('free-one'), course('paid-one', { accessType: 'paid', priceMinor: 99900 })]
  const includedOnWebsite = vi.fn(async (_learnerId: string, slug: string) => given.includes(slug))
  const deps = {
    getPublishedCourseBySlug: vi.fn(async (slug: string) => catalog.find((item) => item.slug === slug) ?? null),
    getLearnerCourse: vi.fn(async () => null as LearnerCourse | null),
    readUrl: vi.fn(async () => null),
    siteOrigin: () => 'https://placeholder.example',
    ...(withCheck ? { includedOnWebsite } : {}),
  } as unknown as MobileLearnDependencies
  return { learn: createMobileLearn(deps), includedOnWebsite }
}

const progressRequest = (slug: string) => new Request('https://placeholder.example/api/mobile/v1/learn/progress', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'complete', slug, lessonId: LESSON }),
})

const BEFORE = { error: { code: 'not_found', message: 'This course isn’t available in the app.' } }
const AFTER = {
  error: { code: 'not_found', message: OPEN_ON_WEBSITE },
  openOnWebsite: true,
  message: 'Open this course on the website',
  url: 'https://placeholder.example/learn/courses/paid-one',
}

describe('a course given from a private training plan that is not in the app', () => {
  it('answers "Open this course on the website" on the course, lesson and progress routes, with the same 404', async () => {
    const { learn, includedOnWebsite } = setup(['paid-one'])
    for (const response of [
      await learn.course(viewer, 'paid-one'),
      await learn.lesson(viewer, 'paid-one', LESSON),
      await learn.progress(viewer, progressRequest('paid-one')),
    ]) {
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual(AFTER)
    }
    expect(includedOnWebsite).toHaveBeenCalledWith(viewer.id, 'paid-one')
  })

  it('leaves every other course exactly as before', async () => {
    const { learn } = setup([])
    const response = await learn.lesson(viewer, 'paid-one', LESSON)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual(BEFORE)

    // An app course never asks.
    const free = setup(['free-one'])
    expect((await free.learn.lesson(viewer, 'free-one', LESSON)).status).toBe(403)
    expect(free.includedOnWebsite).not.toHaveBeenCalled()

    // Without the check (or when it fails), the old answer.
    const without = setup(['paid-one'], false)
    expect(await (await without.learn.course(viewer, 'paid-one')).json()).toEqual(BEFORE)
    const failing = setup([])
    failing.includedOnWebsite.mockRejectedValueOnce(new Error('down'))
    expect(await (await failing.learn.course(viewer, 'paid-one')).json()).toEqual(BEFORE)
  })
})

describe('the app’s quiz and assignment routes for such a course', () => {
  function work(given: string[], withCheck = true) {
    const catalog = [course('free-one'), course('paid-one', { accessType: 'paid', priceMinor: 99900 })]
    const includedOnWebsite = vi.fn(async (_learnerId: string, slug: string) => given.includes(slug))
    const deps = {
      getPublishedCourseBySlug: vi.fn(async (slug: string) => catalog.find((item) => item.slug === slug) ?? null),
      getQuiz: vi.fn(async () => null),
      getAssignment: vi.fn(async () => null),
      getLearnerCourse: vi.fn(async () => null),
      ...(withCheck ? { includedOnWebsite, siteOrigin: () => 'https://placeholder.example' } : {}),
    } as unknown as MobileLearnWorkDependencies
    return { learnWork: createMobileLearnWork(deps), includedOnWebsite }
  }
  const answers = (slug: string) => new Request('https://placeholder.example/api/mobile/v1/learn/answers', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'quiz_start', slug, lessonId: LESSON }),
  })
  const upload = new Request('https://placeholder.example/api/mobile/v1/learn/courses/paid-one/lessons/x/assignment/uploads', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
  })

  it('answer "Open this course on the website" on the quiz, assignment, upload and answers routes, with the same 404', async () => {
    const { learnWork } = work(['paid-one'])
    for (const response of [
      await learnWork.quiz(viewer, 'paid-one', LESSON),
      await learnWork.assignment(viewer, 'paid-one', LESSON),
      await learnWork.upload(viewer, 'paid-one', LESSON, upload),
      await learnWork.answers(viewer, answers('paid-one')),
    ]) {
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual(AFTER)
    }
  })

  it('leave every other course as before', async () => {
    const { learnWork } = work([])
    expect(await (await learnWork.quiz(viewer, 'paid-one', LESSON)).json()).toEqual(BEFORE)
    const without = work(['paid-one'], false)
    expect(await (await without.learnWork.assignment(viewer, 'paid-one', LESSON)).json()).toEqual(BEFORE)
    const free = work(['free-one'])
    expect((await free.learnWork.quiz(viewer, 'free-one', LESSON)).status).toBe(403)
    expect(free.includedOnWebsite).not.toHaveBeenCalled()
  })
})
