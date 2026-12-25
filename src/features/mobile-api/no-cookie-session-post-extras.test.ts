import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Parity part C (owner's rule after #806): "Post as", "Show less like this" and the Discover filter use bearer-bound
 * feed reads (feedQueriesFor(user)) and repositories that take the member's id. They never import requireAwsUser, a
 * cookie-bound read, or a website server-action ('use server') module such as signals/actions or feed/actions.
 */
const FILES = [
  'src/features/mobile-api/post-extras.ts',
  'src/features/mobile-api/production-post-extras.ts',
  'src/features/mobile-api/create-post.ts',
  'src/features/mobile-api/network.ts',
  'src/features/network/person-suggestion.ts',
  'src/app/api/mobile/v1/posts/publishers/route.ts',
  'src/app/api/mobile/v1/posts/[id]/feedback/route.ts',
]
const COOKIE_FEED_READS = ['getPostById', 'getPostingOrganizations', 'getFeedPage', 'getSavedPosts']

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

describe('parity part C routes never use the website cookie session', () => {
  it('import no server action module, requireAwsUser or cookie-bound feed read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [...source.matchAll(/from\s+'([^']+)'/g)].flatMap(([, specifier]) => {
        const path = modulePath(specifier!)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }).concat(valueImports(source)
        .filter(({ name, module }) => name === 'requireAwsUser' || (module === '@/features/feed/queries' && COOKIE_FEED_READS.includes(name)))
        .map(({ name, module }) => `${file}: ${name} from ${module}`))
    })
    expect(offending).toEqual([])
    // The check would catch the website's own feedback and post actions.
    expect(isServerActionModule(modulePath('@/features/signals/actions')!)).toBe(true)
    expect(isServerActionModule(modulePath('@/features/feed/actions')!)).toBe(true)
  })

  it('wires reads and writes that take the bearer member or their id', () => {
    const wiring = readFileSync('src/features/mobile-api/production-post-extras.ts', 'utf8')
    expect(wiring).toMatch(/^\s+feedQueriesFor,$/m)
    expect(wiring).toMatch(/recordFeedback: \(viewerId, postId, kind\) => signalsRepository\.recordFeedFeedback\(viewerId, postId, kind\),/)
    expect(wiring).toMatch(/countMetric: \(metric\) => \{ void incrementRankingMetric\(metric\) \},/)
    const routes = readFileSync('src/features/mobile-api/post-extras.ts', 'utf8')
    expect(routes).toMatch(/deps\.feedQueriesFor\(user\)\.getPostingOrganizations\(\)/)
    expect(routes).toMatch(/deps\.feedQueriesFor\(user\)\.getPostById\(postId\)/)
    expect(routes).toMatch(/deps\.recordFeedback\(user\.id, postId, parsed\.data\.kind\)/)
  })

  it('serves the routes only through withMobileAuth with the bearer verifier', () => {
    expect(readFileSync('src/app/api/mobile/v1/posts/publishers/route.ts', 'utf8')).toMatch(/export const GET = withMobileAuth\(verifyMobileRequest, /)
    expect(readFileSync('src/app/api/mobile/v1/posts/[id]/feedback/route.ts', 'utf8')).toMatch(/export const POST = withMobileAuth<.+>\(verifyMobileRequest, /)
  })

  it('keeps the website’s own words for an organization the member may no longer post for', () => {
    const website = readFileSync('src/features/feed/actions.ts', 'utf8').match(/const ORGANIZATION_POST_FORBIDDEN_MESSAGE = '([^']+)'/)?.[1]
    const app = readFileSync('src/features/mobile-api/create-post.ts', 'utf8').match(/export const ORGANIZATION_POST_FORBIDDEN = '([^']+)'/)?.[1]
    expect(website).toBeTruthy()
    expect(app).toBe(website)
  })
})
