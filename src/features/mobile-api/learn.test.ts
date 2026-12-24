import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { LearnerCourseEnrollment } from '@/features/learning/enrollment-repository'
import type { LearnerCourse, LearnerLesson } from '@/features/learning/learner-course-repository'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'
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
