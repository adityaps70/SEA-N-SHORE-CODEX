import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { NetworkMemberActionResult, networkMemberActions } from '@/features/network/member-actions'
import { dedupePeopleSections } from '@/features/network/people-section-dedupe'
import { isPersonSuggestion } from '@/features/network/person-suggestion'
import { NETWORK_FOLLOW_VIEWS, NETWORK_TABS, type NetworkHubData, type NetworkProfile, type NetworkTab, type NetworkFollowView, type RelationshipState } from '@/features/network/types'
import { PEOPLE_SECTIONS, PEOPLE_SECTION_LABELS, type PeopleSection } from '@/features/ranking/people-scorer'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): My network, read and changed with the website's own code (features/network), so every rule is
 * the website's: blocks, privacy, readiness checks, the connection-request quota and 7-day cooldown, notifications.
 *
 * GET  /network?tab=connections|requests|following|discover&q=<search>&view=following|followers
 * POST /network/actions { action, targetId | connectionId }
 *
 * H1, the website's /network page (app/(app)/network/page.tsx):
 * - tab=discover (no q, no section): `people` as before, plus `sections` (People you may know grouped by why: 12 each,
 *   in priority order, a person only in the first section that lists them, empty sections dropped) and `more` (the
 *   rest of `people`, "More people you may know"). While people suggestions are off for the member: `sections: []` and
 *   `more` = `people`.
 * - tab=discover&section=<key> (no q): `people` is that section (40 at most; none while suggestions are off), with
 *   `section` and `sectionLabel`.
 * - tab=connections&sort=recent|name: recent (default) keeps today's order (most recently connected first); name
 *   sorts by name as the website does.
 * An unknown section or sort answers 400 "This list isn’t available."; on other tabs they change nothing.
 *
 * Discover without a search is People you may know: organisation profiles are left out of `people`, every section and
 * `more`, as every website suggestion row does (features/network/person-suggestion.ts); a search on Discover lists
 * everyone it finds, as the website's search results do.
 *
 * Only the fields listed here leave the server.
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
  /** Show the "Founding Member" badge next to the name (owner, 28 Dec 2026): lifetime plan holder, not hidden. */
  foundingMember: boolean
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

export type MobileNetworkSection = { key: PeopleSection; label: string; people: MobileNetworkPerson[] }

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
    foundingMember: profile.foundingMember === true,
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
  section: z.enum(PEOPLE_SECTIONS).optional(),
  sort: z.enum(['recent', 'name']).default('recent'),
})

/** The website's grouped Discover: 12 a section, 40 for one section's own list. */
const SECTION_PREVIEW = 12
const SECTION_LIST = 40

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

/** People you may know by section (network/queries.ts getPeopleSuggestionsFor) and the switch that turns them on. */
type PeopleGrouping = {
  /** ranking/switches.ts isRankingEnabled('people', profileId): the member-taking switch, no cookie session. */
  enabled: (profileId: string) => Promise<boolean>
  suggestions: (user: AwsVerifiedUser, limit: number, section: PeopleSection) => Promise<NetworkProfile[]>
}

/** H1: the website's grouped Discover (sections and "More people you may know"), or one section's list. */
async function discoverGroups(grouping: PeopleGrouping | undefined, user: AwsVerifiedUser, page: MobileNetworkPage, section: PeopleSection | undefined) {
  // The website's rule: grouped only while people suggestions are on (a failed check counts as off).
  const enabled = grouping ? await grouping.enabled(user.id).catch(() => false) : false
  const suggestions = async (limit: number, key: PeopleSection) => (
    enabled && grouping ? (await grouping.suggestions(user, limit, key).catch(() => [])).filter(isPersonSuggestion).map(toMobileNetworkPerson) : []
  )
  if (section) {
    const people = await suggestions(SECTION_LIST, section)
    return { ...page, people, totalCount: people.length, section, sectionLabel: PEOPLE_SECTION_LABELS[section] }
  }
  if (!enabled) return { ...page, sections: [] as MobileNetworkSection[], more: page.people }
  const lists = await Promise.all(PEOPLE_SECTIONS.map(async (key) => ({ key, profiles: await suggestions(SECTION_PREVIEW, key) })))
  const { sections, more } = dedupePeopleSections(lists, page.people)
  return {
    ...page,
    sections: sections.map(({ key, profiles }): MobileNetworkSection => ({ key, label: PEOPLE_SECTION_LABELS[key], people: profiles })),
    more,
  }
}

export function createMobileNetwork(dependencies: { getNetworkHubFor: GetNetworkHub; actions: MemberActions; grouping?: PeopleGrouping }) {
  return {
    async list(user: AwsVerifiedUser, request: Request) {
      const params = new URL(request.url).searchParams
      const parsed = listQuery.safeParse({
        tab: params.get('tab') ?? undefined,
        q: params.get('q') ?? undefined,
        view: params.get('view') ?? undefined,
        section: params.get('section') ?? undefined,
        sort: params.get('sort') ?? undefined,
      })
      if (!parsed.success) return mobileError(400, 'invalid_request', 'This list isn’t available.')
      const { tab, q, view, section, sort } = parsed.data
      try {
        const data = await dependencies.getNetworkHubFor(user, tab, q, view)
        const page = toMobileNetworkPage(tab === 'discover' && !q ? peopleYouMayKnow(data) : data)
        if (tab === 'discover' && !q) return mobileJson(await discoverGroups(dependencies.grouping, user, page, section))
        // The website's "Name A–Z" (sortProfiles); "Recently added" is the hub's own order.
        if (tab === 'connections' && sort === 'name') return mobileJson({ ...page, people: [...page.people].sort((left, right) => left.fullName.localeCompare(right.fullName)) })
        return mobileJson(page)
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
