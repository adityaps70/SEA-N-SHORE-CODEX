import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Batch 4 contract (owner, 22 Dec, after the #806 sign-out bug): the community routes read and change memberships only
 * for the member behind the bearer token. The general rules are in no-cookie-session-contract.test.ts; this pins this
 * PR's wiring.
 */
const read = (path: string) => readFileSync(path, 'utf8')
const files = {
  adapter: 'src/features/mobile-api/production-communities.ts',
  factory: 'src/features/mobile-api/communities.ts',
  suggestions: 'src/features/community/discover-suggestions.ts',
  list: 'src/app/api/mobile/v1/communities/route.ts',
  detail: 'src/app/api/mobile/v1/communities/[slug]/route.ts',
  posts: 'src/app/api/mobile/v1/communities/[slug]/posts/route.ts',
  join: 'src/app/api/mobile/v1/communities/[slug]/join/route.ts',
  leave: 'src/app/api/mobile/v1/communities/[slug]/leave/route.ts',
}

describe('community routes never use the website cookie session', () => {
  it('import no cookie-bound reader, website action or server-action module', () => {
    for (const path of Object.values(files)) {
      const source = read(path)
      const imports = [...source.matchAll(/^import[^;]*?from '([^']+)'/gm)].map((match) => match[0])
      expect(imports.length, path).toBeGreaterThan(0)
      for (const line of imports) {
        expect(line, path).not.toMatch(/requireAwsUser|getAwsVerifiedUser|'@\/features\/[\w-]+\/(actions|[\w-]+-actions)'|\bgetSuggestedCommunities\b|@\/features\/admin\//)
      }
      expect(source, path).not.toMatch(/^'use server'/m)
    }
  })

  it('acts with the bearer member’s id and turns off the cookie-bound platform-admin check', () => {
    const adapter = read(files.adapter)
    expect(adapter).toMatch(/createCommunityService\(\{ canAccessPlatformAdmin: async \(\) => false \}\)/)
    expect(adapter).toMatch(/suggestedFor: \(user, limit\) => getSuggestedCommunitiesFor\(user, limit\)/)
    expect(adapter).toMatch(/^\s+feedQueriesFor,$/m)
    const factory = read(files.factory)
    expect(factory).toMatch(/deps\.service\.joinGroup\(user\.id, group\.id\)/)
    expect(factory).toMatch(/deps\.service\.leaveGroup\(user\.id, group\.id\)/)
    expect(factory).toMatch(/deps\.feedQueriesFor\(user\)\.getFeedPage\(/)
  })

  it('serves the routes only through withMobileAuth with the bearer verifier', () => {
    for (const path of [files.list, files.detail, files.posts]) {
      expect(read(path), path).toMatch(/export const GET = withMobileAuth(<.+>)?\(verifyMobileRequest, /)
    }
    for (const path of [files.join, files.leave]) {
      expect(read(path), path).toMatch(/export const POST = withMobileAuth(<.+>)?\(verifyMobileRequest, /)
    }
  })

  it('keeps the cookie-free suggestions reader the same as the website’s', () => {
    const suggestions = read('src/features/ranking/suggestions.ts')
    expect(suggestions).toMatch(/export async function getSuggestedCommunities\(limit = 6\) \{\n\s+return getSuggestedCommunitiesFor\(await requireAwsUser\(\), limit\)\n\}/)
    const forUser = suggestions.slice(suggestions.indexOf('export async function getSuggestedCommunitiesFor'))
    expect(forUser.slice(0, forUser.indexOf('\n}\n'))).not.toMatch(/requireAwsUser/)
  })
})
