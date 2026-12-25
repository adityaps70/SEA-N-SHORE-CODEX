import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { createMobileCourseDismissal, type MobileCourseDismissalDependencies } from './course-dismissal'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const COURSE = '00000000-0000-4000-8000-0000000000c7'

function setup(overrides: Partial<MobileCourseDismissalDependencies> = {}) {
  const deps: MobileCourseDismissalDependencies = {
    dismiss: vi.fn(async () => undefined),
    undo: vi.fn(async () => undefined),
    countDismissal: vi.fn(),
    ...overrides,
  }
  return { api: createMobileCourseDismissal(deps), deps }
}

describe('hide a recommended course (25 Dec)', () => {
  it('dismisses for the bearer member, counts it as the website does, and answers the course id', async () => {
    const { api, deps } = setup()
    const response = await api.dismiss(viewer, COURSE)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ courseId: COURSE, dismissed: true })
    expect(deps.dismiss).toHaveBeenCalledWith(viewer.id, COURSE)
    expect(deps.countDismissal).toHaveBeenCalledTimes(1)
  })

  it('undoes it (no metric), as the website’s Undo', async () => {
    const { api, deps } = setup()
    expect(await (await api.undo(viewer, COURSE)).json()).toEqual({ courseId: COURSE, dismissed: false })
    expect(deps.undo).toHaveBeenCalledWith(viewer.id, COURSE)
    expect(deps.countDismissal).not.toHaveBeenCalled()
  })

  it('refuses an id that is not a course id with the website’s words, before any write', async () => {
    const { api, deps } = setup()
    for (const id of ['', 'ballast', '1; drop table', `${COURSE}x`]) {
      const response = await api.dismiss(viewer, id)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: { code: 'invalid_request', message: 'Invalid suggestion.' } })
      expect((await api.undo(viewer, id)).status).toBe(400)
    }
    expect(deps.dismiss).not.toHaveBeenCalled()
    expect(deps.undo).not.toHaveBeenCalled()
  })

  it('answers a failed save with the website’s words (500, never 401)', async () => {
    const down = vi.fn(async () => { throw new Error('db') })
    const { api, deps } = setup({ dismiss: down, undo: down })
    const failed = await api.dismiss(viewer, COURSE)
    expect(failed.status).toBe(500)
    expect((await failed.json()).error).toEqual({ code: 'server_error', message: 'We could not hide this suggestion. Please try again.' })
    expect((await (await api.undo(viewer, COURSE)).json()).error.message).toBe('We could not undo that. Please try again.')
    expect(deps.countDismissal).not.toHaveBeenCalled()
  })

  it('stores the website’s dismissal, kind "course", which the recommendations then leave out (180 days)', () => {
    const wiring = readFileSync('src/features/mobile-api/production-course-dismissal.ts', 'utf8')
    expect(wiring).toMatch(/dismiss: \(viewerId, courseId\) => signalsRepository\.dismissSuggestion\(viewerId, 'course', courseId\),/)
    expect(wiring).toMatch(/undo: \(viewerId, courseId\) => signalsRepository\.undoDismissSuggestion\(viewerId, 'course', courseId\),/)
    expect(wiring).toMatch(/incrementRankingMetric\('suggest_course\.dismissed'\)/)
    // The website's action counts the same metric for kind "course".
    expect(readFileSync('src/features/signals/actions.ts', 'utf8')).toMatch(/`suggest_\$\{parsedKind\.data\}\.dismissed`/)
    // The app's "Recommended for you" is the website's, whose candidates skip dismissed courses.
    expect(readFileSync('src/features/mobile-api/production-learn.ts', 'utf8')).toMatch(/getRecommendedCourses: \(viewerId\) => getRecommendedCourses\(viewerId\),/)
    expect(readFileSync('src/features/learning/marketplace-repository.ts', 'utf8')).toMatch(/d\.kind = 'course' and d\.target_id = course\.id and d\.created_at > now\(\) - interval '180 days'/)
  })
})
