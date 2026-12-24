import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 6 contract (@mentions): GET /mentions runs inside withMobileAuth for the member behind the bearer token and
 * never touches the website cookie session. The website's search (features/feed/mention-actions.ts) is a server
 * action with the cookie-bound people search; the app calls the plain module it wraps
 * (features/feed/mention-candidates.ts, moved out unchanged) with profileQueriesFor(user)'s search. The mention ids on
 * posts and comments travel through the routes batch 1 already pins (message-text-path-contract.test.ts).
 */
const ADAPTER = 'src/features/mobile-api/production-mentions.ts'
const FACTORY = 'src/features/mobile-api/mentions.ts'
const SHARED = ['src/features/feed/mention-candidates.ts', 'src/features/mobile-api/mention-ids.ts']
const ROUTE = 'src/app/api/mobile/v1/mentions/route.ts'

function valueImports(source: string) {
  return [...source.matchAll(/import\s+(?!type\s)[^'"]*?from\s+'([^']+)'/g)].map((match) => match[1]!)
}

function resolveImport(specifier: string, fromFile: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

function isServerActionModule(path: string) {
  return /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))
}

describe('mentions: no website cookie session', () => {
  it('the route is behind withMobileAuth and searches for the bearer member', () => {
    const source = readFileSync(ROUTE, 'utf8')
    expect(source).toMatch(/withMobileAuth(<.+?>)?\(verifyMobileRequest, async \(\{ user/)
    expect(source).toContain('mobileMentions.search(user, request)')
  })

  it('imports no server-action module from the factory, the adapter, the shared modules or the route', () => {
    const files = [FACTORY, ADAPTER, ...SHARED, ROUTE]
    const offending = files.flatMap((file) => valueImports(readFileSync(file, 'utf8'))
      .flatMap((specifier) => {
        const path = resolveImport(specifier, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }))
    expect(offending).toEqual([])
    expect(isServerActionModule(resolveImport('@/features/feed/mention-actions', ADAPTER)!)).toBe(true)
    for (const file of SHARED) expect(isServerActionModule(file), file).toBe(false)
  })

  it('wires the bearer member’s people search, never the cookie-bound one', () => {
    const wiring = readFileSync(ADAPTER, 'utf8')
    expect(wiring).toMatch(/import \{ profileQueriesFor \} from '@\/features\/profiles\/aws-queries'/)
    expect(wiring).toContain('const profiles = profileQueriesFor(user)')
    for (const file of [ADAPTER, FACTORY, ...SHARED]) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/requireAwsUser|getAwsVerifiedUser|import \{[^}]*\bgetAwsNetworkProfiles\b/)
    }
  })
})
