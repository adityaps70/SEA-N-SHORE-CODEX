import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for the last app gaps (25 Dec): the role pickers on goals and
 * professional, the role / organization type / country lists, Add your organization, memberType, the PDF page count,
 * About the trainer and hiding a recommended course. These files never import a server-action ('use server') module
 * and never name the cookie-bound reads; the website's own action calls the same member-taking function.
 */
const FILES = [
  'src/features/mobile-api/profile-edit.ts',
  'src/features/mobile-api/production-profile-edit.ts',
  'src/features/mobile-api/profiles.ts',
  'src/features/mobile-api/feed.ts',
  'src/features/mobile-api/learn.ts',
  'src/features/mobile-api/production-learn.ts',
  'src/features/mobile-api/course-dismissal.ts',
  'src/features/mobile-api/production-course-dismissal.ts',
  'src/features/organizations/unclaimed-organization-service.ts',
  'src/features/profiles/profile-identity-label.ts',
  'src/app/api/mobile/v1/profile/route.ts',
  'src/app/api/mobile/v1/taxonomy/route.ts',
  'src/app/api/mobile/v1/learn/recommended/[courseId]/dismiss/route.ts',
]

function valueImports(source: string) {
  return [...source.matchAll(/^import\s+(?!type\s)[\s\S]*?from\s+'([^']+)'/gm)].map((match) => match[1]!)
}

function resolve(fromFile: string, specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))
const code = (source: string) => source.replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, '')
const COOKIE_BOUND = /\b(requireAwsUser|getAwsVerifiedUser|getVerifiedUser|getAwsOwnProfile|getOwnProfile|getCurrentProfile|cookies|dismissSuggestionAction|undoDismissSuggestionAction)\b|(?<![.'\w])createUnclaimedOrganization\b/

describe('the last app gaps never use the website cookie session', () => {
  it('import no server-action module and name no cookie-bound read or website action', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [
        ...valueImports(source).flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(COOKIE_BOUND.test(code(source)) ? [`${file}: names a cookie-bound function`] : []),
        ...(isServerActionModule(file) ? [`${file}: is a server-action module`] : []),
      ]
    })
    expect(offending).toEqual([])
    // The check would catch the website's own actions.
    expect(isServerActionModule('src/features/organizations/unclaimed-organization-actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/signals/actions.ts')).toBe(true)
  })

  it('the website’s "Add your organization" action calls the same member-taking function the app uses', () => {
    const action = readFileSync('src/features/organizations/unclaimed-organization-actions.ts', 'utf8')
    expect(action).toMatch(/userId = \(await requireAwsUser\(\)\)\.id/)
    expect(action).toMatch(/await createUnclaimedOrganizationFor\(userId, input\)/)
    const wiring = readFileSync('src/features/mobile-api/production-profile-edit.ts', 'utf8')
    expect(wiring).toMatch(/addOrganization: \(profileId, input\) => createUnclaimedOrganizationFor\(profileId, input\),/)
    expect(readFileSync('src/features/mobile-api/profile-edit.ts', 'utf8')).toMatch(/deps\.addOrganization\(user\.id, \{/)
  })

  it('wires every new read and write with the bearer member or their id', () => {
    const learn = readFileSync('src/features/mobile-api/production-learn.ts', 'utf8')
    expect(learn).toMatch(/getPublisherCard: \(courseId\) => coursePageRepository\.getPublisherCard\(courseId\),/)
    expect(learn).toMatch(/profileAvailable: async \(user, slug\) => Boolean\(await profileQueriesFor\(user\)\.getAwsPublicProfileBySlug\(slug\)\),/)
    const dismissal = readFileSync('src/features/mobile-api/course-dismissal.ts', 'utf8')
    expect(dismissal).toMatch(/await deps\.dismiss\(user\.id, courseId\)/)
    expect(dismissal).toMatch(/await deps\.undo\(user\.id, courseId\)/)
    const route = readFileSync('src/app/api/mobile/v1/learn/recommended/[courseId]/dismiss/route.ts', 'utf8')
    expect(route).toMatch(/withMobileAuth<Context>\(verifyMobileRequest/)
  })

  it('Add your organization rides the profile text path (the edge firewall’s exact paths), not a new route', () => {
    const edge = readFileSync('infra/aws/app/edge.tf', 'utf8')
    expect(edge).toContain('^/api/mobile/v1/(messages|reports|posts|comments|account/delete|profile|support|learn/answers)$')
    expect(readFileSync('src/app/api/mobile/v1/profile/route.ts', 'utf8')).toMatch(/return mobileProfileEdit\.change\(user, request\)/)
    expect(readFileSync('src/features/mobile-api/profile-edit.ts', 'utf8')).toMatch(/action: z\.literal\('addOrganization'\)/)
  })
})
