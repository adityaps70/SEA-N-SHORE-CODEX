import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 22 Dec hotfix contract: app requests carry a bearer token, never the website's cookie session. The website's
 * cookie-bound reads (they find "the signed-in member" from cookies, and throw AwsAuthenticationRequiredError, which
 * withMobileAuth answers as 401 auth_required) must not be used by app code. The bearer-bound versions are
 * profileQueriesFor(user) / getAwsOwnProfileFor(user), and requireUser: async () => user in a feature's factory.
 */
const COOKIE_BOUND: Record<string, string[]> = {
  '@/features/auth/aws-queries': ['requireAwsUser', 'getAwsVerifiedUser'],
  '@/features/profiles/aws-queries': [
    'getAwsOwnProfile',
    'getAwsPublicProfileBySlug',
    'getAwsPublicProfileById',
    'getAwsPublicProfilesByIds',
    'getAwsNetworkProfiles',
  ],
  '@/features/notifications/queries': ['getNotifications', 'getNotificationChrome', 'getUnreadNotificationCount'],
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

/** Named value imports per module: `import { a, b as c, type T } from 'm'` gives m -> [a, b]. */
function namedImports(source: string) {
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

const files = [...sourceFiles('src/features/mobile-api'), ...sourceFiles('src/app/api/mobile')]

/** Every module a source file imports, values and types alike (`import ... from 'm'`, `export ... from 'm'`). */
function importedModules(source: string) {
  return [...source.matchAll(/(?:import|export)\s[^'";]*?\sfrom\s+'([^']+)'|import\s+'([^']+)'/g)].map((match) => (match[1] ?? match[2])!)
}

/** The file an `@/` or relative import resolves to (src/x, x.ts, x.tsx, x/index.ts, x/index.tsx), or null. */
function resolveImport(module: string, fromFile: string) {
  const base = module.startsWith('@/') ? join('src', module.slice(2)) : module.startsWith('.') ? join(dirname(fromFile), module) : null
  if (!base) return null
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

/**
 * Server actions ('use server' modules: features/x/actions.ts, share-actions.ts, ...) find the member from the website's
 * cookie session (requireAwsUser), so app code calls the services and repositories they wrap, with the bearer member's
 * id, instead. A type-only import is harmless but refused too, to keep the rule simple to read.
 */
function serverActionImports(source: string, fromFile: string) {
  return importedModules(source).filter((module) => {
    const target = resolveImport(module, fromFile)
    return target !== null && /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*['"]use server['"]/.test(readFileSync(target, 'utf8'))
  })
}

/**
 * The stricter rule for the production wiring (owner, 22 Dec): a production-*.ts adapter takes from a query module
 * (features/x/aws-queries, features/x/queries, features/x/y-queries) only the "...For(user)" versions. The exceptions
 * below are checked by hand to never touch the cookie session; adding one needs the same check.
 */
const QUERY_MODULE = /^@\/features\/.+\/(aws-queries|queries|[\w-]+-queries)$/
const NOT_SESSION_BOUND: Record<string, string> = {
  resolveProductionCognitoPrincipal: 'resolves the member from the bearer access token it is given',
  hydratedMessagingMessageDto: 'pure row-to-DTO mapper',
  createNotificationQueries: 'factory; the adapter injects requireUser and getProfiles bound to the bearer member',
  getRecruiterContact: 'takes the viewer id as an argument',
  getProfilePortfolioById: 'takes the profile id; reads the stored portfolio and shown certificates, never the session',
}

function sessionBoundQueryImports(source: string) {
  return namedImports(source)
    .filter(({ module, name }) => QUERY_MODULE.test(module) && !name.endsWith('For') && !(name in NOT_SESSION_BOUND))
    .map(({ module, name }) => `${name} from ${module}`)
}

const productionAdapters = readdirSync('src/features/mobile-api')
  .filter((name) => /^production-.*\.ts$/.test(name) && !/\.test\.ts$/.test(name))
  .map((name) => join('src/features/mobile-api', name))

describe('app code never uses the website cookie session', () => {
  it('finds the app code (and its bearer-bound profile reads) to check', () => {
    expect(files.length).toBeGreaterThan(50)
    const imports = files.flatMap((file) => namedImports(readFileSync(file, 'utf8')))
    expect(imports).toContainEqual({ module: '@/features/profiles/aws-queries', name: 'profileQueriesFor' })
  })

  it('imports none of the cookie-bound reads', () => {
    const offending = files.flatMap((file) => namedImports(readFileSync(file, 'utf8'))
      .filter(({ module, name }) => COOKIE_BOUND[module]?.includes(name))
      .map(({ module, name }) => `${file}: ${name} from ${module}`))
    expect(offending).toEqual([])
  })

  it('production adapters take only the ...For(user) versions from query modules', () => {
    expect(productionAdapters.length).toBeGreaterThanOrEqual(16)
    const offending = productionAdapters.flatMap((file) => sessionBoundQueryImports(readFileSync(file, 'utf8')).map((found) => `${file}: ${found}`))
    expect(offending).toEqual([])
    // The rule catches the 22 Dec bug as it was written, and lets the fix through.
    expect(sessionBoundQueryImports(`import { getAwsPublicProfilesByIds } from '@/features/profiles/aws-queries'`))
      .toEqual(['getAwsPublicProfilesByIds from @/features/profiles/aws-queries'])
    expect(sessionBoundQueryImports(`import { getNotifications } from '@/features/notifications/queries'`)).toHaveLength(1)
    expect(sessionBoundQueryImports(`import { getConversationPeer } from '@/features/messaging/recipient-queries'`)).toHaveLength(1)
    expect(sessionBoundQueryImports(`import { profileQueriesFor } from '@/features/profiles/aws-queries'`)).toEqual([])
    expect(sessionBoundQueryImports(`import type { AwsVerifiedUser } from '@/features/auth/aws-queries'`)).toEqual([])
  })

  it('imports no server action module (they read the cookie session)', () => {
    const offending = files.flatMap((file) => serverActionImports(readFileSync(file, 'utf8'), file).map((module) => `${file}: ${module}`))
    expect(offending).toEqual([])
    // The rule sees the website's actions however they are imported, and lets the services they wrap through.
    const here = 'src/features/mobile-api/example.ts'
    expect(serverActionImports(`import { setFeedMode } from '@/features/feed/actions'`, here)).toEqual(['@/features/feed/actions'])
    expect(serverActionImports(`import type { FeedActionResult } from '@/features/feed/actions'`, here)).toEqual(['@/features/feed/actions'])
    expect(serverActionImports(`import {\n  sendPostToConnection,\n} from '@/features/feed/share-actions'`, here)).toEqual(['@/features/feed/share-actions'])
    expect(serverActionImports(`import { muteMemberAction } from '../signals/actions'`, here)).toEqual(['../signals/actions'])
    expect(serverActionImports(`import { followProfile } from '@/features/network/actions'`, here)).toEqual(['@/features/network/actions'])
    expect(serverActionImports(`import { feedPreferences } from '@/features/feed/preferences'`, here)).toEqual([])
    expect(serverActionImports(`import { setPostSavedWithAurora } from '@/features/feed/service'`, here)).toEqual([])
    expect(serverActionImports(`import { z } from 'zod'`, here)).toEqual([])
  })

  it('reads notification actors for the bearer member (GET /notifications)', () => {
    const wiring = readFileSync('src/features/mobile-api/production-notifications.ts', 'utf8')
    expect(wiring).toMatch(/requireUser: async \(\) => user,/)
    expect(wiring).toMatch(/getProfiles: \(ids\) => profileQueriesFor\(user\)\.getAwsPublicProfilesByIds\(ids\),/)
  })
})
