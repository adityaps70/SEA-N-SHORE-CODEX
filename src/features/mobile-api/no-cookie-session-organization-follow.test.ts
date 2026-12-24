import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for batch 5's organisation follow route. The website's own version
 * (features/organizations/follow-actions.ts followOrganizationAction, unfollowOrganizationAction) is a server action
 * that finds the member from the cookie session; the app's must use only code that takes the bearer member's id.
 */
const FILES = [
  'src/features/mobile-api/organization-follow.ts',
  'src/features/mobile-api/production-organization-follow.ts',
  'src/app/api/mobile/v1/organizations/[slug]/follow/route.ts',
]

/** Value imports (not `import type`) of a file: the module specifiers. */
function valueImports(source: string) {
  return [...source.matchAll(/^import\s+(?!type\s)[^'\n]*from\s+'([^']+)'/gm)].map((match) => match[1]!)
}

/** The source file an "@/…" or "./…" import resolves to, if it is one of ours. */
function resolve(fromFile: string, specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))

describe('organisation follow never uses the website cookie session', () => {
  it('imports no server-action module and no cookie-bound read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const imports = valueImports(source)
      expect(imports.length).toBeGreaterThan(0)
      return [
        ...imports.flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        // features/access/server.ts is the website's request-scoped access reader; the app reads the repository.
        ...(imports.includes('@/features/access/server') ? [`${file}: imports the website's request-scoped access reader`] : []),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|followOrganizationAction|unfollowOrganizationAction)\b/.test(source.replace(/^\s*(\/\/|\*).*$/gm, ''))
          ? [`${file}: names a cookie-bound function`] : []),
      ]
    })
    expect(offending).toEqual([])
  })

  it('the rule spots the website’s own action', () => {
    expect(isServerActionModule('src/features/organizations/follow-actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/organizations/workspace-repository.ts')).toBe(false)
  })

  it('every follow change and read is for the member the route was given', () => {
    const source = readFileSync('src/features/mobile-api/organization-follow.ts', 'utf8')
    expect(source).toMatch(/deps\.follow\(user\.id, workspace\.id\)/)
    expect(source).toMatch(/deps\.unfollow\(user\.id, workspace\.id\)/)
    expect(source).toMatch(/deps\.getFollowState\(companyId, user\.id\)/)
    expect(source).toMatch(/deps\.accountActive\(user\.id\)/)
  })
})
