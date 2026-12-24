import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 6 contract (video and document posts): the upload routes run inside withMobileAuth for the member behind the
 * bearer token and never touch the website cookie session. The website's server actions for the same steps
 * (features/feed/actions.ts) read that session, so the app reaches the steps they wrap (features/feed/media-uploads.ts,
 * moved out of actions.ts unchanged) with the member's id, and never the cookie-bound administrator poster check.
 */
const ADAPTER = 'src/features/mobile-api/production-create-post.ts'
const FACTORY = 'src/features/mobile-api/create-post.ts'
const SHARED = ['src/features/feed/media-uploads.ts', 'src/features/feed/media-upload-rules.ts']
const ROUTES: Record<string, string> = {
  'src/app/api/mobile/v1/posts/uploads/route.ts': 'mobileCreatePost.uploads(user, request)',
  'src/app/api/mobile/v1/posts/uploads/poster/route.ts': 'mobileCreatePost.posterUpload(user, request)',
  'src/app/api/mobile/v1/posts/uploads/discard/route.ts': 'mobileCreatePost.discardUpload(user, request)',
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

describe('post media uploads: no website cookie session', () => {
  it('every route is behind withMobileAuth and calls the upload step with the bearer member', () => {
    for (const [file, call] of Object.entries(ROUTES)) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).toMatch(/withMobileAuth(<.+?>)?\(verifyMobileRequest, async \(\{ user/)
      expect(source, file).toContain(call)
    }
  })

  it('imports no server-action module from the factory, the adapter, the shared upload steps or the routes', () => {
    const files = [FACTORY, ADAPTER, ...SHARED, ...Object.keys(ROUTES)]
    const offending = files.flatMap((file) => valueImports(readFileSync(file, 'utf8'))
      .flatMap((specifier) => {
        const path = resolveImport(specifier, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }))
    expect(offending).toEqual([])
    expect(isServerActionModule(resolveImport('@/features/feed/actions', ADAPTER)!)).toBe(true)
    // The shared steps are plain modules, not server actions.
    for (const file of SHARED) expect(isServerActionModule(file), file).toBe(false)
  })

  it('wires the upload steps that take the member id, and never the cookie session or the admin sign-in check', () => {
    const wiring = readFileSync(ADAPTER, 'utf8')
    expect(wiring).toMatch(/import \{ createPostMediaUploadsFor, createPostVideoPosterUploadFor, discardPendingPostMediaFor \} from '@\/features\/feed\/media-uploads'/)
    expect(wiring).toMatch(/createPosterUpload: \(profileId, poster\) => createPostVideoPosterUploadFor\(profileId, poster\),/)
    for (const file of [ADAPTER, FACTORY, ...SHARED]) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).not.toMatch(/requireAwsUser|getAwsVerifiedUser|canUsePlatformAdminAuthority|mfa-gate/)
    }
    // The website keeps its administrator backfill, wired in its own server action.
    expect(readFileSync('src/features/feed/actions.ts', 'utf8')).toMatch(/adminMayAdd: async \(profileId, videoStoragePath\) => await canUsePlatformAdminAuthority\(profileId\)/)
  })
})
