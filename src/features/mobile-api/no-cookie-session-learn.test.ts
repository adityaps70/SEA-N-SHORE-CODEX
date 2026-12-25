import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Parity F1–F3 (Learn): the owner's 22 Dec rule for every app route. These files call the website's learning
 * repositories and course suggestions with the id of the member behind the bearer token; they never import
 * requireAwsUser, the cookie session or a website server-action ('use server') module (course-rating-actions.ts and
 * course-community-actions.ts are copied, not imported).
 */
const FILES = [
  'src/features/mobile-api/learn.ts',
  'src/features/mobile-api/production-learn.ts',
  'src/features/ranking/course-suggestions.ts',
  'src/features/learning/course-rating-repository.ts',
  'src/features/learning/course-announcement-repository.ts',
  'src/features/learning/course-community-repository.ts',
  'src/features/learning/learner-home-repository.ts',
  'src/features/network/repository.ts',
  'src/app/api/mobile/v1/learn/courses/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/reviews/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/announcements/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/discussion/route.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

describe('Learn parity routes never use the website cookie session', () => {
  it('import no server action module, requireAwsUser, getAwsVerifiedUser or cookies()', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const actions = [...source.matchAll(/from\s+'([^']+)'/g)].flatMap(([, specifier]) => {
        const path = modulePath(specifier!, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      })
      const code = source.replace(/import type[^\n]*\n/g, '')
      const cookie = /\b(requireAwsUser|getAwsVerifiedUser|requireUser|getVerifiedUser)\b|next\/headers|cookies\(\)/.test(code) ? [`${file}: cookie session`] : []
      return [...actions, ...cookie]
    })
    expect(offending).toEqual([])
    // The check would catch the website's own rating and discussion actions.
    expect(isServerActionModule('src/features/learning/course-rating-actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/learning/course-community-actions.ts')).toBe(true)
  })

  it('wires every member-specific call to the member id the app route passes', () => {
    const wiring = readFileSync('src/features/mobile-api/production-learn.ts', 'utf8')
    for (const call of [
      'getRecommendedCourses(viewerId)', 'getLearnersAlsoTook(courseId, viewerId)', 'getEligibility(learnerId, courseId)',
      'getResumeCourse(learnerId)', 'listForLearner(learnerId, courseId)', 'openDiscussion(learnerId, courseId)',
      'loadMessageAccess(viewerId, profileIds)',
    ]) {
      expect(wiring).toContain(call)
    }
    const learn = readFileSync('src/features/mobile-api/learn.ts', 'utf8')
    for (const call of ['deps.blockedAmong(user.id, reviewerIds)', 'deps.getRecommendedCourses(user.id)', 'deps.getLearnersAlsoTook(course.id, user.id)', 'deps.getReviewEligibility(user.id, course.id)', 'deps.getResumeCourse(user.id)', 'deps.listAnnouncements(user.id, course.id)', 'deps.openDiscussion(user.id, course.id)']) {
      expect(learn).toContain(call)
    }
  })
})
