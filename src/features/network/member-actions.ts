import { messageForErrorCode } from '@/lib/errors/user-messages'
import { refreshPeopleSuggestionsQuietly, removePeopleSuggestionPair } from '@/features/ranking/people-refresh'
import { incrementRankingMetric } from '@/features/signals/repository'
import {
  acceptConnectionRequestWithAurora,
  blockProfileWithAurora,
  cancelConnectionRequestWithAurora,
  declineConnectionRequestWithAurora,
  followProfileWithAurora,
  removeConnectionWithAurora,
  sendConnectionRequestWithAurora,
  unblockProfileWithAurora,
  unfollowProfileWithAurora,
} from './service'
import { connectionActionSchema, targetProfileSchema } from './schemas'

/**
 * Network actions for a member already identified: the website's server actions (actions.ts, cookie sign-in) and the
 * mobile API (bearer token) both run these, so both get the same rules, quotas and follow-up work (People you may
 * know refreshed, metrics). Deliberately NOT a 'use server' file: these take the actor's id, which must come from a
 * verified sign-in, never from a browser.
 */
export type NetworkMemberActionResult = { ok: true } | { ok: false; code: string | null; error: string }

export function networkErrorMessage(code?: string | null) {
  switch (code) {
    case 'network_request_exists': return 'Request already sent.'
    case 'network_already_connected': return 'You’re already connected.'
    case 'network_interaction_unavailable':
    case 'network_action_not_allowed': return 'This interaction is not available.'
    case 'network_self_interaction': return 'You cannot perform this action on your own profile.'
    case 'network_connection_request_limit':
    case 'network_connection_request_cooldown': return messageForErrorCode(code)
    default: return 'We could not update this relationship. Please try again.'
  }
}

/**
 * Round G (G2): a person the member just asked to connect, followed or blocked leaves their People
 * you may know at once (both ways for a block), not at the next nightly run.
 */
async function dropSuggestion(actorId: string, targetId: string, bothWays = false) {
  try {
    await removePeopleSuggestionPair(actorId, targetId, bothWays)
  } catch {
    // Before migration 0083 there is no table; the live exclusions still hide the person.
  }
}

function failure(error: unknown): NetworkMemberActionResult {
  const code = error instanceof Error ? error.message : null
  return { ok: false, code: code?.startsWith('network_') ? code : null, error: networkErrorMessage(code) }
}

async function targetAction(
  actorId: string,
  targetId: string,
  action: (actorId: string, targetId: string) => Promise<unknown>,
  after?: (actorId: string, targetId: string) => Promise<void>,
): Promise<NetworkMemberActionResult> {
  const parsed = targetProfileSchema.safeParse({ targetId })
  if (!parsed.success) return { ok: false, code: 'invalid_request', error: 'Invalid member.' }
  try {
    await action(actorId, parsed.data.targetId)
    if (after) await after(actorId, parsed.data.targetId)
  } catch (error) {
    return failure(error)
  }
  return { ok: true }
}

async function connectionAction(
  actorId: string,
  connectionId: string,
  action: (actorId: string, connectionId: string) => Promise<unknown>,
  after?: (actorId: string) => Promise<void>,
): Promise<NetworkMemberActionResult> {
  const parsed = connectionActionSchema.safeParse({ connectionId })
  if (!parsed.success) return { ok: false, code: 'invalid_request', error: 'Invalid connection request.' }
  try {
    await action(actorId, parsed.data.connectionId)
    if (after) await after(actorId)
  } catch (error) {
    return failure(error)
  }
  return { ok: true }
}

export const networkMemberActions = {
  follow: (actorId: string, targetId: string) => targetAction(actorId, targetId, followProfileWithAurora, (actor, id) => dropSuggestion(actor, id)),
  unfollow: (actorId: string, targetId: string) => targetAction(actorId, targetId, unfollowProfileWithAurora),
  sendConnectionRequest: (actorId: string, targetId: string) => targetAction(actorId, targetId, sendConnectionRequestWithAurora, async (actor, id) => {
    await dropSuggestion(actor, id)
    void incrementRankingMetric('pymk.requests_sent')
  }),
  cancelConnectionRequest: (actorId: string, connectionId: string) => connectionAction(actorId, connectionId, cancelConnectionRequestWithAurora),
  // Round G (G2): a new connection changes mutual counts, so the member's suggestions are recomputed.
  acceptConnectionRequest: (actorId: string, connectionId: string) => connectionAction(actorId, connectionId, acceptConnectionRequestWithAurora, (actor) => refreshPeopleSuggestionsQuietly(actor)),
  declineConnectionRequest: (actorId: string, connectionId: string) => connectionAction(actorId, connectionId, declineConnectionRequestWithAurora),
  removeConnection: (actorId: string, connectionId: string) => connectionAction(actorId, connectionId, removeConnectionWithAurora),
  block: (actorId: string, targetId: string) => targetAction(actorId, targetId, blockProfileWithAurora, (actor, id) => dropSuggestion(actor, id, true)),
  unblock: (actorId: string, targetId: string) => targetAction(actorId, targetId, unblockProfileWithAurora),
}
