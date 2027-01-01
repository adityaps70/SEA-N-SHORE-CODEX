import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { LearnerCourseEnrollment } from '@/features/learning/enrollment-repository'
import type { LearnerCourse, LearnerLesson } from '@/features/learning/learner-course-repository'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'
import { createCourseRatingRepository } from '@/features/learning/course-rating-repository'
import { createNetworkRepository } from '@/features/network/repository'
import { articleBlocks, createMobileLearn, type MobileLearnDependencies } from './learn'

const viewer: AwsVerifiedUser = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const L1 = '00000000-0000-4000-8000-0000000000b1'
const L2 = '00000000-0000-4000-8000-0000000000b2'
const L3 = '00000000-0000-4000-8000-0000000000b3'

function course(slug: string, overrides: Partial<MarketplaceCourse> = {}): MarketplaceCourse {
  return {
    id: `id-${slug}`, mentorId: 'm1', mentorName: 'Ocean Academy', slug, title: `Course ${slug}`, subtitle: null,
    description: 'Basics of ballast water management.', category: 'Safety', level: 'beginner', language: 'English',
    thumbnailPath: `learning/u/${slug}/course_thumbnail/t.jpg`, trailerPath: null, learningOutcomes: ['Know the convention'],
    requirements: [], targetAudience: ['Deck officers'], certificateEnabled: true, courseFormat: 'recorded',
    accessType: 'free', priceMinor: 0, currency: 'INR', publishedAt: '2026-11-01T00:00:00Z',
    ...overrides,
  }
}

function lesson(id: string, overrides: Partial<LearnerLesson> = {}): LearnerLesson {
  return {
    id, title: `Lesson ${id.slice(-2)}`, lessonType: 'video', position: 1, summary: null, articleBody: null, articleFormat: 'html',
    assetPath: `learning/u/c/lesson/${id}.mp4`, externalUrl: null, durationSeconds: 300, isPreview: false, isDownloadable: false,
    isPublished: true, releaseMode: 'immediate', releaseAt: null, dripDelayDays: null, prerequisiteLessonId: null,
    completionRule: 'media_percentage', completionThreshold: 90, maxAttempts: null, embedKind: null, isAvailable: true,
    lockReason: null, completed: false, completedAt: null, lastPositionSeconds: 42, viewedAt: null, mediaPercent: 0, attemptsUsed: 0,
    assignment: null, scorm: null,
    ...overrides,
  } as LearnerLesson
}

const learnerCourse = {
  enrollmentId: 'e1', enrollmentStatus: 'active', courseId: 'id-ballast', slug: 'ballast', title: 'Course ballast',
  completedLessons: 1, totalLessons: 3, progressPercent: 33, accessExpired: false,
  sections: [{ id: 's1', title: 'Introduction', position: 1, lessons: [
    lesson(L1),
    lesson(L2, { lessonType: 'quiz', assetPath: null, completionRule: 'quiz_pass' } as Partial<LearnerLesson>),
    lesson(L3, { lessonType: 'article', assetPath: null, completionRule: 'view', isAvailable: false, lockReason: 'prerequisite' } as Partial<LearnerLesson>),
  ] }],
} as unknown as LearnerCourse

function setup(overrides: Partial<MobileLearnDependencies> = {}) {
  const catalog = [course('ballast'), course('paid', { accessType: 'paid', priceMinor: 99900 }), course('live', { courseFormat: 'live_cohort' })]
  const deps: MobileLearnDependencies = {
    listPublishedCourses: vi.fn(async () => catalog),
    getPublishedCourseBySlug: vi.fn(async (slug: string) => catalog.find((item) => item.slug === slug) ?? null),
    getOverview: vi.fn(async () => ({ sections: [{ title: 'Introduction', lessonCount: 3 }], lessonCount: 3, durationSeconds: 900, learnerCount: 12, publisher: null })),
    listEnrollments: vi.fn(async () => [
      { enrollmentId: 'e1', enrollmentStatus: 'active', courseId: 'id-ballast', slug: 'ballast', title: 'Course ballast', subtitle: null, category: 'Safety', level: 'beginner', language: 'English', thumbnailPath: null, courseFormat: 'recorded', certificateEnabled: true, mentorName: 'Ocean Academy', totalLessons: 3, completedLessons: 1, progressPercent: 33 },
      { enrollmentId: 'e2', enrollmentStatus: 'active', courseId: 'id-paid', slug: 'paid', title: 'Course paid', subtitle: null, category: 'Safety', level: 'beginner', language: 'English', thumbnailPath: null, courseFormat: 'recorded', certificateEnabled: true, mentorName: 'Ocean Academy', totalLessons: 3, completedLessons: 0, progressPercent: 0 },
    ] as unknown as LearnerCourseEnrollment[]),
    getLearnerCourse: vi.fn(async () => learnerCourse),
    canEnroll: vi.fn(async () => true),
    enrollFree: vi.fn(async () => ({ enrollmentId: 'e1', alreadyEnrolled: false })),
    completeLesson: vi.fn(async () => ({ progressPercent: 67, enrollmentCompleted: false })),
    savePosition: vi.fn(async () => ({ completed: true })),
    videoSource: vi.fn(async () => ({ url: 'https://media.example/v.mp4', expiresAt: '2026-12-17T10:20:00Z', stream: { hls: 'https://media.example/v.m3u8' } })),
    readUrl: vi.fn(async (path: string) => `https://media.example/${path}`),
    siteOrigin: () => 'https://seanshore.example',
    now: () => new Date('2026-12-17T10:00:00Z'),
    getRecommendedCourses: vi.fn(async () => null),
    getLearnersAlsoTook: vi.fn(async () => null),
    getPublicReviews: vi.fn(async () => ({ averageRating: null, reviewCount: 0, reviews: [] })),
    getReviewEligibility: vi.fn(async () => ({ canReview: false, reason: 'not_enrolled' as const, progressPercent: 0, review: null })),
    blockedAmong: vi.fn(async () => new Set<string>()),
    getResumeCourse: vi.fn(async () => null),
    listAnnouncements: vi.fn(async () => []),
    getDiscussion: vi.fn(async () => null),
    openDiscussion: vi.fn(async () => ({ slug: 'ballast-learners', granted: false })),
    ...overrides,
  }
  return { learn: createMobileLearn(deps), deps }
}

const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`)
const post = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/learn/progress', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

describe('mobile learn: courses', () => {
  it('lists free recorded courses only, never a price, and the member’s own free courses', async () => {
    const { learn } = setup()
    const body = await (await learn.list(viewer, get('learn/courses'))).json()
    expect(body.courses.map((item: { slug: string }) => item.slug)).toEqual(['ballast'])
    expect(body.myCourses.map((item: { slug: string }) => item.slug)).toEqual(['ballast'])
    expect(body.courses[0]).toEqual({
      id: 'id-ballast', slug: 'ballast', title: 'Course ballast', subtitle: null, category: 'Safety', level: 'beginner', language: 'English',
      publisherName: 'Ocean Academy', thumbnailUrl: 'https://media.example/learning/u/ballast/course_thumbnail/t.jpg', certificate: true,
    })
    expect(JSON.stringify(body)).not.toMatch(/price|currency|99900|INR/i)
  })

  it('shows a free course with the member’s curriculum; paid and live courses are not found', async () => {
    const { learn } = setup()
    const body = await (await learn.course(viewer, 'ballast')).json()
    expect(body.course.enrollment).toEqual({ status: 'active', completedLessons: 1, totalLessons: 3, progressPercent: 33, accessEnded: false })
    expect(body.course.curriculum[0].lessons.map((item: { type: string; available: boolean; lockMessage: string | null }) => [item.type, item.available, item.lockMessage])).toEqual([
      ['video', true, null], ['website', true, null], ['article', false, 'Complete the earlier lesson it needs first.'],
    ])
    expect(JSON.stringify(body)).not.toMatch(/price|currency/i)
    for (const slug of ['paid', 'live', 'missing', 'Bad Slug']) {
      expect((await learn.course(viewer, slug)).status).toBe(404)
    }
  })

  it('enrols in a free course only, with the website’s refusals', async () => {
    const { learn, deps } = setup()
    expect(await (await learn.enroll(viewer, 'ballast')).json()).toEqual({ enrolled: true, alreadyEnrolled: false })
    expect(deps.enrollFree).toHaveBeenCalledWith(viewer.id, 'id-ballast')
    expect((await learn.enroll(viewer, 'paid')).status).toBe(404)
    expect(deps.enrollFree).toHaveBeenCalledTimes(1)
    const blocked = setup({ canEnroll: vi.fn(async () => false) })
    expect((await blocked.learn.enroll(viewer, 'ballast')).status).toBe(403)
    const revoked = setup({ enrollFree: vi.fn(async () => { throw new Error('enrollment_revoked') }) })
    expect((await (await revoked.learn.enroll(viewer, 'ballast')).json()).error.message).toBe('Your access to this course has been revoked. Please contact Sea N Shore support.')
  })
})

describe('mobile learn: lessons', () => {
  it('gives an open video with its signed source, resume point and watermark', async () => {
    const { learn, deps } = setup()
    const body = await (await learn.lesson(viewer, 'ballast', L1)).json()
    expect(body.lesson).toMatchObject({
      typeLabel: 'Video', completion: 'media', url: `https://seanshore.example/learn/courses/ballast/learn?lesson=${L1}`,
      content: { type: 'video', url: 'https://media.example/v.mp4', hlsUrl: 'https://media.example/v.m3u8', resumeAt: 42, watermark: 'SNS-0A1B2C3D · 17 Dec 2026' },
    })
    expect(deps.videoSource).toHaveBeenCalledWith(`learning/u/c/lesson/${L1}.mp4`, 'lesson')
  })

  it('marks quizzes as an app task (the website for older apps), refuses a locked lesson and a member not enrolled', async () => {
    const { learn, deps } = setup()
    expect((await (await learn.lesson(viewer, 'ballast', L2)).json()).lesson).toMatchObject({
      task: 'quiz', completion: 'website', content: { type: 'website', reason: 'Quizzes are taken on the website for now.' },
    })
    expect((await (await learn.lesson(viewer, 'ballast', L1)).json()).lesson.task).toBeNull()
    const locked = await learn.lesson(viewer, 'ballast', L3)
    expect(locked.status).toBe(403)
    expect((await locked.json()).error.message).toBe('Complete the earlier lesson it needs first.')
    expect(deps.readUrl).not.toHaveBeenCalledWith(expect.stringContaining(L3), expect.anything())
    const stranger = setup({ getLearnerCourse: vi.fn(async () => null) })
    expect((await (await stranger.learn.lesson(viewer, 'ballast', L1)).json()).error.message).toBe('Start this course to open its lessons.')
    expect(stranger.deps.videoSource).not.toHaveBeenCalled()
  })

  it('completes a lesson and saves playback, for app courses only', async () => {
    const { learn, deps } = setup()
    expect(await (await learn.progress(viewer, post({ action: 'complete', slug: 'ballast', lessonId: L3 }))).json()).toEqual({ completed: true, progressPercent: 67, courseCompleted: false })
    expect(deps.completeLesson).toHaveBeenCalledWith(viewer.id, 'ballast', L3)
    expect(await (await learn.progress(viewer, post({ action: 'position', slug: 'ballast', lessonId: L1, positionSeconds: 280, durationSeconds: 300, watchedSeconds: 275 }))).json()).toEqual({ saved: true, completed: true })
    expect(deps.savePosition).toHaveBeenCalledWith(viewer.id, 'ballast', L1, 280, 300, 275)
    expect((await learn.progress(viewer, post({ action: 'complete', slug: 'paid', lessonId: L1 }))).status).toBe(404)
    expect((await learn.progress(viewer, post({ action: 'complete', slug: 'ballast', lessonId: 'nope' }))).status).toBe(400)
    const refused = setup({ completeLesson: vi.fn(async () => { throw new Error('lesson_not_accessible') }) })
    expect((await refused.learn.progress(viewer, post({ action: 'complete', slug: 'ballast', lessonId: L2 }))).status).toBe(403)
  })
})

describe('article blocks', () => {
  it('lays an article out as headings, paragraphs, list items and signed course images; nothing else gets through', async () => {
    const html = '<h2>Ballast &amp; stability</h2><p>Keep <strong>trim</strong> in mind.<br>Always.</p><ul><li>Check tanks</li><li>Log it</li></ul>'
      + '<p><img data-storage-path="learning/u1/11111111-1111-4111-8111-111111111111/lesson_image/22222222-2222-4222-8222-222222222222.png" alt="Tank plan"></p><script>alert(1)</script><blockquote>Safety first</blockquote>'
    const blocks = await articleBlocks(html, 'html', async (path) => `https://media.example/${path}`)
    expect(blocks).toEqual([
      { kind: 'heading', text: 'Ballast & stability' },
      { kind: 'paragraph', text: 'Keep trim in mind.\nAlways.' },
      { kind: 'item', text: 'Check tanks' },
      { kind: 'item', text: 'Log it' },
      { kind: 'image', url: 'https://media.example/learning/u1/11111111-1111-4111-8111-111111111111/lesson_image/22222222-2222-4222-8222-222222222222.png', alt: 'Tank plan' },
      { kind: 'quote', text: 'Safety first' },
    ])
    expect(await articleBlocks('First part.\n\nSecond part.', 'plain', async () => null)).toEqual([
      { kind: 'paragraph', text: 'First part.' }, { kind: 'paragraph', text: 'Second part.' },
    ])
  })
})

const TODAY_SUMMARY = {
  id: 'id-ballast', slug: 'ballast', title: 'Course ballast', subtitle: null, category: 'Safety', level: 'beginner', language: 'English',
  publisherName: 'Ocean Academy', thumbnailUrl: 'https://media.example/learning/u/ballast/course_thumbnail/t.jpg', certificate: true,
}
const NEW_LIST_FIELDS = ['categories', 'recommended', 'resume']
const NEW_COURSE_FIELDS = ['trailer', 'publisher', 'alsoTook', 'rating', 'discussion', 'aboutTrainer']
const without = (value: Record<string, unknown>, keys: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)))

describe('mobile learn: parity F1 and F3 on the course list', () => {
  it('answers exactly as before when neither q nor category is sent, plus only the new fields', async () => {
    const { learn } = setup()
    const body = await (await learn.list(viewer, get('learn/courses'))).json()
    expect(Object.keys(body).sort()).toEqual(['categories', 'courses', 'myCourses', 'recommended', 'resume'])
    // Today's answer, field for field.
    expect(without(body, NEW_LIST_FIELDS)).toEqual({
      courses: [TODAY_SUMMARY],
      myCourses: [{ ...TODAY_SUMMARY, thumbnailUrl: null, status: 'active', completedLessons: 1, totalLessons: 3, progressPercent: 33, group: 'in_progress' }],
    })
    expect(body.myCourses.map((item: Record<string, unknown>) => without(item, ['group']))).toEqual([
      { ...TODAY_SUMMARY, thumbnailUrl: null, status: 'active', completedLessons: 1, totalLessons: 3, progressPercent: 33 },
    ])
    // Incidents (26 Dec) are their own section in the app too, not a course category.
    expect(body.categories).toEqual(['Deck', 'Engine', 'Tankers', 'LNG/LPG', 'Offshore', 'SIRE 2.0', 'Safety', 'Maritime Law', 'Leadership', 'Human Factors', 'Shore Careers', 'Mental Health', 'Exams & Assessments'])
    expect(body.recommended).toBeNull()
    expect(body.resume).toBeNull()
    const q = await (await setup().learn.list(viewer, get('learn/courses?q=ballast'))).json()
    expect(without(q, NEW_LIST_FIELDS)).toEqual({ courses: [TODAY_SUMMARY], myCourses: [] })
  })

  it('filters by category like the website: no My courses, no recommendations, no Continue card', async () => {
    const { learn, deps } = setup()
    const body = await (await learn.list(viewer, get('learn/courses?category=%20Safety%20'))).json()
    expect(deps.listPublishedCourses).toHaveBeenCalledWith({ search: null, category: 'Safety' })
    expect(body.myCourses).toEqual([])
    expect(body.recommended).toBeNull()
    expect(body.resume).toBeNull()
    expect(deps.listEnrollments).not.toHaveBeenCalled()
    expect(deps.getRecommendedCourses).not.toHaveBeenCalled()
    expect(deps.getResumeCourse).not.toHaveBeenCalled()
    // An old category the website still keeps selectable is added to the chips.
    const old = await (await learn.list(viewer, get('learn/courses?category=Navigation'))).json()
    expect(old.categories.at(-1)).toBe('Navigation')
    const tooLong = await learn.list(viewer, get(`learn/courses?category=${'x'.repeat(81)}`))
    expect(tooLong.status).toBe(400)
    expect((await tooLong.json()).error.message).toBe('No published courses match these filters yet.')
    // Without a category the repository is called exactly as before.
    await learn.list(viewer, get('learn/courses'))
    expect(deps.listPublishedCourses).toHaveBeenLastCalledWith({ search: null })
  })

  it('recommends only courses the app shows, with the website’s reason line', async () => {
    const recommendations = [
      { course: course('paid', { accessType: 'paid', priceMinor: 99900 }), score: 9, reason: 'For your department' },
      { course: course('ballast'), score: 5, reason: 'Popular with members in your rank' },
      { course: course('live', { courseFormat: 'live_cohort' }), score: 3, reason: 'For your department' },
    ]
    const { learn, deps } = setup({ getRecommendedCourses: vi.fn(async () => recommendations) })
    const body = await (await learn.list(viewer, get('learn/courses'))).json()
    expect(deps.getRecommendedCourses).toHaveBeenCalledWith(viewer.id)
    expect(body.recommended).toEqual([{ ...TODAY_SUMMARY, reason: 'Popular with members in your rank' }])
    expect(JSON.stringify(body.recommended)).not.toMatch(/price|99900/i)
    const failing = setup({ getRecommendedCourses: vi.fn(async () => { throw new Error('down') }) })
    expect((await (await failing.learn.list(viewer, get('learn/courses'))).json()).recommended).toBeNull()
  })

  it('gives the website’s Continue card for an app course, and groups My courses', async () => {
    const next = { enrollmentId: 'e1', slug: 'ballast', title: 'Course ballast', point: { kind: 'next' as const, lesson: lesson(L2, { title: 'Port and starboard' }), position: 2, total: 3 } }
    const { learn, deps } = setup({ getResumeCourse: vi.fn(async () => next) })
    expect((await (await learn.list(viewer, get('learn/courses'))).json()).resume).toEqual({
      slug: 'ballast', title: 'Course ballast', kind: 'next', lesson: { id: L2, title: 'Port and starboard', typeLabel: 'Video' }, position: 2, total: 3, opensAt: null,
    })
    expect(deps.getResumeCourse).toHaveBeenCalledWith(viewer.id)

    const waiting = setup({ getResumeCourse: vi.fn(async () => ({ ...next, point: { kind: 'waiting' as const, opensAt: new Date('2027-01-05T00:00:00Z'), total: 3 } })) })
    expect((await (await waiting.learn.list(viewer, get('learn/courses'))).json()).resume).toEqual({
      slug: 'ballast', title: 'Course ballast', kind: 'waiting', lesson: null, position: null, total: 3, opensAt: '2027-01-05T00:00:00.000Z',
    })
    const done = setup({ getResumeCourse: vi.fn(async () => ({ ...next, point: { kind: 'all_done' as const, total: 3 } })) })
    expect((await (await done.learn.list(viewer, get('learn/courses'))).json()).resume).toMatchObject({ kind: 'all_done', lesson: null, total: 3 })

    // A paid or live course, a course without lessons or a failure: no card (the website shows paid courses there).
    for (const resume of [{ ...next, slug: 'paid' }, { ...next, slug: 'live' }, { ...next, point: { kind: 'empty' as const } }]) {
      const other = setup({ getResumeCourse: vi.fn(async () => resume) })
      expect((await (await other.learn.list(viewer, get('learn/courses'))).json()).resume).toBeNull()
    }
    const failing = setup({ getResumeCourse: vi.fn(async () => { throw new Error('down') }) })
    expect((await (await failing.learn.list(viewer, get('learn/courses'))).json()).resume).toBeNull()

    const completed = setup({ listEnrollments: vi.fn(async () => [{ enrollmentId: 'e1', enrollmentStatus: 'completed', courseId: 'id-ballast', slug: 'ballast', title: 'Course ballast', subtitle: null, category: 'Safety', level: 'beginner', language: 'English', thumbnailPath: null, courseFormat: 'recorded', certificateEnabled: true, mentorName: 'Ocean Academy', totalLessons: 3, completedLessons: 3, progressPercent: 100 }] as unknown as LearnerCourseEnrollment[]) })
    expect((await (await completed.learn.list(viewer, get('learn/courses'))).json()).myCourses[0].group).toBe('completed')
  })
})

describe('mobile learn: parity F1 and F3 on the course page', () => {
  it('answers exactly as before, plus only the new fields', async () => {
    const { learn } = setup()
    const { course: result } = await (await learn.course(viewer, 'ballast')).json()
    expect(without(result, NEW_COURSE_FIELDS)).toEqual({
      ...TODAY_SUMMARY,
      description: 'Basics of ballast water management.', learningOutcomes: ['Know the convention'], requirements: [], targetAudience: ['Deck officers'],
      lessonCount: 3, durationSeconds: 900, learnerCount: 12, outline: [{ title: 'Introduction', lessonCount: 3 }],
      enrollment: { status: 'active', completedLessons: 1, totalLessons: 3, progressPercent: 33, accessEnded: false },
      curriculum: [{ id: 's1', title: 'Introduction', lessons: [
        { id: L1, title: 'Lesson b1', typeLabel: 'Video', type: 'video', durationSeconds: 300, completed: false, available: true, lockMessage: null },
        { id: L2, title: 'Lesson b2', typeLabel: 'Quiz', type: 'website', durationSeconds: 300, completed: false, available: true, lockMessage: null },
        { id: L3, title: 'Lesson b3', typeLabel: 'Article', type: 'article', durationSeconds: 300, completed: false, available: false, lockMessage: 'Complete the earlier lesson it needs first.' },
      ] }],
      url: 'https://seanshore.example/learn/courses/ballast',
    })
    expect(result).toMatchObject({ trailer: null, publisher: null, alsoTook: null, rating: null, discussion: null })
  })

  it('adds the signed trailer, the publisher, “Learners also took” (app courses only), the rating and the discussion', async () => {
    const withTrailer = [course('ballast', { trailerPath: 'learning/u/ballast/trailer/t.mp4' })]
    const { learn, deps } = setup({
      getPublishedCourseBySlug: vi.fn(async (slug: string) => withTrailer.find((item) => item.slug === slug) ?? null),
      getOverview: vi.fn(async () => ({ sections: [], lessonCount: 3, durationSeconds: 900, learnerCount: 12, publisher: { kind: 'organization' as const, slug: 'ocean-academy' } })),
      getLearnersAlsoTook: vi.fn(async () => [course('paid', { accessType: 'paid', priceMinor: 99900 }), course('ballast')]),
      getPublicReviews: vi.fn(async () => ({ averageRating: 4.5, reviewCount: 2, reviews: [] })),
      getDiscussion: vi.fn(async () => ({ groupId: 'g1', name: 'Ballast learners', visibility: 'private' as const })),
    })
    const { course: result } = await (await learn.course(viewer, 'ballast')).json()
    expect(deps.videoSource).toHaveBeenCalledWith('learning/u/ballast/trailer/t.mp4', 'trailer')
    expect(result.trailer).toEqual({ url: 'https://media.example/v.mp4', hlsUrl: 'https://media.example/v.m3u8', expiresAt: '2026-12-17T10:20:00Z' })
    expect(result.publisher).toEqual({ kind: 'organization', slug: 'ocean-academy', name: 'Ocean Academy', label: 'Verified organization' })
    expect(result.alsoTook).toEqual([TODAY_SUMMARY])
    expect(deps.getLearnersAlsoTook).toHaveBeenCalledWith('id-ballast', viewer.id)
    expect(result.rating).toEqual({ average: 4.5, count: 2 })
    expect(result.discussion).toEqual({ name: 'Ballast learners' })
    expect(JSON.stringify(result)).not.toMatch(/price|99900|groupId|visibility/i)

    const trainer = setup({ getOverview: vi.fn(async () => ({ sections: [], lessonCount: 0, durationSeconds: 0, learnerCount: 0, publisher: { kind: 'person' as const, slug: 'capt-rao' } })) })
    expect((await (await trainer.learn.course(viewer, 'ballast')).json()).course.publisher).toEqual({ kind: 'trainer', slug: 'capt-rao', name: 'Ocean Academy', label: 'Verified trainer' })
  })

  it('shows the discussion only to enrolled members, and leaves out what cannot be loaded', async () => {
    const stranger = setup({ getLearnerCourse: vi.fn(async () => null), getDiscussion: vi.fn(async () => ({ groupId: 'g1', name: 'Ballast learners', visibility: 'public' as const })) })
    expect((await (await stranger.learn.course(viewer, 'ballast')).json()).course.discussion).toBeNull()
    expect(stranger.deps.getDiscussion).not.toHaveBeenCalled()
    const down = vi.fn(async () => { throw new Error('down') })
    const failing = setup({ getPublicReviews: down, getLearnersAlsoTook: down, getDiscussion: down })
    const response = await failing.learn.course(viewer, 'ballast')
    expect(response.status).toBe(200)
    expect((await response.json()).course).toMatchObject({ rating: null, alsoTook: null, discussion: null })
  })
})

describe('mobile learn: parity F2 reviews', () => {
  const REVIEWS = {
    averageRating: 4.5, reviewCount: 2,
    reviews: [
      { id: 'r1', rating: 5, body: 'Clear.', reviewedAt: '2026-12-20T00:00:00.000Z', reviewer: { id: 'p1', name: 'Asha Menon', slug: 'asha-menon' }, reply: { body: 'Thank you.', repliedAt: '2026-12-21T00:00:00.000Z' } },
      { id: 'r2', rating: 4, body: '', reviewedAt: '2026-12-19T00:00:00.000Z', reviewer: { id: 'p2', name: 'Ravi K', slug: null }, reply: null },
    ],
  }

  it('lists the approved reviews and the member’s own rating state, never a reviewer’s id', async () => {
    const own = { id: 'r9', rating: 3, body: 'Okay.', status: 'pending' as const, updatedAt: '2026-12-22T00:00:00.000Z' }
    const { learn, deps } = setup({
      getPublicReviews: vi.fn(async () => REVIEWS),
      getReviewEligibility: vi.fn(async () => ({ canReview: true, reason: null, progressPercent: 40, review: own })),
    })
    const response = await learn.reviews(viewer, 'ballast')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      averageRating: 4.5, reviewCount: 2,
      reviews: [
        { id: 'r1', rating: 5, body: 'Clear.', reviewedAt: '2026-12-20T00:00:00.000Z', reviewer: { slug: 'asha-menon', name: 'Asha Menon' }, reply: { body: 'Thank you.', repliedAt: '2026-12-21T00:00:00.000Z' } },
        { id: 'r2', rating: 4, body: '', reviewedAt: '2026-12-19T00:00:00.000Z', reviewer: { slug: null, name: 'Ravi K' }, reply: null },
      ],
      eligibility: { canReview: true, reason: null, progressPercent: 40, review: own },
    })
    expect(deps.getPublicReviews).toHaveBeenCalledWith('id-ballast')
    expect(deps.getReviewEligibility).toHaveBeenCalledWith(viewer.id, 'id-ballast')
    for (const slug of ['paid', 'live', 'Bad Slug']) expect((await learn.reviews(viewer, slug)).status).toBe(404)
  })

  it('hides the written reviews of people a block stands between with the member; the average and count stay', async () => {
    const own = { id: 'r9', rating: 3, body: 'Okay.', status: 'pending' as const, updatedAt: '2026-12-22T00:00:00.000Z' }
    const { learn, deps } = setup({
      getPublicReviews: vi.fn(async () => REVIEWS),
      getReviewEligibility: vi.fn(async () => ({ canReview: true, reason: null, progressPercent: 40, review: own })),
      blockedAmong: vi.fn(async () => new Set(['p1'])),
    })
    const body = await (await learn.reviews(viewer, 'ballast')).json()
    expect(deps.blockedAmong).toHaveBeenCalledWith(viewer.id, ['p1', 'p2'])
    expect(body).toEqual({
      averageRating: 4.5, reviewCount: 2,
      reviews: [{ id: 'r2', rating: 4, body: '', reviewedAt: '2026-12-19T00:00:00.000Z', reviewer: { slug: null, name: 'Ravi K' }, reply: null }],
      eligibility: { canReview: true, reason: null, progressPercent: 40, review: own },
    })
    expect(JSON.stringify(body)).not.toMatch(/Asha|"p1"|"p2"/)
  })

  it('shows no written review when the block lookup fails, keeping the average, count and the member’s own state', async () => {
    const { learn } = setup({
      getPublicReviews: vi.fn(async () => REVIEWS),
      getReviewEligibility: vi.fn(async () => ({ canReview: true, reason: null, progressPercent: 40, review: null })),
      blockedAmong: vi.fn(async () => { throw new Error('down') }),
    })
    const response = await learn.reviews(viewer, 'ballast')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      averageRating: 4.5, reviewCount: 2, reviews: [],
      eligibility: { canReview: true, reason: null, progressPercent: 40, review: null },
    })
  })

  it('skips the block lookup when there are no reviews', async () => {
    const { learn, deps } = setup()
    expect((await (await learn.reviews(viewer, 'ballast')).json()).reviews).toEqual([])
    expect(deps.blockedAmong).not.toHaveBeenCalled()
  })

  it('checks blocks in both directions (the network repository’s read-only lookup)', async () => {
    const texts: string[] = []
    const repository = createNetworkRepository({ query: async (text) => { texts.push(text); return [] } })
    await repository.loadMessageAccess(viewer.id, ['p1'])
    expect(texts).toHaveLength(1)
    expect(texts[0]).toMatch(/^\s*select/)
    expect(texts[0]).toContain('(blocker_id = $1 and blocked_id = target.id)')
    expect(texts[0]).toContain('(blocker_id = target.id and blocked_id = $1)')
  })

  it('leaves out reviews of suspended members and members deleting their account (the website’s query)', async () => {
    const texts: string[] = []
    const repository = createCourseRatingRepository({ query: async (text) => { texts.push(text); return [] } })
    expect(await repository.getPublicReviews('id-ballast')).toEqual({ reviewCount: 0, averageRating: null, reviews: [] })
    expect(texts).toHaveLength(2)
    for (const text of texts) expect(text).toContain("reviewer.account_status::text not in ('suspended', 'deletion_requested')")
  })
})

describe('mobile learn: parity F3 announcements and discussion', () => {
  it('lists announcements for enrolled members only', async () => {
    const { learn, deps } = setup({ listAnnouncements: vi.fn(async () => [{ id: 'a1', courseId: 'id-ballast', title: 'New module', body: 'Lesson 4 is up.', createdAt: '2026-12-23T00:00:00.000Z', recipientCount: 40 }]) })
    expect(await (await learn.announcements(viewer, 'ballast')).json()).toEqual({ announcements: [{ id: 'a1', title: 'New module', body: 'Lesson 4 is up.', createdAt: '2026-12-23T00:00:00.000Z' }] })
    expect(deps.listAnnouncements).toHaveBeenCalledWith(viewer.id, 'id-ballast')
    const stranger = setup({ listAnnouncements: vi.fn(async () => null) })
    const refused = await stranger.learn.announcements(viewer, 'ballast')
    expect(refused.status).toBe(403)
    expect((await refused.json()).error).toEqual({ code: 'not_permitted', message: 'Start this course to open its lessons.' })
    expect((await learn.announcements(viewer, 'paid')).status).toBe(404)
  })

  it('opens the course discussion with the website’s check, and its words when it cannot', async () => {
    const { learn, deps } = setup()
    expect(await (await learn.openDiscussion(viewer, 'ballast')).json()).toEqual({ community: { slug: 'ballast-learners' } })
    expect(deps.openDiscussion).toHaveBeenCalledWith(viewer.id, 'id-ballast')
    expect((await learn.openDiscussion(viewer, 'paid')).status).toBe(404)
    expect(deps.openDiscussion).toHaveBeenCalledTimes(1)
    const cases: [string, number, string, string][] = [
      ['discussion_not_enrolled', 403, 'not_permitted', 'The course discussion is for learners enrolled in this course.'],
      ['discussion_removed', 403, 'not_permitted', 'A community admin removed you from this course’s community, so it can’t add you back. Contact the trainer if you think this is a mistake.'],
      ['discussion_unavailable', 404, 'not_found', 'This course doesn’t have a discussion community at the moment.'],
      ['database_down', 500, 'server_error', 'We could not open the discussion. Please try again.'],
    ]
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const [thrown, status, code, message] of cases) {
      const failing = setup({ openDiscussion: vi.fn(async () => { throw new Error(thrown) }) })
      const response = await failing.learn.openDiscussion(viewer, 'ballast')
      expect(response.status).toBe(status)
      expect((await response.json()).error).toEqual({ code, message })
    }
    log.mockRestore()
  })
})

describe('mobile learn: About the trainer (25 Dec)', () => {
  const TRAINER_CARD = {
    kind: 'person' as const, name: 'Placeholder Trainer', href: '/people/placeholder.trainer', bio: 'Twenty years teaching ballast operations.',
    photoPath: 'avatars/trainer.webp', logoUrl: null,
    otherCourses: [
      { id: 'id-paid', slug: 'paid', title: 'Course paid' },
      { id: 'id-other', slug: 'other', title: 'Course other' },
      { id: 'id-live', slug: 'live', title: 'Course live' },
    ],
  }
  const others = [course('paid', { accessType: 'paid', priceMinor: 99900 }), course('other'), course('live', { courseFormat: 'live_cohort' })]

  function trainerSetup(overrides: Partial<MobileLearnDependencies> = {}) {
    return setup({
      getPublisherCard: vi.fn(async () => TRAINER_CARD),
      coursesByIds: vi.fn(async () => others),
      profileAvailable: vi.fn(async () => true),
      ...overrides,
    })
  }

  it('adds the website’s card for a trainer’s course, with only the trainer’s other free recorded courses', async () => {
    const { learn, deps } = trainerSetup()
    const { course: result } = await (await learn.course(viewer, 'ballast')).json()
    expect(result.aboutTrainer).toEqual({
      name: 'Placeholder Trainer', slug: 'placeholder.trainer', bio: 'Twenty years teaching ballast operations.',
      photoUrl: 'https://media.example/avatars/trainer.webp', label: 'Verified trainer',
      otherCourses: [{
        id: 'id-other', slug: 'other', title: 'Course other', subtitle: null, category: 'Safety', level: 'beginner', language: 'English',
        publisherName: 'Ocean Academy', thumbnailUrl: 'https://media.example/learning/u/other/course_thumbnail/t.jpg', certificate: true,
      }],
    })
    expect(deps.getPublisherCard).toHaveBeenCalledWith('id-ballast')
    expect(deps.coursesByIds).toHaveBeenCalledWith(['id-paid', 'id-other', 'id-live'])
    expect(deps.profileAvailable).toHaveBeenCalledWith(viewer, 'placeholder.trainer')
    // Paid courses never leave the server; nothing about buying or the website.
    expect(JSON.stringify(result.aboutTrainer)).not.toMatch(/paid|price|99900|INR|buy|purchase|website|http[^"]*\/people/i)
  })

  it('keeps the name but drops the link when the member can’t open the trainer’s profile (blocked either way, suspended)', async () => {
    for (const profileAvailable of [vi.fn(async () => false), vi.fn(async () => { throw new Error('down') })]) {
      const { learn } = trainerSetup({ profileAvailable })
      const { course: result } = await (await learn.course(viewer, 'ballast')).json()
      expect(result.aboutTrainer).toMatchObject({ name: 'Placeholder Trainer', slug: null })
    }
    const noPage = trainerSetup({ getPublisherCard: vi.fn(async () => ({ ...TRAINER_CARD, href: null })) })
    const { course: unlinked } = await (await noPage.learn.course(viewer, 'ballast')).json()
    expect(unlinked.aboutTrainer.slug).toBeNull()
    expect(noPage.deps.profileAvailable).not.toHaveBeenCalled()
  })

  it('is null for an organization’s course, without a card, or when the card cannot be read', async () => {
    const cases: Array<Partial<MobileLearnDependencies>> = [
      { getPublisherCard: vi.fn(async () => ({ ...TRAINER_CARD, kind: 'organization' as const, href: '/organizations/ocean-academy' })) },
      { getPublisherCard: vi.fn(async () => null) },
      { getPublisherCard: vi.fn(async () => { throw new Error('down') }) },
    ]
    for (const overrides of cases) {
      const { learn, deps } = trainerSetup(overrides)
      const response = await learn.course(viewer, 'ballast')
      expect(response.status).toBe(200)
      expect((await response.json()).course.aboutTrainer).toBeNull()
      expect(deps.coursesByIds).not.toHaveBeenCalled()
    }
  })

  it('shows the card with no other courses when they cannot be checked, and no photo when it cannot be signed', async () => {
    const { learn } = trainerSetup({
      coursesByIds: vi.fn(async () => { throw new Error('down') }),
      readUrl: vi.fn(async (path: string) => { if (path === 'avatars/trainer.webp') throw new Error('down'); return `https://media.example/${path}` }),
    })
    const { course: result } = await (await learn.course(viewer, 'ballast')).json()
    expect(result.aboutTrainer).toMatchObject({ name: 'Placeholder Trainer', photoUrl: null, otherCourses: [] })
  })
})

describe('mobile learn: incidents are not courses (26 Dec)', () => {
  it('leaves incidents out of courses, myCourses, categories and recommended, and keeps their detail route', async () => {
    const incident = course('made-up-incident', { id: 'id-incident', category: 'Incident Investigation' })
    const { learn } = setup({
      listPublishedCourses: vi.fn(async () => [course('ballast'), incident]),
      getPublishedCourseBySlug: vi.fn(async (slug: string) => (slug === 'made-up-incident' ? incident : slug === 'ballast' ? course('ballast') : null)),
      listEnrollments: vi.fn(async () => [
        { enrollmentId: 'e9', enrollmentStatus: 'active', courseId: 'id-incident', slug: 'made-up-incident', title: 'Incident', subtitle: null, category: 'Incident Investigation', level: 'all_levels', language: 'English', thumbnailPath: null, courseFormat: 'recorded', certificateEnabled: false, mentorName: 'Sea N Shore', totalLessons: 3, completedLessons: 3, progressPercent: 100 },
      ] as unknown as LearnerCourseEnrollment[]),
      getRecommendedCourses: vi.fn(async () => [{ course: incident, reason: 'For your rank' }]) as never,
    })
    const body = await (await learn.list(viewer, get('learn/courses'))).json()
    expect(body.courses.map((item: { slug: string }) => item.slug)).toEqual(['ballast'])
    expect(body.myCourses).toEqual([])
    expect(body.categories).not.toContain('Incident Investigation')
    expect(body.recommended).toEqual([])
    // The quiz on the app's incident screen still uses the course routes.
    expect((await learn.course(viewer, 'made-up-incident')).status).toBe(200)
  })
})
