import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for the private training routes (29 Dec 2026): accept-terms and staff
 * course start. The website's versions (company-training/staff-course-actions.ts) are server actions that find the
 * member from the cookie session; the app's must use only code that takes the bearer member's id.
 */
const FILES = [
  'src/features/mobile-api/company-training.ts',
  'src/features/mobile-api/production-company-training.ts',
  'src/app/api/mobile/v1/learn/company-training/[companyId]/accept-terms/route.ts',
  'src/app/api/mobile/v1/learn/staff-courses/[courseId]/start/route.ts',
]

function valueImports(source: string) {
  return [...source.matchAll(/^import\s+(?!type\s)[^'\n]*from\s+'([^']+)'/gm)].map((match) => match[1]!)
}

function resolve(fromFile: string, specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))

describe('private training app routes never use the website cookie session', () => {
  it('import no server-action module and name no cookie-bound function', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const imports = valueImports(source)
      expect(imports.length).toBeGreaterThan(0)
      return [
        ...imports.flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|acceptStaffConsentAction|startStaffCourseAction)\b/.test(source.replace(/^\s*(\/\/|\*).*$/gm, ''))
          ? [`${file}: names a cookie-bound function`] : []),
      ]
    })
    expect(offending).toEqual([])
  })

  it('the rule spots the website’s own actions', () => {
    expect(isServerActionModule('src/features/learning/company-training/staff-course-actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/learning/company-training/staff-courses-repository.ts')).toBe(false)
  })

  it('every change is for the member the route was given', () => {
    const source = readFileSync('src/features/mobile-api/company-training.ts', 'utf8')
    expect(source).toMatch(/deps\.acceptNewConsent\(user\.id, companyId\)/)
    expect(source).toMatch(/deps\.startStaffCourse\(user\.id, courseId\)/)
    expect(source).toMatch(/deps\.staffTrainingForMember\(user\.id\)/)
  })
})
