import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { reactionDetailsSchema, type ReactionDetailsInput } from '@/features/feed/schemas'
import type { PostReactionType, ReactionDetailsPage } from '@/features/feed/types'
import { toMobileAuthor, type MobileAuthor } from './feed'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1): who reacted to a post or a comment (tap the reaction icons), read with the website's own
 * reaction list (features/feed/service.ts getReactionDetails, behind the website's loadReactionDetails): the viewer
 * must be able to see the post or comment (blocks, private groups, deleted posts), the order is the website's
 * (latest first) and blocked members are left out by the website's query.
 *
 * GET /posts/:id/reactions[?reaction=like|support|respect|on_point][&cursor=<token>]
 * GET /comments/:id/reactions[?reaction=…][&cursor=<token>]
 *      → 200 { reactors, nextCursor }  30 a page; `nextCursor` is opaque: send it back as `cursor`, or null at the end.
 *        Each reactor: { id, slug, fullName, avatarUrl, headline, rank, currentOrganization, reaction, reactedAt }.
 *
 * Errors: 400 invalid_request (an unknown reaction or a cursor this list did not give), 404 not_found (a post or comment
 * the viewer can't see). Never 401 for these: the app signs out on 401.
 */
/** Who reacted: the author fields without the Founding Member badge, which the website's list does not show either. */
export type MobileReactor = Omit<MobileAuthor, 'foundingMember'> & { reaction: PostReactionType; reactedAt: string }

function reactorFields(author: MobileAuthor): Omit<MobileAuthor, 'foundingMember'> {
  return { id: author.id, slug: author.slug, fullName: author.fullName, avatarUrl: author.avatarUrl, headline: author.headline, rank: author.rank, currentOrganization: author.currentOrganization }
}
export type MobileReactorsPage = { reactors: MobileReactor[]; nextCursor: string | null }

/** The website's reaction modal loads 30 at a time. */
export const MOBILE_REACTORS_PAGE_SIZE = 30

export type MobileReactionsDependencies = {
  /** The website's reaction list for this member (features/feed/service.ts getReactionDetails). */
  reactionDetails: (actorId: string, request: ReactionDetailsInput) => Promise<ReactionDetailsPage>
}

type Target = 'post' | 'comment'

const UNAVAILABLE: Record<Target, string> = {
  post: 'This post isn’t available.',
  comment: 'This comment isn’t available.',
}

const uuid = z.string().uuid()

function iso(value: string | Date) {
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? String(value) : time.toISOString()
}

export function toMobileReactorsPage(page: ReactionDetailsPage): MobileReactorsPage {
  return {
    reactors: page.reactors.map((reactor) => ({ ...reactorFields(toMobileAuthor(reactor)), reaction: reactor.reaction, reactedAt: iso(reactor.reactedAt) })),
    nextCursor: page.nextCursor,
  }
}

export function createMobileReactions(deps: MobileReactionsDependencies) {
  async function list(user: AwsVerifiedUser, targetType: Target, targetId: string, request: Request) {
    if (!uuid.safeParse(targetId).success) return mobileError(404, 'not_found', UNAVAILABLE[targetType])
    const params = new URL(request.url).searchParams
    const reaction = params.get('reaction')
    const cursor = params.get('cursor')
    const parsed = reactionDetailsSchema.safeParse({
      targetType,
      targetId,
      ...(reaction !== null ? { reaction } : {}),
      ...(cursor !== null ? { cursor } : {}),
      limit: MOBILE_REACTORS_PAGE_SIZE,
    })
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0]
      return mobileError(400, 'invalid_request', field === 'cursor' ? 'This list has changed. Pull to refresh.' : 'Invalid reaction.')
    }
    try {
      return mobileJson(toMobileReactorsPage(await deps.reactionDetails(user.id, parsed.data)))
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      if (code === 'feed_interaction_unavailable') return mobileError(404, 'not_found', UNAVAILABLE[targetType])
      if (code === 'feed_reaction_cursor_invalid') return mobileError(400, 'invalid_request', 'This list has changed. Pull to refresh.')
      throw error
    }
  }

  return {
    /** GET /api/mobile/v1/posts/:id/reactions */
    post: (user: AwsVerifiedUser, postId: string, request: Request) => list(user, 'post', postId, request),
    /** GET /api/mobile/v1/comments/:id/reactions */
    comment: (user: AwsVerifiedUser, commentId: string, request: Request) => list(user, 'comment', commentId, request),
  }
}
