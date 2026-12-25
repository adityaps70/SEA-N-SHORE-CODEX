import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 7 (support requests and guides): the owner's 22 Dec rule for every app route. These files call the website's
 * support and guide repositories with the bearer member's id; they never import requireAwsUser, the cookie-bound
 * getSupportViewer or a website server-action ('use server') module (support/actions.ts is one; its member wording
 * moved to support/messages.ts).
 */
const FILES = [
  'src/features/mobile-api/support.ts',
  'src/features/mobile-api/guides.ts',
  'src/features/mobile-api/production-support.ts',
  'src/features/support/messages.ts',
  'src/app/api/mobile/v1/support/route.ts',
  'src/app/api/mobile/v1/support/requests/route.ts',
  'src/app/api/mobile/v1/support/requests/[id]/route.ts',
  'src/app/api/mobile/v1/guides/route.ts',
  'src/app/api/mobile/v1/guides/[slug]/route.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}
const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

function routeFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return routeFiles(path)
    return name === 'route.ts' ? [path] : []
  })
}

describe('support and guides never use the website cookie session', () => {
  it('import no server action module, no cookie-bound viewer and no cookie-session read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const actions = [...source.matchAll(/from\s+'([^']+)'/g)].flatMap(([, specifier]) => {
        const path = modulePath(specifier!, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      })
      const cookie = /\b(requireAwsUser|getAwsVerifiedUser|requireUser|getVerifiedUser|getSupportViewer)\b/.test(source.replace(/import type[^\n]*\n/g, '')) ? [`${file}: cookie session`] : []
      return [...actions, ...cookie]
    })
    expect(offending).toEqual([])
    expect(isServerActionModule('src/features/support/actions.ts')).toBe(true)
  })

  it('wires every support call to the member id the app route passes', () => {
    const wiring = readFileSync('src/features/mobile-api/production-support.ts', 'utf8')
    for (const call of ['loadSupportViewer(profileId, email)', 'listTicketsForMember(profileId)', 'getTicketForMember(profileId, ticketId)', 'replyAsMember(profileId, ticketId, body)']) {
      expect(wiring).toContain(call)
    }
    const factory = readFileSync('src/features/mobile-api/support.ts', 'utf8')
    for (const call of ['deps.list(user.id)', 'deps.get(user.id, ticketId)', 'deps.reply(user.id, ', 'senderProfileId: user.id', 'deps.viewer(user.id, user.email)']) expect(factory).toContain(call)
  })

  it('takes support text only at POST /support (one exact path for the edge firewall)', () => {
    const posts = routeFiles('src/app/api/mobile/v1/support').filter((file) => /export const (POST|PUT|PATCH)\b/.test(readFileSync(file, 'utf8')))
    expect(posts).toEqual(['src/app/api/mobile/v1/support/route.ts'])
    for (const file of routeFiles('src/app/api/mobile/v1/guides')) expect(readFileSync(file, 'utf8')).not.toMatch(/export const (POST|PUT|PATCH|DELETE)\b/)
  })
})
