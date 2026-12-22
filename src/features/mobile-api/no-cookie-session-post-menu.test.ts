import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 1 contract (owner, 22 Dec): the post menu routes run inside withMobileAuth for the member behind the bearer
 * token and never touch the website cookie session. The website's server actions for the same buttons
 * (features/feed/actions.ts, features/signals/actions.ts, features/network/actions.ts, features/feed/share-actions.ts)
 * read that session (requireAwsUser), so the app code must not import any 'use server' module.
 */
const ADAPTER = 'src/features/mobile-api/production-post-menu.ts'
const FACTORY = 'src/features/mobile-api/post-menu.ts'
const ROUTES: Record<string, string> = {
  'src/app/api/mobile/v1/posts/route.ts': 'mobilePostMenu.posts(user, request)',
  'src/app/api/mobile/v1/posts/[id]/route.ts': 'mobilePostMenu.remove(user, id)',
  'src/app/api/mobile/v1/posts/[id]/restore/route.ts': 'mobilePostMenu.restore(user, id)',
  'src/app/api/mobile/v1/posts/[id]/save/route.ts': 'mobilePostMenu.save(user, id, request)',
  'src/app/api/mobile/v1/posts/[id]/hide/route.ts': 'mobilePostMenu.hide(user, id, request)',
  'src/app/api/mobile/v1/posts/[id]/mute/route.ts': 'mobilePostMenu.mute(user, id, request)',
  'src/app/api/mobile/v1/posts/saved/route.ts': 'mobilePostMenu.saved(user)',
}

/** Value imports (not `import type`) of a file, by module. */
function valueImports(source: string) {
  return [...source.matchAll(/import\s+(?!type\s)[^'"]*?from\s+'([^']+)'/g)].map((match) => match[1]!)
}

/** The source file an '@/…' or './…' import resolves to, when it is one of ours. */
function resolveImport(specifier: string, fromFile: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

function isServerActionModule(path: string) {
  return /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))
}

describe('post menu: no website cookie session', () => {
  it('every route is behind withMobileAuth and calls the post menu with the bearer member', () => {
    for (const [file, call] of Object.entries(ROUTES)) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).toMatch(/withMobileAuth(<.+?>)?\(verifyMobileRequest, async \(\{ user/)
      expect(source, file).toContain(call)
    }
  })

  it('imports no server-action module (they read the cookie session) from the factory, the adapter or the routes', () => {
    const files = [FACTORY, ADAPTER, ...Object.keys(ROUTES)]
    const offending = files.flatMap((file) => valueImports(readFileSync(file, 'utf8'))
      .flatMap((specifier) => {
        const path = resolveImport(specifier, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }))
    expect(offending).toEqual([])
    // The check sees the website's actions for these buttons as server actions.
    for (const specifier of ['@/features/feed/actions', '@/features/signals/actions', '@/features/network/actions', '@/features/feed/share-actions']) {
      expect(isServerActionModule(resolveImport(specifier, ADAPTER)!), specifier).toBe(true)
    }
  })

  it('wires the bearer-bound feed reads, and services and mutes that take the member id', () => {
    const wiring = readFileSync(ADAPTER, 'utf8')
    expect(wiring).toMatch(/^  feedQueriesFor,$/m)
    expect(wiring).toMatch(/import \{ feedQueriesFor \} from '@\/features\/feed\/queries'/)
    expect(wiring).toMatch(/from '@\/features\/feed\/service'/)
    expect(wiring).toMatch(/import \{ signalsRepository \} from '@\/features\/signals\/repository'/)
    expect(wiring).not.toMatch(/requireAwsUser|getAwsVerifiedUser/)
    // The factory reads posts only through the member's own feed queries.
    expect(readFileSync(FACTORY, 'utf8')).toMatch(/deps\.feedQueriesFor\(user\)/)
  })
})
