import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Batch 4 contract (owner, 22 Dec, after the #806 sign-out bug): the event routes read and change seats only for the
 * member behind the bearer token, and take no payment. The general rules are in no-cookie-session-contract.test.ts;
 * this pins this PR's wiring.
 */
const read = (path: string) => readFileSync(path, 'utf8')
const files = {
  adapter: 'src/features/mobile-api/production-events.ts',
  factory: 'src/features/mobile-api/events.ts',
  list: 'src/app/api/mobile/v1/events/route.ts',
  mine: 'src/app/api/mobile/v1/events/my/route.ts',
  detail: 'src/app/api/mobile/v1/events/[id]/route.ts',
  attend: 'src/app/api/mobile/v1/events/[id]/attend/route.ts',
  withdraw: 'src/app/api/mobile/v1/events/[id]/withdraw/route.ts',
}

describe('event routes never use the website cookie session', () => {
  it('import no cookie-bound reader, website action, server-action module or payment code', () => {
    for (const path of Object.values(files)) {
      const source = read(path)
      const imports = [...source.matchAll(/^import[^;]*?from '([^']+)'/gm)].map((match) => match[0])
      expect(imports.length, path).toBeGreaterThan(0)
      for (const line of imports) {
        expect(line, path).not.toMatch(/requireAwsUser|getAwsVerifiedUser|'@\/features\/[\w-]+\/(actions|[\w-]+-actions)'|\bgetEventsForYou\b|@\/features\/(payments|billing)\//)
      }
      expect(source, path).not.toMatch(/^'use server'/m)
    }
  })

  it('acts with the bearer member’s id', () => {
    const adapter = read(files.adapter)
    expect(adapter).toMatch(/eventsForYouFor: \(user\) => getEventsForYouFor\(user\)/)
    expect(adapter).toMatch(/canAttend: \(profileId\) => userCan\(profileId, 'event\.attend'\)/)
    const factory = read(files.factory)
    expect(factory).toMatch(/deps\.canAttend\(user\.id\)/)
    expect(factory).toMatch(/deps\.repository\.attendEvent\(user\.id, id\)/)
    expect(factory).toMatch(/deps\.repository\.withdrawAttendance\(user\.id, id\)/)
    expect(factory).toMatch(/deps\.repository\.getEvent\(id, user\.id\)/)
  })

  it('serves the routes only through withMobileAuth with the bearer verifier', () => {
    for (const path of [files.list, files.mine, files.detail]) {
      expect(read(path), path).toMatch(/export const GET = withMobileAuth(<.+>)?\(verifyMobileRequest, /)
    }
    for (const path of [files.attend, files.withdraw]) {
      expect(read(path), path).toMatch(/export const POST = withMobileAuth(<.+>)?\(verifyMobileRequest, /)
    }
  })

  it('keeps the cookie-free For you reader the same as the website’s', () => {
    const suggestions = read('src/features/ranking/suggestions.ts')
    expect(suggestions).toMatch(/export async function getEventsForYou\(limit = 24\) \{\n\s+return getEventsForYouFor\(await requireAwsUser\(\), limit\)\n\}/)
    const forUser = suggestions.slice(suggestions.indexOf('export async function getEventsForYouFor'))
    expect(forUser.slice(0, forUser.indexOf('\n}\n'))).not.toMatch(/requireAwsUser/)
  })
})
