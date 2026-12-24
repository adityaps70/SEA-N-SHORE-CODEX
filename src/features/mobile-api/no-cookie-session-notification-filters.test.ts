import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for batch 3's notification filters (GET /notifications?filter=). The
 * filter is the website's pure rule (features/notifications/filters.ts); the list is still read through the bearer-bound
 * wiring the 22 Dec hotfix pinned (requireUser and getProfiles for the member behind the token).
 */
const FILES = [
  'src/features/mobile-api/notifications.ts',
  'src/features/mobile-api/production-notifications.ts',
  'src/app/api/mobile/v1/notifications/route.ts',
]

function valueImports(source: string) {
  return [...source.matchAll(/^import\s+(?!type\s)[^'\n]*from\s+'([^']+)'/gm)].map((match) => match[1]!)
}

function resolve(fromFile: string, specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))

describe('notification filters never use the website cookie session', () => {
  it('import no server-action module and none of the cookie-bound notification reads', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [
        ...valueImports(source).flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
      ]
    })
    expect(offending).toEqual([])
    // The filter module is pure: no database, session or server action.
    const filters = readFileSync('src/features/notifications/filters.ts', 'utf8')
    expect(valueImports(filters)).toEqual([])
    expect(isServerActionModule('src/features/notifications/actions.ts')).toBe(true)
  })

  it('imports the cookie-bound production queries nowhere in the app’s notification code', () => {
    for (const file of FILES) {
      const source = readFileSync(file, 'utf8')
      expect(source).not.toMatch(/import\s+\{[^}]*\b(getNotifications|getNotificationChrome|getUnreadNotificationCount|getAwsPublicProfilesByIds|requireAwsUser)\b[^}]*\}\s+from\s+'@\/features\/(notifications\/queries|profiles\/aws-queries|auth\/aws-queries)'/)
    }
  })

  it('keeps reading the list for the bearer member (the 22 Dec wiring) and filters only what it read', () => {
    const wiring = readFileSync('src/features/mobile-api/production-notifications.ts', 'utf8')
    expect(wiring).toMatch(/requireUser: async \(\) => user,/)
    expect(wiring).toMatch(/getProfiles: \(ids\) => profileQueriesFor\(user\)\.getAwsPublicProfilesByIds\(ids\),/)
    const notifications = readFileSync('src/features/mobile-api/notifications.ts', 'utf8')
    expect(notifications).toMatch(/const queries = deps\.queriesFor\(user\)/)
    expect(notifications).toMatch(/notificationMatchesFilter\(item, filter\)/)
  })
})
