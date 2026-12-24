import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Extra routes (22 Dec): the owner's rule for every app route. These files use the bearer-bound profile reads
 * (profileQueriesFor(user)) and repositories that take the member's id; they never import the cookie-bound reads,
 * requireAwsUser, or a website server-action ('use server') module such as signals/actions or hashtags/actions.
 */
const FILES = [
  'src/features/mobile-api/extra-routes.ts',
  'src/features/mobile-api/production-extra-routes.ts',
  'src/app/api/mobile/v1/communities/[slug]/members/route.ts',
  'src/app/api/mobile/v1/network/suggestions/[profileId]/dismiss/route.ts',
  'src/app/api/mobile/v1/profiles/[slug]/network/route.ts',
  'src/app/api/mobile/v1/hashtags/route.ts',
]

function valueImports(source: string) {
  const found: Array<{ module: string; name: string }> = []
  for (const match of source.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/g)) {
    if (match[1]) continue
    for (const part of match[2]!.split(',')) {
      const name = part.trim().replace(/\s+as\s+\w+$/, '')
      if (name && !name.startsWith('type ')) found.push({ module: match[3]!, name })
    }
  }
  return found
}

function modulePath(specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : join('src/features/mobile-api', specifier)
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

function isServerActionModule(path: string) {
  return /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))
}

describe('extra routes never use the website cookie session', () => {
  it('import no server action module, requireAwsUser or cookie-bound profile read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [...source.matchAll(/from\s+'([^']+)'/g)].flatMap(([, specifier]) => {
        const path = modulePath(specifier!)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }).concat(valueImports(source)
        .filter(({ name, module }) => name === 'requireAwsUser'
          || (module === '@/features/profiles/aws-queries' && name !== 'profileQueriesFor')
          || module === '@/features/profiles/queries')
        .map(({ name, module }) => `${file}: ${name} from ${module}`))
    })
    expect(offending).toEqual([])
    // The check would catch the website's own dismiss and hashtag actions.
    expect(isServerActionModule(modulePath('@/features/signals/actions')!)).toBe(true)
    expect(isServerActionModule(modulePath('@/features/hashtags/actions')!)).toBe(true)
  })

  it('wires reads and writes that take the bearer member or their id', () => {
    const wiring = readFileSync('src/features/mobile-api/production-extra-routes.ts', 'utf8')
    expect(wiring).toMatch(/getProfileBySlug: \(user, slug\) => profileQueriesFor\(user\)\.getAwsPublicProfileBySlug\(slug\),/)
    expect(wiring).toMatch(/getProfilesByIds: \(user, ids\) => profileQueriesFor\(user\)\.getAwsPublicProfilesByIds\(ids\),/)
    expect(wiring).toMatch(/dismissSuggestion: \(viewerId, targetId\) => signalsRepository\.dismissSuggestion\(viewerId, 'person', targetId\),/)
    const routes = readFileSync('src/features/mobile-api/extra-routes.ts', 'utf8')
    expect(routes).toMatch(/deps\.getCommunity\(user\.id, slug\)/)
    expect(routes).toMatch(/deps\.dismissSuggestion\(user\.id, profileId\)/)
    expect(routes).toMatch(/deps\.getNetworkListIds\(user\.id, profile\.id, list\)/)
  })
})
