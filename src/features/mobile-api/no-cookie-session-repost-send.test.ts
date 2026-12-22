import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for batch 1's repost and send routes: POST /posts { action: 'repost' },
 * POST /messages { action: 'send_post' } and GET /messages/share-recipients. The website's own versions of these
 * (features/feed/actions.ts repostPost, features/feed/share-actions.ts) are server actions that find the member from
 * the cookie session; the app's must use only code that takes the bearer member or the member's id.
 */
const FILES = [
  'src/features/mobile-api/share.ts',
  'src/features/mobile-api/production-share.ts',
  'src/app/api/mobile/v1/posts/route.ts',
  'src/app/api/mobile/v1/messages/route.ts',
  'src/app/api/mobile/v1/messages/share-recipients/route.ts',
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

describe('repost and send never use the website cookie session', () => {
  it('import no server-action module (they read the member from cookies) and no cookie-bound read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const imports = valueImports(source)
      expect(imports.length).toBeGreaterThan(0)
      return [
        ...imports.flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|getNetworkHub|sendPostToConnection|searchShareRecipients|startDirectConversationAction|sendMessageAction)\b/.test(source.replace(/^\s*(\/\/|\*).*$/gm, ''))
          ? [`${file}: names a cookie-bound function`] : []),
      ]
    })
    expect(offending).toEqual([])
  })

  it('the rule spots the website’s own actions', () => {
    expect(isServerActionModule('src/features/feed/actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/feed/share-actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/messaging/actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/feed/share-recipients.ts')).toBe(false)
    expect(valueImports(`import { a } from '@/x'\nimport type { B } from '@/y'`)).toEqual(['@/x'])
  })

  it('wires the bearer-bound reads and the services that take the member’s id', () => {
    const wiring = readFileSync('src/features/mobile-api/production-share.ts', 'utf8')
    expect(wiring).toMatch(/^import \{ feedQueriesFor \} from '@\/features\/feed\/queries'$/m)
    expect(wiring).toMatch(/^import \{ getNetworkHubFor \} from '@\/features\/network\/queries'$/m)
    expect(wiring).toMatch(/^import \{ repostPostWithAurora \} from '@\/features\/feed\/service'$/m)
    expect(wiring).toMatch(/networkHubFor: \(user, tab, searchQuery\) => getNetworkHubFor\(user, tab, searchQuery\),/)
    expect(wiring).toMatch(/startDirectConversation: \(actorId, targetProfileId\) => messaging\.startDirectConversation\(actorId, targetProfileId\),/)
    expect(wiring).toMatch(/sendMessage: \(actorId, input\) => messaging\.sendMessage\(actorId, input\),/)
    const share = readFileSync('src/features/mobile-api/share.ts', 'utf8')
    // Every read is for the member the route was given, and every write is as that member's id.
    expect(share.match(/deps\.feedQueriesFor\((\w+)\)/g)?.every((call) => call === 'deps.feedQueriesFor(user)')).toBe(true)
    expect(share).toMatch(/deps\.networkHubFor\(user, 'connections', parsed\.data\.query\)/)
    expect(share).toMatch(/deps\.repostPost\(user\.id, /)
    expect(share).toMatch(/deps\.messaging\.startDirectConversation\(user\.id, /)
    expect(share).toMatch(/deps\.messaging\.sendMessage\(user\.id, /)
  })
})
