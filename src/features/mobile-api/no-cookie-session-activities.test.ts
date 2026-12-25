import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Parity part D (owner's rule after #806): My Activities and the hosted events on /events/my use bearer-bound reads
 * (feedQueriesFor(user), profileQueriesFor(user)) and repositories that take the member's id. They never import
 * requireAwsUser, the website's cookie-bound reads, or a server-action ('use server') module.
 */
const FILES = [
  'src/features/mobile-api/activities.ts',
  'src/features/mobile-api/production-activities.ts',
  'src/app/api/mobile/v1/activities/route.ts',
  'src/features/mobile-api/events.ts',
  'src/features/mobile-api/production-events.ts',
]
const COOKIE_FEED_READS = ['getMyActivityPosts', 'getMyCommentActivity', 'getMyHiddenPosts', 'getMyRecentlyDeletedPosts', 'getPostById']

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

describe('My Activities never uses the website cookie session', () => {
  it('imports no server action module, requireAwsUser or cookie-bound read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [...source.matchAll(/from\s+'([^']+)'/g)].flatMap(([, specifier]) => {
        const path = modulePath(specifier!)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }).concat(valueImports(source)
        .filter(({ name, module }) => name === 'requireAwsUser'
          || (module === '@/features/feed/queries' && COOKIE_FEED_READS.includes(name))
          || (module === '@/features/profiles/aws-queries' && name !== 'profileQueriesFor')
          || module === '@/features/profiles/queries')
        .map(({ name, module }) => `${file}: ${name} from ${module}`))
    })
    expect(offending).toEqual([])
    // The check would catch the website's own load-more actions.
    expect(isServerActionModule(modulePath('@/features/feed/actions')!)).toBe(true)
  })

  it('wires reads that take the bearer member or their id', () => {
    const wiring = readFileSync('src/features/mobile-api/production-activities.ts', 'utf8')
    expect(wiring).toMatch(/^\s+feedQueriesFor,$/m)
    expect(wiring).toMatch(/videos: mobileVideoUrls,/)
    expect(wiring).toMatch(/hasProfile: async \(user\) => Boolean\(await profileQueriesFor\(user\)\.getAwsOwnProfile\(\)\),/)
    const factory = readFileSync('src/features/mobile-api/activities.ts', 'utf8')
    expect(factory).toMatch(/deps\.feedQueriesFor\(user\)/)
    expect(factory).toMatch(/deps\.hasProfile\(user\)/)
    expect(readFileSync('src/features/mobile-api/events.ts', 'utf8')).toMatch(/deps\.repository\.listHostedEvents\(user\.id\)/)
  })

  it('serves the route only through withMobileAuth with the bearer verifier', () => {
    expect(readFileSync('src/app/api/mobile/v1/activities/route.ts', 'utf8')).toMatch(/export const GET = withMobileAuth\(verifyMobileRequest, /)
  })
})
