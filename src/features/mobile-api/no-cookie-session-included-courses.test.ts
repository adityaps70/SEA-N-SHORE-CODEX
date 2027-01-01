import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for change B of the private training free courses (owner, 30 Dec 2026):
 * the app's course, lesson, progress, quiz and assignment routes answer "Open this course on the website" for a course the member's
 * organization gave them from its plan. Each route stays Bearer only (withMobileAuth), and the files behind it never
 * import a server-action ('use server') module or name a cookie-bound read; the free-seat check takes the member's id.
 */
const ROUTES = [
  'src/app/api/mobile/v1/learn/courses/[slug]/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/lessons/[lessonId]/route.ts',
  'src/app/api/mobile/v1/learn/progress/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/lessons/[lessonId]/quiz/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/lessons/[lessonId]/assignment/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/lessons/[lessonId]/assignment/uploads/route.ts',
  'src/app/api/mobile/v1/learn/answers/route.ts',
]
const FILES = [
  ...ROUTES,
  'src/features/mobile-api/learn.ts',
  'src/features/mobile-api/production-learn.ts',
  'src/features/mobile-api/learn-work.ts',
  'src/features/mobile-api/production-learn-work.ts',
  'src/features/mobile-api/included-on-website.ts',
  'src/features/learning/company-training/included-course-website.ts',
  'src/features/learning/course-publication.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

describe('the app’s answer for a course given from a private training plan never uses the website cookie session', () => {
  it('imports no server-action module and names no cookie-bound read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const actions = [...source.matchAll(/from\s+'([^']+)'/g)].flatMap(([, specifier]) => {
        const path = modulePath(specifier!, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      })
      const code = source.replace(/import type[^\n]*\n/g, '')
      const cookie = /\b(requireAwsUser|getAwsVerifiedUser|requireUser|getVerifiedUser)\b|next\/headers|cookies\(\)/.test(code) ? [`${file}: cookie session`] : []
      return [...actions, ...cookie, ...(isServerActionModule(file) ? [`${file}: is a server-action module`] : [])]
    })
    expect(offending).toEqual([])
    // The check would catch the website's own action for these courses.
    expect(isServerActionModule('src/features/learning/company-training/included-courses-actions.ts')).toBe(true)
  })

  it('keeps each touched route Bearer only, through withMobileAuth and the member the token belongs to', () => {
    for (const route of ROUTES) {
      const source = readFileSync(route, 'utf8')
      expect(source).toContain('withMobileAuth')
      expect(source).toContain('verifyMobileRequest')
      expect(source).toMatch(/mobileLearn(Work)?\.(course|lesson|progress|quiz|assignment|upload|answers)\(user,/)
    }
    expect(readFileSync('src/features/mobile-api/production-learn.ts', 'utf8')).toContain('includedOnWebsite: (learnerId, slug) => includedCourseOnWebsite(learnerId, slug)')
    expect(readFileSync('src/features/mobile-api/production-learn-work.ts', 'utf8')).toContain('includedOnWebsite: (learnerId, slug) => includedCourseOnWebsite(learnerId, slug)')
    for (const file of ['src/features/mobile-api/learn.ts', 'src/features/mobile-api/learn-work.ts']) {
      expect(readFileSync(file, 'utf8')).toContain('check: deps.includedOnWebsite, user,')
    }
    expect(readFileSync('src/features/mobile-api/included-on-website.ts', 'utf8')).toContain('input.check(input.user.id, input.slug)')
  })
})
