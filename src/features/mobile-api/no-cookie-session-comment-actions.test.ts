import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Contract for the batch 1 comment routes (owner, 22 Dec: one no-cookie-session contract test per route). Each route
 * runs inside withMobileAuth and reaches the website's comment code only through actions that take the bearer
 * member: feedQueriesFor(user) for reads, and services that take the member's id. The website's server actions
 * ('use server' modules, which find the member from cookies) are never imported.
 */
const ROUTES = {
  'POST /comments/:id/reaction': { file: 'src/app/api/mobile/v1/comments/[id]/reaction/route.ts', export: 'POST', call: 'mobilePostInteractions.reactToComment(user, id, request)' },
  'DELETE /comments/:id': { file: 'src/app/api/mobile/v1/comments/[id]/route.ts', export: 'DELETE', call: 'mobilePostInteractions.deleteComment(user, id)' },
  "POST /comments { action: 'edit' }": { file: 'src/app/api/mobile/v1/comments/route.ts', export: 'POST', call: 'mobilePostInteractions.comment(user, request)' },
}

const COOKIE_BOUND_MODULES = [
  '@/features/feed/actions',
  '@/features/feed/share-actions',
  '@/features/auth/aws-queries',
  '@/features/feed/queries',
]

const adapter = readFileSync('src/features/mobile-api/production-post-interactions.ts', 'utf8')
const core = readFileSync('src/features/mobile-api/post-interactions.ts', 'utf8')

describe('batch 1 comment routes never use the website cookie session', () => {
  for (const [name, route] of Object.entries(ROUTES)) {
    it(`${name} is a bearer route calling the shared handler with the bearer member`, () => {
      const source = readFileSync(route.file, 'utf8')
      expect(source).toMatch(new RegExp(`export const ${route.export} = withMobileAuth(<.*>)?\\(verifyMobileRequest, async \\(\\{ user`))
      expect(source).toContain(route.call)
      expect(source).not.toMatch(/'use server'|requireAwsUser|cookies\(/)
    })
  }

  it('wires each comment action to a service that takes the member id, or to feedQueriesFor(user)', () => {
    expect(adapter).toMatch(/^\s+feedQueriesFor,$/m)
    expect(adapter).toMatch(/commentForInteraction: \(actorId, commentId\) => feedRepository\.getCommentForInteraction\(actorId, commentId\),/)
    expect(adapter).toMatch(/setCommentReaction: setCommentReactionWithAurora,/)
    expect(adapter).toMatch(/updateComment: updateCommentWithAurora,/)
    expect(adapter).toMatch(/deleteComment: deleteCommentWithAurora,/)
    for (const forbidden of COOKIE_BOUND_MODULES.slice(0, 3)) expect(adapter).not.toContain(`'${forbidden}'`)
    expect(adapter).toMatch(/import \{ feedQueriesFor \} from '@\/features\/feed\/queries'/)
  })

  it('the shared handler runs every comment action as user.id and reads as the bearer member', () => {
    for (const call of [
      'deps.commentForInteraction(user.id, commentId)',
      'deps.setCommentReaction(user.id, commentId, reaction)',
      'deps.updateComment(user.id, commentId,',
      'deps.deleteComment(user.id, commentId)',
      'deps.feedQueriesFor(user)',
    ]) expect(core).toContain(call)
    expect(core).not.toMatch(/from '@\/features\/feed\/(actions|share-actions)'|requireAwsUser\b(?!.*type)/)
    for (const forbidden of COOKIE_BOUND_MODULES.slice(0, 2)) expect(core).not.toContain(`'${forbidden}'`)
  })
})
