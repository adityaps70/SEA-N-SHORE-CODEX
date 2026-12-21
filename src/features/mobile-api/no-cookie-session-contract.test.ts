import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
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

  it('reads notification actors for the bearer member (GET /notifications)', () => {
    const wiring = readFileSync('src/features/mobile-api/production-notifications.ts', 'utf8')
    expect(wiring).toMatch(/requireUser: async \(\) => user,/)
    expect(wiring).toMatch(/getProfiles: \(ids\) => profileQueriesFor\(user\)\.getAwsPublicProfilesByIds\(ids\),/)
  })
})
