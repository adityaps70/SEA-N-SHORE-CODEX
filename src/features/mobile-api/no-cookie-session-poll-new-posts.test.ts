import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 1 (poll voting, "N new posts" count): the owner's 22 Dec rule for every app route. These files read the feed
 * for the member behind the bearer token (feedQueriesFor(user)) and call website services with that member's id; they
 * never import the cookie-bound reads, requireAwsUser, or a website server-action ('use server') module.
 */
const FILES = [
  'src/features/mobile-api/poll-new-posts.ts',
  'src/features/mobile-api/production-poll-new-posts.ts',
  'src/app/api/mobile/v1/posts/[id]/vote/route.ts',
  'src/app/api/mobile/v1/feed/new-count/route.ts',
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

describe('poll voting and new posts count never use the website cookie session', () => {
  it('import no server action module, requireAwsUser or cookie-bound feed read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [...source.matchAll(/from\s+'([^']+)'/g)].flatMap(([, specifier]) => {
        const path = modulePath(specifier!)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }).concat(valueImports(source)
        .filter(({ name, module }) => name === 'requireAwsUser' || (module === '@/features/feed/queries' && name !== 'feedQueriesFor'))
        .map(({ name, module }) => `${file}: ${name} from ${module}`))
    })
    expect(offending).toEqual([])
    // The check would catch the website's own vote and count actions.
    expect(isServerActionModule(modulePath('@/features/feed/actions')!)).toBe(true)
  })

  it('wires the bearer-bound feed reads and the services that take the member id', () => {
    const wiring = readFileSync('src/features/mobile-api/production-poll-new-posts.ts', 'utf8')
    expect(wiring).toMatch(/^\s+feedQueriesFor,$/m)
    expect(wiring).toMatch(/setPollVote: \(actorId, postId, optionId\) => setPollVoteWithAurora\(actorId, postId, optionId\),/)
    expect(wiring).toMatch(/countNewPosts: \(viewerId, since\) => feedCandidateRepository\.countNewPosts\(viewerId, since\),/)
    const vote = readFileSync('src/features/mobile-api/poll-new-posts.ts', 'utf8')
    expect(vote).toMatch(/deps\.setPollVote\(user\.id, /)
    expect(vote).toMatch(/deps\.countNewPosts\(user\.id, /)
  })
})
