import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for batch 3's Blocked & muted: GET /network/blocked and
 * DELETE /network/muted/:id. The website's page reads the member from the cookie session (requireAwsUser) and changes
 * things through server actions (unblockProfile, unmuteAction); the app uses the same repositories with the bearer
 * member's id. Unblocking stays POST /network/actions { action: 'unblock' }.
 */
const FILES = [
  'src/features/mobile-api/blocked.ts',
  'src/features/mobile-api/production-blocked.ts',
  'src/app/api/mobile/v1/network/blocked/route.ts',
  'src/app/api/mobile/v1/network/muted/[muteId]/route.ts',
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

describe('Blocked & muted never use the website cookie session', () => {
  it('import no server-action module and name no cookie-bound function', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [
        ...valueImports(source).flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|unblockProfile|unmuteAction|unmuteFromFeedAction)\b/.test(code(source))
          ? [`${file}: names a cookie-bound function`] : []),
      ]
    })
    expect(offending).toEqual([])
    // The rule would catch the website's own versions.
    expect(isServerActionModule('src/features/network/actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/signals/actions.ts')).toBe(true)
  })

  it('wires the repositories with the member’s id only', () => {
    const wiring = readFileSync('src/features/mobile-api/production-blocked.ts', 'utf8')
    expect(wiring).toMatch(/listBlocked: \(viewerId\) => blockedMembersRepository\.listBlockedByViewer\(viewerId\),/)
    expect(wiring).toMatch(/listMutes: \(viewerId\) => signalsRepository\.listMutes\(viewerId\),/)
    expect(wiring).toMatch(/unmute: \(viewerId, muteId\) => signalsRepository\.unmute\(viewerId, muteId\),/)
    const blocked = readFileSync('src/features/mobile-api/blocked.ts', 'utf8')
    expect(blocked).toMatch(/deps\.listBlocked\(user\.id\)/)
    expect(blocked).toMatch(/deps\.listMutes\(user\.id\)/)
    expect(blocked).toMatch(/deps\.unmute\(user\.id, muteId\)/)
  })

  it('leaves unblocking to POST /network/actions, with no second unblock route', () => {
    expect(readFileSync('src/features/mobile-api/network.ts', 'utf8')).toMatch(/case 'unblock': return actions\.unblock\(actorId, input\.targetId\)/)
    for (const file of FILES) expect(code(readFileSync(file, 'utf8'))).not.toMatch(/\bunblock\b/i)
  })
})
