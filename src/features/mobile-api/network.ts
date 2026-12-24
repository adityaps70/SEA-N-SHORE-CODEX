import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { NetworkMemberActionResult, networkMemberActions } from '@/features/network/member-actions'
import { isPersonSuggestion } from '@/features/network/person-suggestion'
import { NETWORK_FOLLOW_VIEWS, NETWORK_TABS, type NetworkHubData, type NetworkProfile, type NetworkTab, type NetworkFollowView, type RelationshipState } from '@/features/network/types'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): My network, read and changed with the website's own code (features/network), so every rule is
 * the website's: blocks, privacy, readiness checks, the connection-request quota and 7-day cooldown, notifications.
 *
 * GET  /network?tab=connections|requests|following|discover&q=<search>&view=following|followers
 * POST /network/actions { action, targetId | connectionId }
 *
 * Only the fields listed here leave the server. Discover without a search is People you may know: organisation profiles
 * are left out there, as every website suggestion row does (features/network/person-suggestion.ts); a search on
 * Discover lists everyone it finds, as the website's search results do.
 */
export type MobileNetworkPerson = {
  id: string
  slug: string
  fullName: string
  headline: string | null
  rank: string | null
  location: string | null
  avatarUrl: string | null
  relationship: RelationshipState
  /** Connections: when the connection was made. */
  since: string | null
  /** People you may know: one plain line ("12 mutual connections"). */
  reason: string | null
  /** Following list: whether Message is offered (the server still decides when it is pressed). */
  canMessage: boolean | null
}

export type MobileNetworkPage = {
  tab: NetworkTab
  people: MobileNetworkPerson[]
  received: MobileNetworkPerson[]
  sent: MobileNetworkPerson[]
  incomingRequestCount: number
  totalCount: number
  followView: NetworkFollowView | null
}

export function toMobileNetworkPerson(profile: NetworkProfile): MobileNetworkPerson {
  return {
    id: profile.id,
    slug: profile.slug,
    fullName: profile.fullName,
    headline: profile.headline,
    rank: profile.rank,
    location: profile.location,
    avatarUrl: profile.avatarUrl ?? null,
    relationship: {
      following: profile.relationship.following,
      connection: { ...profile.relationship.connection },
    },
    since: profile.relationshipSince ?? null,
    reason: profile.suggestionReason ?? null,
    canMessage: profile.canMessage ?? null,
  }
}

export function toMobileNetworkPage(data: NetworkHubData): MobileNetworkPage {
  return {
    tab: data.tab,
    people: data.profiles.map(toMobileNetworkPerson),
    received: data.receivedRequests.map(toMobileNetworkPerson),
    sent: data.sentRequests.map(toMobileNetworkPerson),
    incomingRequestCount: data.incomingRequestCount,
    totalCount: data.totalCount,
    followView: data.followView ?? null,
  }
}

const listQuery = z.object({
  tab: z.enum(NETWORK_TABS).default('connections'),
  q: z.string().trim().max(100).default(''),
  view: z.enum(NETWORK_FOLLOW_VIEWS).default('following'),
})

const uuid = z.string().uuid()
const actionBody = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['follow', 'unfollow', 'connect', 'block', 'unblock']), targetId: uuid }).strict(),
  z.object({ action: z.enum(['cancel', 'accept', 'decline', 'remove']), connectionId: uuid }).strict(),
])
export type MobileNetworkAction = z.infer<typeof actionBody>

type MemberActions = Pick<typeof networkMemberActions,
  'follow' | 'unfollow' | 'sendConnectionRequest' | 'cancelConnectionRequest' | 'acceptConnectionRequest'
  | 'declineConnectionRequest' | 'removeConnection' | 'block' | 'unblock'>

type GetNetworkHub = (user: AwsVerifiedUser, tab: NetworkTab, searchQuery: string, followView: NetworkFollowView) => Promise<NetworkHubData>

/** The website's discover search needs the viewer's own profile; without one (onboarding unfinished) it throws this. */
const PROFILE_REQUIRED = 'Complete your professional profile to discover the network.'

function runAction(actions: MemberActions, actorId: string, input: MobileNetworkAction): Promise<NetworkMemberActionResult> {
  switch (input.action) {
    case 'follow': return actions.follow(actorId, input.targetId)
    case 'unfollow': return actions.unfollow(actorId, input.targetId)
    case 'connect': return actions.sendConnectionRequest(actorId, input.targetId)
    case 'block': return actions.block(actorId, input.targetId)
    case 'unblock': return actions.unblock(actorId, input.targetId)
    case 'cancel': return actions.cancelConnectionRequest(actorId, input.connectionId)
    case 'accept': return actions.acceptConnectionRequest(actorId, input.connectionId)
    case 'decline': return actions.declineConnectionRequest(actorId, input.connectionId)
    case 'remove': return actions.removeConnection(actorId, input.connectionId)
  }
}

function actionFailure(result: Extract<NetworkMemberActionResult, { ok: false }>) {
  switch (result.code) {
    case 'invalid_request': return mobileError(400, 'invalid_request', result.error)
    case 'network_request_exists':
    case 'network_already_connected': return mobileError(409, 'conflict', result.error)
    case 'network_connection_request_limit':
    case 'network_connection_request_cooldown': return mobileError(429, 'limit_reached', result.error)
    case 'network_interaction_unavailable':
    case 'network_action_not_allowed':
    case 'network_self_interaction': return mobileError(403, 'not_permitted', result.error)
    default: return mobileError(503, 'temporarily_unavailable', result.error)
  }
}

/** People you may know without organisation pages; the count is the list's own, as the website's is. */
function peopleYouMayKnow(data: NetworkHubData): NetworkHubData {
  const profiles = data.profiles.filter(isPersonSuggestion)
  return { ...data, profiles, totalCount: profiles.length }
}

export function createMobileNetwork(dependencies: { getNetworkHubFor: GetNetworkHub; actions: MemberActions }) {
  return {
    async list(user: AwsVerifiedUser, request: Request) {
      const params = new URL(request.url).searchParams
      const parsed = listQuery.safeParse({
        tab: params.get('tab') ?? undefined,
        q: params.get('q') ?? undefined,
        view: params.get('view') ?? undefined,
      })
      if (!parsed.success) return mobileError(400, 'invalid_request', 'This list isn’t available.')
      const { tab, q, view } = parsed.data
      try {
        const data = await dependencies.getNetworkHubFor(user, tab, q, view)
        return mobileJson(toMobileNetworkPage(tab === 'discover' && !q ? peopleYouMayKnow(data) : data))
      } catch (error) {
        if (error instanceof Error && error.message === PROFILE_REQUIRED) {
          return mobileError(403, 'onboarding_required', 'Finish your profile to discover people.')
        }
        throw error
      }
    },

    async act(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = actionBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'This action isn’t available.')
      const result = await runAction(dependencies.actions, user.id, parsed.data)
      if (!result.ok) return actionFailure(result)
      return mobileJson({ ok: true })
    },
  }
}
