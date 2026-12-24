import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for batch 3's profile connection state and counts on
 * GET /profiles/:slug. The website's page reads them with getRelationshipState (the cookie session) and
 * getProfileNetworkSummary(viewer.id, …); the app uses getRelationshipStateFor(user, …) and the same summary with the
 * bearer member's id.
 */
const FILES = [
  'src/features/mobile-api/profiles.ts',
  'src/features/mobile-api/production-profiles.ts',
  'src/app/api/mobile/v1/profiles/[slug]/route.ts',
]

function valueImports(source: string) {
  return [...source.matchAll(/^import\s+(?!type\s)[\s\S]*?from\s+'([^']+)'/gm)].map((match) => match[1]!)
}

function resolve(fromFile: string, specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))
const code = (source: string) => source.replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, '')

describe('profile connection state and counts never use the website cookie session', () => {
  it('import no server-action module and name no cookie-bound function', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [
        ...valueImports(source).flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(/\b(requireAwsUser|getAwsVerifiedUser|getVerifiedUser|getRelationshipState|getPublicProfileBySlug|getNetworkHub|getPeopleSimilarTo)\b/.test(code(source))
          ? [`${file}: names a cookie-bound function`] : []),
      ]
    })
    expect(offending).toEqual([])
    // The website's getRelationshipState is the cookie-bound one; the app's is the For version.
    const network = readFileSync('src/features/network/queries.ts', 'utf8')
    expect(network).toMatch(/export async function getRelationshipState\(targetId: string\)[^{]*\{\s*return getRelationshipStateFor\(await requireAwsUser\(\), targetId\)/)
    expect(network).toMatch(/export async function getRelationshipStateFor\(user: Pick<AwsVerifiedUser, 'id'>, targetId: string\)/)
  })

  it('wires the relationship and counts with the bearer member', () => {
    // The profile route's production wiring (production-profiles.ts, with #785's portfolio).
    const wiring = readFileSync('src/features/mobile-api/production-profiles.ts', 'utf8')
    expect(wiring).toMatch(/relationshipFor: \(user, targetId\) => getRelationshipStateFor\(user, targetId\),/)
    expect(wiring).toMatch(/networkSummary: \(viewerId, profileId\) => getProfileNetworkSummary\(viewerId, profileId\),/)
    const profiles = readFileSync('src/features/mobile-api/profiles.ts', 'utf8')
    expect(profiles).toMatch(/dependencies\.relationshipFor\(user, profile\.id\)/)
    expect(profiles).toMatch(/dependencies\.networkSummary\(user\.id, profile\.id\)/)
    // The summary module reads by ids only: no session, no server action.
    const stats = readFileSync('src/features/profiles/profile-network-stats.ts', 'utf8')
    expect(isServerActionModule('src/features/profiles/profile-network-stats.ts')).toBe(false)
    expect(code(stats)).not.toMatch(/\b(requireAwsUser|getAwsVerifiedUser|getVerifiedUser|cookies)\b/)
  })
})
