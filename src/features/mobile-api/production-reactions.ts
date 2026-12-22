import { loadReactionDetailsWithAurora } from '@/features/feed/service'
import { createMobileReactions } from './reactions'

/**
 * Who reacted, for the member behind the bearer token: the website's reaction-list service, given that member's id
 * (never the website's loadReactionDetails action, which finds the member from the cookie session).
 */
export const mobileReactions = createMobileReactions({
  reactionDetails: (actorId, request) => loadReactionDetailsWithAurora(actorId, request),
})
