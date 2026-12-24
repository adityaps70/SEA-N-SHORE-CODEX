import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 6 contract (photo tags): GET /posts/photo-tag-candidates and DELETE /posts/:id/photo-tags/:mediaId run inside
 * withMobileAuth for the member behind the bearer token and never touch the website cookie session. The website's
 * versions (features/feed/photo-tag-actions.ts) are server actions with the cookie-bound getNetworkHub and
 * requireAwsUser; the app calls the plain module they wrap (features/feed/photo-tag-candidates.ts, moved out
 * unchanged) with getNetworkHubFor(user) and profileQueriesFor(user). The tags sent with a new post travel through
 * POST /posts, which message-text-path-contract.test.ts already pins.
 */
const ADAPTER = 'src/features/mobile-api/production-photo-tags.ts'
const FACTORY = 'src/features/mobile-api/photo-tags.ts'
const SHARED = 'src/features/feed/photo-tag-candidates.ts'
const ROUTES = {
  candidates: 'src/app/api/mobile/v1/posts/photo-tag-candidates/route.ts',
  remove: 'src/app/api/mobile/v1/posts/[id]/photo-tags/[mediaId]/route.ts',
}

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

describe('photo tags: no website cookie session', () => {
  it('both routes are behind withMobileAuth and act for the bearer member', () => {
    const candidates = readFileSync(ROUTES.candidates, 'utf8')
    expect(candidates).toMatch(/withMobileAuth(<.+?>)?\(verifyMobileRequest, async \(\{ user/)
    expect(candidates).toContain('mobilePhotoTags.candidates(user, request)')
    const remove = readFileSync(ROUTES.remove, 'utf8')
    expect(remove).toMatch(/withMobileAuth(<.+?>)?\(verifyMobileRequest, async \(\{ user/)
    expect(remove).toContain('mobilePhotoTags.remove(user, id, mediaId, request)')
  })

  it('imports no server-action module from the factory, the adapter, the shared module or the routes', () => {
    const files = [FACTORY, ADAPTER, SHARED, ROUTES.candidates, ROUTES.remove]
    const offending = files.flatMap((file) => valueImports(readFileSync(file, 'utf8'))
      .flatMap((specifier) => {
        const path = resolveImport(specifier, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }))
    expect(offending).toEqual([])
    expect(isServerActionModule('src/features/feed/photo-tag-actions.ts')).toBe(true)
    expect(isServerActionModule(SHARED)).toBe(false)
  })

  it('wires the bearer member’s connections and people search, never the cookie-bound ones', () => {
    const wiring = readFileSync(ADAPTER, 'utf8')
    expect(wiring).toContain("import { getNetworkHubFor } from '@/features/network/queries'")
    expect(wiring).toContain("getNetworkHubFor(user, 'connections', search)")
    expect(wiring).toContain('profileQueriesFor(user).getAwsNetworkProfiles(limit, search)')
    expect(wiring).toContain('removePhotoTagFor(actorId, input)')
    for (const file of [ADAPTER, FACTORY, SHARED]) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/requireAwsUser|getAwsVerifiedUser|\bgetNetworkHub\b(?!For)|import \{[^}]*\bgetAwsNetworkProfiles\b/)
    }
  })
})
