import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Part E (organisations): the owner's rule for every app route. These files use repositories that take the bearer
 * member's id and the member-taking getDiscoverOrganizationsForYouFor; they never import requireAwsUser, a cookie-bound
 * read, or a website server-action module (organizations/actions.ts, access-request-actions.ts).
 */
const FILES = [
  'src/features/mobile-api/organization-pages.ts',
  'src/features/mobile-api/production-organization-pages.ts',
  'src/features/mobile-api/organizations.ts',
  'src/features/mobile-api/production-search.ts',
  'src/app/api/mobile/v1/organizations/route.ts',
  'src/app/api/mobile/v1/organizations/[slug]/route.ts',
  'src/app/api/mobile/v1/organizations/[slug]/access-request/route.ts',
  'src/app/api/mobile/v1/organizations/[slug]/access-requests/[requestId]/route.ts',
  'src/app/api/mobile/v1/organizations/[slug]/events/route.ts',
  'src/app/api/mobile/v1/organizations/[slug]/courses/route.ts',
  'src/app/api/mobile/v1/organizations/[slug]/people/route.ts',
]
const ROUTES = FILES.filter((file) => file.startsWith('src/app/'))

const read = (path: string) => readFileSync(path, 'utf8')

/** Value imports (not `import type`) of a file: the module specifiers. */
function valueImports(source: string) {
  return [...source.matchAll(/^import\s+(?!type\s)[^'\n]*from\s+'([^']+)'/gm)].map((match) => match[1]!)
}

function resolve(fromFile: string, specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*['"]use server['"]/.test(read(path))
const withoutComments = (source: string) => source.replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, '')

describe('organisation pages never use the website cookie session', () => {
  it('import no server-action module and name no cookie-bound function', () => {
    const offending = FILES.flatMap((file) => {
      const source = read(file)
      return [
        ...valueImports(source).flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|cookies|requestOrganizationAccess|withdrawOrganizationAccessRequest|searchOrganizations)\b/.test(withoutComments(source))
          ? [`${file}: names a cookie-bound function`] : []),
        ...(/getDiscoverOrganizationsForYou\(/.test(withoutComments(source)) ? [`${file}: uses the cookie-bound Discover list`] : []),
      ]
    })
    expect(offending).toEqual([])
  })

  it('the rule spots the website’s own actions', () => {
    expect(isServerActionModule('src/features/organizations/actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/organizations/access-request-actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/organizations/repository.ts')).toBe(false)
  })

  it('serves every route only through withMobileAuth with the bearer verifier', () => {
    for (const path of ROUTES) {
      expect(read(path), path).toMatch(/export const (GET|POST|DELETE) = withMobileAuth(<.+>)?\(verifyMobileRequest, /)
      expect(read(path), path).not.toMatch(/export const (PUT|PATCH)/)
    }
  })

  it('acts with the bearer member or their id', () => {
    const wiring = read('src/features/mobile-api/production-organization-pages.ts')
    expect(wiring).toMatch(/discoverForYou: \(user, limit\) => getDiscoverOrganizationsForYouFor\(user, limit\),/)
    expect(wiring).toMatch(/withdrawAccessRequest: \(userId, requestId\) => organizationAccessRequestRepository\.withdraw\(userId, requestId\),/)
    const factory = read('src/features/mobile-api/organization-pages.ts')
    expect(factory).toMatch(/deps\.requestCompanyAccess\(user\.id, workspace\.id, role, null\)/)
    expect(factory).toMatch(/deps\.withdrawAccessRequest\(user\.id, requestId\)/)
    expect(factory).toMatch(/deps\.listPeople\(workspace\.id, user\.id, PEOPLE_LIMIT\)/)
    expect(factory).toMatch(/deps\.listOrganizationEvents\(user\.id, workspace\.id, TAB_LIMIT\)/)
  })

  it('keeps the cookie-free Discover reader the same as the website’s', () => {
    const suggestions = read('src/features/ranking/suggestions.ts')
    expect(suggestions).toMatch(/export async function getDiscoverOrganizationsForYou\(limit = 6\) \{\n\s+return getDiscoverOrganizationsForYouFor\(await requireAwsUser\(\), limit\)\n\}/)
    const forUser = suggestions.slice(suggestions.indexOf('export async function getDiscoverOrganizationsForYouFor'))
    expect(forUser.slice(0, forUser.indexOf('\n}\n'))).not.toMatch(/requireAwsUser/)
  })
})
