import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for batch 5's search routes: the posts and communities tabs and recent
 * searches. The website's recent searches (features/search/search-actions.ts) are server actions that find the member
 * from the cookie session; the app's must use only code that takes the bearer member's id.
 */
const FILES = [
  'src/features/mobile-api/search.ts',
  'src/features/mobile-api/production-search.ts',
  'src/features/mobile-api/recent-searches.ts',
  'src/features/mobile-api/production-recent-searches.ts',
  'src/app/api/mobile/v1/search/route.ts',
  'src/app/api/mobile/v1/search/recent/route.ts',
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

describe('search never uses the website cookie session', () => {
  it('imports no server-action module and no cookie-bound read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const imports = valueImports(source)
      return [
        ...imports.flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|getNetworkProfilesByIds|isFollowingHashtag|getRecentSearchesAction|clearRecentSearchesAction|recordSearchAction)\b/.test(source.replace(/^\s*(\/\/|\*).*$/gm, ''))
          ? [`${file}: names a cookie-bound function`] : []),
      ]
    })
    expect(offending).toEqual([])
  })

  it('the rule spots the website’s own actions', () => {
    expect(isServerActionModule('src/features/search/search-actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/search/search-log.ts')).toBe(false)
  })

  it('wires the website’s search log and switch with the bearer member’s id', () => {
    const wiring = readFileSync('src/features/mobile-api/production-recent-searches.ts', 'utf8')
    expect(wiring).toMatch(/^import \{ searchLog \} from '@\/features\/search\/search-log'$/m)
    expect(wiring).toMatch(/searchEnabled: \(profileId\) => isRankingEnabled\('search', profileId\),/)
    const source = readFileSync('src/features/mobile-api/recent-searches.ts', 'utf8')
    const calls = [...source.matchAll(/deps\.(searchEnabled|recent|clear|record)\(([^,)]*)/g)].map((match) => match[2])
    expect(calls).toHaveLength(4)
    expect(calls.every((first) => first === 'user.id')).toBe(true)
  })

  it('G1: reads people cards with the member-taking version, which takes the member it is given', () => {
    const wiring = readFileSync('src/features/mobile-api/production-search.ts', 'utf8')
    expect(wiring).toMatch(/^import \{ getNetworkProfilesByIdsFor \} from '@\/features\/network\/queries'$/m)
    expect(wiring).toMatch(/people: getNetworkProfilesByIdsFor,/)
    const queries = readFileSync('src/features/network/queries.ts', 'utf8')
    const body = queries.slice(queries.indexOf('export async function getNetworkProfilesByIdsFor'))
    const fn = body.slice(0, body.indexOf('\n}\n') + 2)
    expect(fn).toMatch(/profileQueriesFor\(user\)\.getAwsProfileCards/)
    expect(fn).not.toMatch(/requireAwsUser|[^.]getAwsProfileCards\(/)
    expect(readFileSync('src/features/mobile-api/search.ts', 'utf8')).toMatch(/deps\.people\(user, /)
  })
})
