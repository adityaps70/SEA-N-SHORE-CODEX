import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { GROUP_ROLE_LABELS, viewerCanSeeGroupContent, type CommunityGroup, type GroupMember, type GroupRole } from '@/features/community/types'
import type { HashtagSuggestion } from '@/features/hashtags/repository'
import {
  PROFILE_NETWORK_LIST_LIMIT,
  profileNetworkLockedCopy,
  PROFILE_NETWORK_LISTS,
  type ProfileNetworkList,
  type ProfileNetworkSummary,
} from '@/features/profiles/profile-network-links'
import type { PublicProfile } from '@/features/profiles/types'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1): small routes the mobile session asked for on 22 Dec, for things the website already does.
 * Each is a thin wrapper over the website's own code, with the website's rules and words:
 *
 * GET    /communities/:slug/members?q=          a community's Members tab (features/community: listMembers)
 * POST   /network/suggestions/:profileId/dismiss  the X on a "People you may know" card (features/signals)
 * DELETE /network/suggestions/:profileId/dismiss  its "Undo"
 * GET    /profiles/:slug/network?list=connections|followers|following
 *                                                another member's network lists (features/profiles/profile-network-stats)
 * GET    /hashtags?q=                           the composer's "#" suggestions (features/hashtags)
 *
 * The website shows these lists in one piece (up to 200 community members, the 100 most recent of a network list),
 * not in pages, so the app gets the same: `limited` says when the list stops at the website's limit.
 * No text is posted: every write is a text-free POST or DELETE on a per-id path, so the edge firewall needs no change.
 */

export type MobileCommunityMember = {
  profileId: string
  slug: string | null
  fullName: string
  headline: string | null
  avatarUrl: string | null
  role: GroupRole
  /** The website's label: Owner, Moderator or Member. */
  roleLabel: string
  /** A Sea N Shore administrator who joined (the website shows a "Sea N Shore admin" chip). */
  isPlatformAdmin: boolean
  joinedAt: string | null
}

export type MobileNetworkListPerson = {
  id: string
  slug: string
  fullName: string
  headline: string | null
  rank: string | null
  location: string | null
  avatarUrl: string | null
}

/** The website's community member list: 200 at most (repository default), searched by name or headline. */
export const COMMUNITY_MEMBERS_LIMIT = 200
const MEMBER_QUERY_MAX = 100
const HASHTAG_QUERY_MAX = 64

export type MobileExtraRoutesDependencies = {
  /** The community as this member sees it (membership, visibility), or null. */
  getCommunity: (viewerId: string, slug: string) => Promise<CommunityGroup | null>
  listCommunityMembers: (groupId: string, options: { search: string }) => Promise<GroupMember[]>
  /** The website's member avatar link (createMediaImageSrc). */
  avatarUrl: (path: string) => Promise<string>
  dismissSuggestion: (viewerId: string, targetId: string) => Promise<void>
  undoDismissSuggestion: (viewerId: string, targetId: string) => Promise<void>
  /** Fire-and-forget metric the website counts after a dismissal ('pymk.dismissed'). */
  countDismissal: () => void
  /** Bearer-bound profile reads (profileQueriesFor(user)): blocks and account state apply as on the website. */
  getProfileBySlug: (user: AwsVerifiedUser, slug: string) => Promise<PublicProfile | null>
  getProfilesByIds: (user: AwsVerifiedUser, ids: string[]) => Promise<PublicProfile[]>
  getNetworkSummary: (viewerId: string, profileId: string) => Promise<ProfileNetworkSummary | null>
  /** The list's ids, or null when the member's "Who can see my connections" choice hides it from this viewer. */
  getNetworkListIds: (viewerId: string, profileId: string, list: ProfileNetworkList) => Promise<string[] | null>
  searchHashtags: (query: string) => Promise<HashtagSuggestion[]>
}

const uuid = z.string().uuid()
const NETWORK_LIST = z.enum(PROFILE_NETWORK_LISTS)

function firstNameOf(fullName: string) {
  return fullName.trim().split(/\s+/)[0] || 'This member'
}

function emptyCopy(list: ProfileNetworkList, firstName: string) {
  if (list === 'connections') return `${firstName} has no connections yet.`
  if (list === 'followers') return `Nobody follows ${firstName} yet.`
  return `${firstName} is not following anyone yet.`
}

function toListPerson(profile: PublicProfile): MobileNetworkListPerson {
  return {
    id: profile.id,
    slug: profile.slug,
    fullName: profile.fullName,
    headline: profile.headline,
    rank: profile.rank,
    location: profile.location,
    avatarUrl: profile.avatarUrl ?? null,
  }
}

export function createMobileExtraRoutes(deps: MobileExtraRoutesDependencies) {
  return {
    /** The Members tab: the website's own visibility (public, or an active member of a private community). */
    async communityMembers(user: AwsVerifiedUser, slug: string, url: URL) {
      if (!slug || slug.length > 200) return mobileError(404, 'not_found', 'This group could not be found.')
      const group = await deps.getCommunity(user.id, slug)
      if (!group || group.archived) return mobileError(404, 'not_found', 'This group could not be found.')
      if (!viewerCanSeeGroupContent(group)) {
        const when = group.joinPolicy === 'approval' ? ' once a moderator approves your request' : ' once you join'
        return mobileError(403, 'not_permitted', `${group.name} is a private group. Its members are visible to members${when}.`)
      }
      const search = (url.searchParams.get('q') ?? '').trim().slice(0, MEMBER_QUERY_MAX)
      const members = await deps.listCommunityMembers(group.id, { search })
      const withAvatars = await Promise.all(members.map(async (member): Promise<MobileCommunityMember> => ({
        profileId: member.profileId,
        slug: member.slug,
        fullName: member.fullName,
        headline: member.headline,
        avatarUrl: member.avatarPath ? await deps.avatarUrl(member.avatarPath).catch(() => null) : null,
        role: member.role,
        roleLabel: GROUP_ROLE_LABELS[member.role],
        isPlatformAdmin: member.isPlatformAdmin,
        joinedAt: member.joinedAt,
      })))
      return mobileJson({
        memberCount: group.memberCount,
        query: search || null,
        members: withAvatars,
        limited: members.length >= COMMUNITY_MEMBERS_LIMIT,
        emptyMessage: withAvatars.length ? null : search ? `No members match “${search}”.` : 'No members yet.',
      })
    },

    /** The X on a suggestion card: hidden for 180 days (the website's dismissal, kind 'person'). */
    async dismissSuggestion(user: AwsVerifiedUser, profileId: string) {
      if (!uuid.safeParse(profileId).success) return mobileError(400, 'invalid_request', 'Invalid suggestion.')
      try {
        await deps.dismissSuggestion(user.id, profileId)
      } catch {
        return mobileError(500, 'server_error', 'We could not hide this suggestion. Please try again.')
      }
      deps.countDismissal()
      return mobileJson({ profileId, dismissed: true })
    },

    async undoDismissSuggestion(user: AwsVerifiedUser, profileId: string) {
      if (!uuid.safeParse(profileId).success) return mobileError(400, 'invalid_request', 'Invalid suggestion.')
      try {
        await deps.undoDismissSuggestion(user.id, profileId)
      } catch {
        return mobileError(500, 'server_error', 'We could not undo that. Please try again.')
      }
      return mobileJson({ profileId, dismissed: false })
    },

    /** Another member's connections, followers or following, as /people/:slug/network shows them to this viewer. */
    async networkList(user: AwsVerifiedUser, slug: string, url: URL) {
      if (!slug || slug.length > 100) return mobileError(404, 'not_found', 'This profile isn’t available.')
      const rawList = url.searchParams.get('list') ?? 'connections'
      const parsedList = NETWORK_LIST.safeParse(rawList)
      if (!parsedList.success) return mobileError(400, 'invalid_request', 'Choose connections, followers or following.')
      const list = parsedList.data
      const profile = await deps.getProfileBySlug(user, slug)
      if (!profile) return mobileError(404, 'not_found', 'This profile isn’t available.')
      const [summary, ids] = await Promise.all([
        deps.getNetworkSummary(user.id, profile.id),
        deps.getNetworkListIds(user.id, profile.id, list),
      ])
      const firstName = firstNameOf(profile.fullName)
      if (ids === null) {
        return mobileJson({
          list,
          counts: summary?.counts ?? null,
          canViewLists: false,
          people: null,
          limited: false,
          // The member's "Who can see my connections" choice: only them, or (the default) their connections.
          message: summary?.visibility === 'only_me' ? `Only ${firstName} can see this list.` : `Only ${firstName}’s connections can see this list.`,
          /** The website's second line under it (profileNetworkLockedCopy). */
          detail: profileNetworkLockedCopy(summary?.visibility, profile.fullName).detail,
        })
      }
      const people = ids.length ? (await deps.getProfilesByIds(user, ids)).map(toListPerson) : []
      return mobileJson({
        list,
        counts: summary?.counts ?? null,
        canViewLists: true,
        people,
        limited: ids.length >= PROFILE_NETWORK_LIST_LIMIT,
        message: people.length ? null : emptyCopy(list, firstName),
      })
    },

    /** The composer's "#" suggestions: existing tags starting with the typed text, most used first (8 at most). */
    async hashtagSuggestions(_user: AwsVerifiedUser, url: URL) {
      const query = (url.searchParams.get('q') ?? '').trim().slice(0, HASHTAG_QUERY_MAX)
      // As the website's searchHashtags action: a failed lookup offers no suggestions rather than an error.
      const hashtags = await deps.searchHashtags(query).catch((): HashtagSuggestion[] => [])
      return mobileJson({ hashtags: hashtags.map((entry) => ({ tag: entry.tag, postCount: entry.postCount })) })
    },
  }
}
