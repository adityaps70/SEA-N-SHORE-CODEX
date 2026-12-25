import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for part H: grouped Discover and the connections sort (H1), deleting
 * notifications (H3) and "Seen" (H4). The website's versions find the member from the cookie session
 * (network/queries.ts getNetworkHub, getPeopleSuggestions, isPeopleRankingEnabled; notifications/actions.ts
 * deleteNotifications, a server action); the app's must use only code that takes the bearer member.
 */
const FILES = [
  'src/features/mobile-api/network.ts',
  'src/features/mobile-api/production-network.ts',
  'src/app/api/mobile/v1/network/route.ts',
  'src/features/mobile-api/notifications.ts',
  'src/features/mobile-api/production-notifications.ts',
  'src/app/api/mobile/v1/notifications/delete/route.ts',
  'src/features/mobile-api/messages.ts',
  'src/features/mobile-api/production-messages.ts',
  'src/app/api/mobile/v1/messages/[conversationId]/route.ts',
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
const code = (source: string) => source.replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, '')

describe('part H never uses the website cookie session', () => {
  it('imports no server-action module and names no cookie-bound function', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [
        ...valueImports(source).flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|isPeopleRankingEnabled|getPeopleSuggestions|getNetworkHub|deleteNotifications|deleteNotification)\b/.test(code(source))
          ? [`${file}: names a cookie-bound function`] : []),
      ]
    })
    expect(offending).toEqual([])
  })

  it('the rule spots the website’s own actions', () => {
    expect(isServerActionModule('src/features/notifications/actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/notifications/repository.ts')).toBe(false)
    expect(isServerActionModule('src/features/network/queries.ts')).toBe(false)
  })

  it('every new read and change is for the member the route was given', () => {
    const network = readFileSync('src/features/mobile-api/network.ts', 'utf8')
    expect(network).toMatch(/grouping\.enabled\(user\.id\)/)
    expect(network).toMatch(/grouping\.suggestions\(user, limit, key\)/)
    const notifications = readFileSync('src/features/mobile-api/notifications.ts', 'utf8')
    expect(notifications).toMatch(/deps\.deleteMany\(user\.id, ids\)/)
    expect(readFileSync('src/features/mobile-api/production-notifications.ts', 'utf8')).toMatch(/deleteMany: deleteNotificationsInAurora,/)
    const messages = readFileSync('src/features/mobile-api/messages.ts', 'utf8')
    expect(messages).toMatch(/deps\.otherReadCursor\(user\.id, conversationId\)/)
    expect(readFileSync('src/features/mobile-api/production-messages.ts', 'utf8'))
      .toMatch(/otherReadCursor: \(viewerId, conversationId\) => messagingRepository\.findOtherParticipantReadCursor\(conversationId, viewerId\),/)
  })
})
