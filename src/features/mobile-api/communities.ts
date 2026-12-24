import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { createCommunityCategoryRepository } from '@/features/community/category-repository'
import { pickCommunitySuggestions } from '@/features/community/discover-suggestions'
import type { CommunityRepository } from '@/features/community/repository'
import type { CommunityServiceErrorCode } from '@/features/community/service'
import {
  DIRECTORY_SORTS,
  viewerCanSeeGroupContent,
  type CommunityCategoryChip,
  type CommunityGroup,
  type DirectorySort,
  type GroupJoinPolicy,
  type GroupRole,
  type GroupVisibility,
  type MembershipStatus,
} from '@/features/community/types'
import type { createFeedQueries } from '@/features/feed/queries'
import { feedCursorSchema } from '@/features/feed/schemas'
import type { FeedCursor } from '@/features/feed/types'
import { toMobilePosts, type MobilePost, type MobileVideoUrls } from './feed'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1, batch 4): Communities, read with the website's own community code (features/community) for the
 * member behind the bearer token: the same directory, membership, private-group, removed-member and join-approval
 * rules as /community and /community/[slug]. Moderation (approvals, roles, settings, media) stays on the website.
 *
 * GET  /communities[?view=discover|all|mine][&q=][&category=<slug>][&join=open|approval][&sort=active|members|name|newest][&page=]
 *      view=discover (default, the Communities page): { view, mine (first 6), mineTotal, suggested (6), popular (5), categories }
 *      view=all (Browse all, or any search/filter): { view, communities, total, page, pageSize: 24, categories }
 *      view=mine (Your communities): { view, communities }
 * GET  /communities/:slug                → { community }  (about: description, rules, the member's own state)
 * GET  /communities/:slug/posts[?next=]  → { posts, next }  the group's posts, newest first, 12 a page
 * POST /communities/:slug/join           → { status: 'active' | 'pending' }  open groups join at once; others ask
 * POST /communities/:slug/leave          → { status: null }  leaves, or withdraws a pending request
 * Posting in a community: POST /posts { ..., groupId } (features/mobile-api/create-post.ts), the edge firewall's exact
 * text path.
 *
 * Errors: 404 not_found (no such community, or archived), 403 not_permitted (a private group's posts before joining;
 * a removed member asking to rejoin; the owner leaving), 400 invalid_request (a bad page link). Never 401 for these.
 *
 * Images: the website serves community banners and photos from a cookie-checked route; the app gets the same photo as
 * a signed link instead (null when there is none).
 */
export type MobileCommunity = {
  id: string
  slug: string
  name: string
  description: string
  /** Banner and photo as signed links, or null (the app shows its gradient and the `icon` or initials). */
  coverUrl: string | null
  iconUrl: string | null
  /** One of the website's icon names, or null. */
  icon: string | null
  visibility: GroupVisibility
  joinPolicy: GroupJoinPolicy
  memberCount: number
  /** Live posts in the last 7 days. */
  recentPostCount: number
  category: { slug: string; name: string } | null
  /** The organisation that owns the community: show its name. */
  ownerOrganization: { slug: string; name: string } | null
  /** The member's own state: 'removed' means a moderator removed them and they can't rejoin by themselves. */
  viewer: { status: MembershipStatus | null; role: GroupRole | null }
}
export type MobileCommunityDetail = MobileCommunity & {
  rules: string
  viewer: MobileCommunity['viewer'] & { canSeePosts: boolean; canPost: boolean }
}
export type MobileCommunityCategory = { slug: string; name: string; icon: string | null; count: number }

type Images = Map<string, { coverUrl: string | null; iconUrl: string | null }>

export type MobileCommunitiesDependencies = {
  repository: Pick<CommunityRepository, 'listViewerGroups' | 'browseDirectory' | 'getBySlug'>
  categories: Pick<ReturnType<typeof createCommunityCategoryRepository>, 'listDirectoryChips' | 'findBySlug'>
  /** The website's community service (features/community/service.ts), with the actor's id. */
  service: {
    joinGroup: (viewerId: string, groupId: string) => Promise<{ status: MembershipStatus }>
    leaveGroup: (viewerId: string, groupId: string) => Promise<void>
    suggestGroups: (viewerId: string) => Promise<CommunityGroup[]>
  }
  /** Personalised suggestions (features/ranking/suggestions.ts getSuggestedCommunitiesFor): null when switched off. */
  suggestedFor: (user: AwsVerifiedUser, limit: number) => Promise<Array<CommunityGroup & { reason: string | null }> | null>
  /** The community service's error class check: its code, or null for anything else. */
  serviceErrorCode: (error: unknown) => CommunityServiceErrorCode | null
  feedQueriesFor: (user: AwsVerifiedUser) => Pick<ReturnType<typeof createFeedQueries>, 'getFeedPage'>
  videos: MobileVideoUrls
  /** Signed links of the groups' banner and photo, by group id. */
  imageUrls: (groupIds: string[]) => Promise<Images>
}

/** The website's directory page size behind "Browse all", and the Communities page's list sizes. */
export const MOBILE_COMMUNITY_PAGE_SIZE = 24
const YOUR_COMMUNITIES_PREVIEW = 6
const SUGGESTED_COUNT = 6
const POPULAR_COUNT = 5

const NOT_FOUND = 'This community isn’t available.'
const PRIVATE_POSTS = 'Join this private community to see its posts.'

/** The website's words for the community service's errors (features/community/actions.ts). */
const ERROR_MESSAGES: Record<CommunityServiceErrorCode, string> = {
  group_not_found: 'This group could not be found.',
  group_archived: 'This group has been archived.',
  group_join_blocked: 'You were removed from this group. Ask a moderator if you would like to rejoin.',
  group_forbidden: 'Only the moderators of this group can do that.',
  group_owner_only: 'Only the owner of this group can transfer ownership.',
  group_owner_protected: 'The group owner cannot be removed or changed here.',
  group_self_action: 'You cannot do that to your own membership. Use Leave group instead.',
  group_member_not_found: 'That member or request is no longer in the group.',
  group_post_not_found: 'This post is not in a group you moderate.',
  group_owner_not_found: 'No active member matches that email or handle.',
  group_category_unavailable: 'That category is no longer offered. Choose another one from the list.',
}

const slugSchema = z.string().min(1).max(100).regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i)
const nextToken = z.object({ groupId: z.string().uuid(), cursor: feedCursorSchema }).strict()

export function encodeCommunityNext(groupId: string, cursor: FeedCursor) {
  return Buffer.from(JSON.stringify({ groupId, cursor })).toString('base64url')
}

export function decodeCommunityNext(value: string) {
  if (value.length > 400) return null
  try {
    const parsed = nextToken.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function single(params: URLSearchParams, name: string) {
  return params.get(name)?.trim() ?? ''
}

function readPage(value: string) {
  const page = Number.parseInt(value, 10)
  return Number.isFinite(page) && page > 1 ? Math.min(page, 1000) : 1
}

export function toMobileCommunity(group: CommunityGroup, images: Images): MobileCommunity {
  const image = images.get(group.id)
  return {
    id: group.id,
    slug: group.slug,
    name: group.name,
    description: group.description,
    coverUrl: group.coverUrl ? image?.coverUrl ?? null : null,
    iconUrl: group.iconUrl ? image?.iconUrl ?? null : null,
    icon: group.icon,
    visibility: group.visibility,
    joinPolicy: group.joinPolicy,
    memberCount: group.memberCount,
    recentPostCount: group.recentPostCount ?? 0,
    category: group.category ? { slug: group.category.slug, name: group.category.name } : null,
    ownerOrganization: group.ownerOrganization ? { slug: group.ownerOrganization.slug, name: group.ownerOrganization.name } : null,
    viewer: { status: group.viewerMembership?.status ?? null, role: group.viewerMembership?.role ?? null },
  }
}

function toMobileCategory(chip: CommunityCategoryChip): MobileCommunityCategory {
  return { slug: chip.slug, name: chip.name, icon: chip.icon, count: chip.count }
}

export function createMobileCommunities(deps: MobileCommunitiesDependencies) {
  async function shape(groups: CommunityGroup[]) {
    const ids = [...new Set(groups.filter((group) => group.coverUrl || group.iconUrl).map((group) => group.id))]
    const images: Images = ids.length ? await deps.imageUrls(ids).catch((): Images => new Map()) : new Map()
    return (group: CommunityGroup) => toMobileCommunity(group, images)
  }

  async function liveGroup(user: AwsVerifiedUser, slug: string) {
    if (!slugSchema.safeParse(slug).success) return null
    const group = await deps.repository.getBySlug(user.id, slug)
    return group && !group.archived ? group : null
  }

  function serviceFailure(error: unknown) {
    const code = deps.serviceErrorCode(error)
    if (!code) throw error
    if (code === 'group_not_found' || code === 'group_archived') return mobileError(404, 'not_found', NOT_FOUND)
    return mobileError(403, 'not_permitted', ERROR_MESSAGES[code])
  }

  return {
    /** GET /api/mobile/v1/communities */
    async list(user: AwsVerifiedUser, request: Request) {
      const params = new URL(request.url).searchParams
      const query = single(params, 'q').slice(0, 100)
      const view = single(params, 'view')
      // The website's rule: a category slug from the admin list; unknown ones are ignored.
      const rawCategory = single(params, 'category').slice(0, 60)
      const category = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(rawCategory)
        ? await deps.categories.findBySlug(rawCategory).catch(() => null)
        : null
      const rawJoin = single(params, 'join')
      const joinPolicy: GroupJoinPolicy | null = rawJoin === 'open' || rawJoin === 'approval' ? rawJoin : null
      const rawSort = single(params, 'sort')
      const sort: DirectorySort = (DIRECTORY_SORTS as readonly string[]).includes(rawSort) ? rawSort as DirectorySort : 'active'
      const page = readPage(single(params, 'page'))
      const mode = view === 'mine' ? 'mine' : query || view === 'all' || category || joinPolicy ? 'all' : 'discover'

      if (mode === 'mine') {
        const mine = await deps.repository.listViewerGroups(user.id)
        const toMobile = await shape(mine)
        return mobileJson({ view: 'mine', communities: mine.map(toMobile) })
      }

      if (mode === 'all') {
        const [directory, chips] = await Promise.all([
          deps.repository.browseDirectory(user.id, {
            search: query,
            category: category?.slug ?? null,
            joinPolicy,
            sort,
            limit: MOBILE_COMMUNITY_PAGE_SIZE,
            offset: (page - 1) * MOBILE_COMMUNITY_PAGE_SIZE,
          }),
          deps.categories.listDirectoryChips().catch((): CommunityCategoryChip[] => []),
        ])
        const toMobile = await shape(directory.groups)
        return mobileJson({
          view: 'all',
          communities: directory.groups.map(toMobile),
          total: directory.total,
          page,
          pageSize: MOBILE_COMMUNITY_PAGE_SIZE,
          categories: chips.map(toMobileCategory),
        })
      }

      // The Communities page (app/(app)/community/page.tsx loadDiscover and DiscoverView).
      const [personal, mine, suggestedBySignals, activePage, chips] = await Promise.all([
        deps.suggestedFor(user, SUGGESTED_COUNT).catch(() => null),
        deps.repository.listViewerGroups(user.id),
        deps.service.suggestGroups(user.id).catch((): CommunityGroup[] => []),
        deps.repository.browseDirectory(user.id, { notJoined: true, sort: 'active', limit: 12 }).catch(() => ({ groups: [] as CommunityGroup[], total: 0 })),
        deps.categories.listDirectoryChips().catch((): CommunityCategoryChip[] => []),
      ])
      const active = activePage.groups
      const popular = active.slice(0, POPULAR_COUNT)
      const suggested: Array<CommunityGroup & { reason?: string | null }> = personal ?? pickCommunitySuggestions(suggestedBySignals, active, popular, SUGGESTED_COUNT)
      const preview = mine.slice(0, YOUR_COMMUNITIES_PREVIEW)
      const toMobile = await shape([...preview, ...suggested, ...popular])
      return mobileJson({
        view: 'discover',
        mine: preview.map(toMobile),
        mineTotal: mine.length,
        suggested: suggested.map((group) => ({ ...toMobile(group), reason: group.reason ?? null })),
        popular: popular.map(toMobile),
        categories: chips.map(toMobileCategory),
      })
    },

    /** GET /api/mobile/v1/communities/:slug */
    async detail(user: AwsVerifiedUser, slug: string) {
      const group = await liveGroup(user, slug)
      if (!group) return mobileError(404, 'not_found', NOT_FOUND)
      const toMobile = await shape([group])
      const base = toMobile(group)
      const active = group.viewerMembership?.status === 'active'
      const community: MobileCommunityDetail = {
        ...base,
        rules: group.rules,
        viewer: { ...base.viewer, canSeePosts: viewerCanSeeGroupContent(group), canPost: active },
      }
      return mobileJson({ community })
    },

    /** GET /api/mobile/v1/communities/:slug/posts[?next=<token>] */
    async posts(user: AwsVerifiedUser, slug: string, request: Request) {
      const group = await liveGroup(user, slug)
      if (!group) return mobileError(404, 'not_found', NOT_FOUND)
      if (!viewerCanSeeGroupContent(group)) return mobileError(403, 'not_permitted', PRIVATE_POSTS)
      const nextParam = new URL(request.url).searchParams.get('next')
      let cursor: FeedCursor | undefined
      if (nextParam !== null) {
        const token = decodeCommunityNext(nextParam)
        if (!token || token.groupId !== group.id) return mobileError(400, 'invalid_request', 'This page of posts has expired. Pull to refresh.')
        cursor = token.cursor
      }
      const page = await deps.feedQueriesFor(user).getFeedPage({ groupId: group.id, ...(cursor ? { cursor } : {}) })
      const posts: MobilePost[] = await toMobilePosts(page.posts, deps.videos)
      return mobileJson({ posts, next: page.nextCursor ? encodeCommunityNext(group.id, page.nextCursor) : null })
    },

    /** POST /api/mobile/v1/communities/:slug/join */
    async join(user: AwsVerifiedUser, slug: string) {
      const group = await liveGroup(user, slug)
      if (!group) return mobileError(404, 'not_found', NOT_FOUND)
      try {
        const result = await deps.service.joinGroup(user.id, group.id)
        return mobileJson({ status: result.status })
      } catch (error) {
        return serviceFailure(error)
      }
    },

    /** POST /api/mobile/v1/communities/:slug/leave */
    async leave(user: AwsVerifiedUser, slug: string) {
      const group = await liveGroup(user, slug)
      if (!group) return mobileError(404, 'not_found', NOT_FOUND)
      try {
        await deps.service.leaveGroup(user.id, group.id)
        return mobileJson({ status: null })
      } catch (error) {
        return serviceFailure(error)
      }
    },
  }
}
