import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Batch 1 contract (owner, 22 Dec, after the #806 sign-out bug): the who-reacted routes and the author/me fields read
 * only for the member behind the bearer token. The general rules are in no-cookie-session-contract.test.ts; this pins
 * this PR's wiring.
 */
const read = (path: string) => readFileSync(path, 'utf8')
const files = {
  adapter: 'src/features/mobile-api/production-reactions.ts',
  factory: 'src/features/mobile-api/reactions.ts',
  postRoute: 'src/app/api/mobile/v1/posts/[id]/reactions/route.ts',
  commentRoute: 'src/app/api/mobile/v1/comments/[id]/reactions/route.ts',
  meRoute: 'src/app/api/mobile/v1/me/route.ts',
}

describe('who reacted and author fields never use the website cookie session', () => {
  it('reads reactors through the service with the bearer member’s id, never the website action', () => {
    const adapter = read(files.adapter)
    expect(adapter).toMatch(/import \{ loadReactionDetailsWithAurora \} from '@\/features\/feed\/service'/)
    expect(adapter).toMatch(/reactionDetails: \(actorId, request\) => loadReactionDetailsWithAurora\(actorId, request\)/)
    expect(read(files.factory)).toMatch(/deps\.reactionDetails\(user\.id, parsed\.data\)/)
    for (const path of Object.values(files)) {
      const source = read(path)
      const imports = [...source.matchAll(/^import[^;]*?from '([^']+)'/gm)].map((match) => match[0])
      expect(imports.length, path).toBeGreaterThan(0)
      for (const line of imports) {
        expect(line, path).not.toMatch(/requireAwsUser|getAwsVerifiedUser|'@\/features\/[\w-]+\/(actions|[\w-]+-actions)'|\bloadReactionDetails\b/)
      }
      expect(source, path).not.toMatch(/^'use server'/m)
    }
  })

  it('serves the routes only through withMobileAuth with the bearer verifier', () => {
    for (const path of [files.postRoute, files.commentRoute, files.meRoute]) {
      expect(read(path), path).toMatch(/export const GET = withMobileAuth(<.+>)?\(verifyMobileRequest, /)
    }
    expect(read(files.meRoute)).toMatch(/await getAwsOwnProfileFor\(user\)/)
  })
})
