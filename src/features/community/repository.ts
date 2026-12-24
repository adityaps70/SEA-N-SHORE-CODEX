import { loadTestGroupVisibleSql } from '@/features/load-test/load-test-sql'
import { groupCountrySql } from '@/features/country-admins/item-country-sql'
import type { QueryResultRow } from 'pg'
import { query as databaseQuery, type DatabaseQueryClient } from '@/lib/db/client'
import { discoverableProfileSql, testAccountFlagReady } from '@/features/profiles/test-account-flag'
import {
  type AdminCommunityGroup,
  type CommunityCategoryChip,
  type CommunityCategoryRef,
  type CommunityGroup,
  type DirectorySort,
  type GroupJoinPolicy,
  type GroupMember,
  type GroupRole,
  type GroupSuggestionSignals,
  type GroupVisibility,
  type MembershipStatus,
  type PublicCommunityGroup,
  type ViewerMembership,
} from './types'

type CommunityQuery = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

type GroupRow = QueryResultRow & {
  id: string
  slug: string
  name: string
  description: string
  rules: string
  cover_path: string | null
  icon_path?: string | null
  icon: string | null
  visibility: GroupVisibility
  join_policy?: GroupJoinPolicy | null
  created_by: string | null
  owner_company_id?: string | null
  owner_company_slug?: string | null
  owner_company_name?: string | null
  archived_at: string | null
  member_count: number | string
  viewer_role: GroupRole | null
  viewer_status: MembershipStatus | null
  recent_post_count?: number | string | null
} & CategoryColumns

/** Round I (I2): the community's category, joined from public.community_categories (see CATEGORY_SELECT). */
type CategoryColumns = {
  category_id?: string | null
  category_slug?: string | null
  category_name?: string | null
  category_icon?: string | null
  category_hidden_at?: string | Date | null
}

const CATEGORY_SELECT = `cc.id as category_id, cc.slug as category_slug, cc.name as category_name, cc.icon as category_icon, cc.hidden_at as category_hidden_at`
const CATEGORY_JOIN = `left join public.community_categories cc on cc.id = g.category_id`

function mapCategory(row: CategoryColumns): CommunityCategoryRef | null {
  if (!row.category_id || !row.category_slug || !row.category_name) return null
  return {
    id: row.category_id,
    slug: row.category_slug,
    name: row.category_name,
    icon: row.category_icon ?? null,
    hidden: row.category_hidden_at !== null && row.category_hidden_at !== undefined,
  }
}

/** The old fixed value written beside category_id (migration 0061's column and its search text), else null. */
const LEGACY_CATEGORY_SQL = (param: string) =>
  `(select c.legacy_key from public.community_categories c where c.id = ${param}::uuid and c.legacy_key <> 'other')`

type MemberRow = QueryResultRow & {
  profile_id: string
  slug: string | null
  full_name: string
  headline: string | null
  avatar_path: string | null
  role: GroupRole
  status: MembershipStatus
  requested_at: string
  joined_at: string | null
  is_platform_admin?: boolean | null
}

type MembershipRow = QueryResultRow & { role: GroupRole; status: MembershipStatus }
type IdRow = QueryResultRow & { id: string }
type SlugRow = QueryResultRow & { slug: string }
type PostGroupRow = QueryResultRow & { post_id: string; group_id: string | null; author_id: string }

type AdminGroupRow = QueryResultRow & {
  id: string
  slug: string
  name: string
  description: string
  rules: string
  icon: string | null
  icon_path?: string | null
  visibility: GroupVisibility
  join_policy?: GroupJoinPolicy | null
  member_count: number | string
  pending_count: number | string
  owner_id: string | null
  owner_name: string | null
  owner_slug: string | null
  owner_company_id?: string | null
  owner_company_slug?: string | null
  owner_company_name?: string | null
  archived_at: string | null
  created_at: string
} & CategoryColumns

type SignalRow = QueryResultRow & { rank: string | null; vessel_types: string[] | null; persona: string | null }
type ProfileLookupRow = QueryResultRow & { id: string; full_name: string; slug: string | null }

/**
 * Community images are served by the first-party, signed-in-only route
 * `/api/community-media/<groupId>/<cover|icon>`; the version query busts caches when the path changes.
 */
export function communityImageUrl(groupId: string, kind: 'cover' | 'icon', path: string | null | undefined) {
  if (!path?.trim()) return null
  return `/api/community-media/${groupId}/${kind}?v=${encodeURIComponent(path.split('/').at(-1) ?? path)}`
}

function mapJoinPolicy(value: string | null | undefined, visibility: GroupVisibility): GroupJoinPolicy {
  if (value === 'open' || value === 'approval') return value
  // Rows read before migration 0057 keep the round 9B behaviour: private groups need approval.
  return visibility === 'private' ? 'approval' : 'open'
}

function mapOwnerOrganization(row: { owner_company_id?: string | null; owner_company_slug?: string | null; owner_company_name?: string | null }) {
  return row.owner_company_id && row.owner_company_slug && row.owner_company_name
    ? { id: row.owner_company_id, slug: row.owner_company_slug, name: row.owner_company_name }
    : null
}

/** One plain reason for a suggested community (the strongest source). */
function communityReason(row: Record<string, unknown>): string | null {
  if (row.profile_match === true) return 'For people in your role'
  const connections = Number(row.connections_in)
  if (connections > 0) return `${connections} connection${connections === 1 ? ' is a member' : 's are members'}`
  if (row.followed_org === true) return 'Run by an organization you follow'
  return null
}

function mapGroup(row: GroupRow): CommunityGroup {
  const visibility: GroupVisibility = row.visibility === 'private' ? 'private' : 'public'
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description ?? '',
    rules: row.rules ?? '',
    coverUrl: communityImageUrl(row.id, 'cover', row.cover_path),
    iconUrl: communityImageUrl(row.id, 'icon', row.icon_path),
    icon: row.icon,
    visibility,
    joinPolicy: mapJoinPolicy(row.join_policy, visibility),
    memberCount: Number(row.member_count ?? 0),
    archived: Boolean(row.archived_at),
    createdBy: row.created_by,
    ownerOrganization: mapOwnerOrganization(row),
    viewerMembership: row.viewer_role && row.viewer_status ? { role: row.viewer_role, status: row.viewer_status } : null,
    category: mapCategory(row),
    recentPostCount: Number(row.recent_post_count ?? 0),
  }
}

function mapMember(row: MemberRow): GroupMember {
  return {
    profileId: row.profile_id,
    slug: row.slug,
    fullName: row.full_name,
    headline: row.headline,
    avatarPath: row.avatar_path,
    role: row.role,
    status: row.status,
    requestedAt: row.requested_at,
    joinedAt: row.joined_at,
    isPlatformAdmin: Boolean(row.is_platform_admin),
  }
}

function mapAdminGroup(row: AdminGroupRow): AdminCommunityGroup {
  const visibility: GroupVisibility = row.visibility === 'private' ? 'private' : 'public'
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description ?? '',
    rules: row.rules ?? '',
    icon: row.icon,
    iconUrl: communityImageUrl(row.id, 'icon', row.icon_path),
    visibility,
    joinPolicy: mapJoinPolicy(row.join_policy, visibility),
    memberCount: Number(row.member_count ?? 0),
    pendingCount: Number(row.pending_count ?? 0),
    owner: row.owner_id && row.owner_name ? { id: row.owner_id, fullName: row.owner_name, slug: row.owner_slug } : null,
    ownerOrganization: mapOwnerOrganization(row),
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    category: mapCategory(row),
  }
}

/** Escapes `%`, `_` and `\` so a member's search text is matched literally by `ilike`. */
function likePattern(search: string) {
  return `%${search.replace(/[\\%_]/g, (character) => `\\${character}`)}%`
}

/**
 * Test / tutorial accounts (migration 0125, once applied: `testAccountFlag`) are left out of member lists and member
 * counts (active and, by owner decision Dec 2026, pending), unless they run the community (owner or admin). The
 * pending requests list itself is never filtered: the community's admins still see and answer every request.
 */
function listedMemberSql(membershipAlias: string, profileAlias: string, testAccountFlag: boolean) {
  return testAccountFlag ? `(${membershipAlias}.role in ('owner', 'admin') or ${discoverableProfileSql(profileAlias, true)}) and ` : ''
}

/**
 * Round H (H7): one rule for every member count. A member counts when their membership is active and their
 * account is active, the same rule as the members list (`listMembers`), so "42 members" matches the list.
 */
function memberCountSql(groupColumn: string, status: 'active' | 'pending' = 'active', testAccountFlag = false) {
  return `(select count(*) from public.community_group_memberships c
           join public.profiles counted_profile on counted_profile.id = c.profile_id
           where c.group_id = ${groupColumn} and ${listedMemberSql('c', 'counted_profile', testAccountFlag)}c.status = '${status}' and counted_profile.account_status = 'active')`
}

/** `$1` must be the viewer's profile id. */
const groupSelectSql = (testAccountFlag: boolean) => `
  select g.id, g.slug, g.name, g.description, g.rules, g.cover_path, g.icon_path, g.icon, g.visibility, g.join_policy, g.created_by, g.archived_at,
         ${CATEGORY_SELECT},
         g.owner_company_id, owner_company.slug as owner_company_slug, owner_company.name as owner_company_name,
         ${memberCountSql('g.id', 'active', testAccountFlag)} as member_count,
         (select count(*) from public.posts recent
           join public.profiles recent_author on recent_author.id = recent.author_id
           where recent.group_id = g.id and recent.deleted_at is null and recent.created_at > now() - interval '7 days'
             and (recent.author_id = $1 or ${discoverableProfileSql('recent_author', testAccountFlag)})) as recent_post_count,
         vm.role as viewer_role,
         vm.status as viewer_status
  from public.community_groups g
  left join public.companies owner_company on owner_company.id = g.owner_company_id and owner_company.closed_at is null
  ${CATEGORY_JOIN}
  left join public.community_group_memberships vm on vm.group_id = g.id and vm.profile_id = $1
`

/** Public groups first, then private ones; each block alphabetical. */
const DIRECTORY_ORDER = `order by case when g.visibility = 'public' then 0 else 1 end, lower(g.name), g.id`

/** Owner, then admins, then members; alphabetical within a role. */
const MEMBER_ORDER = `order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end, lower(p.full_name), p.id`

const MEMBER_SELECT = `
  select m.profile_id, p.slug, p.full_name, p.headline, p.avatar_path, m.role, m.status, m.requested_at, m.joined_at,
         exists (select 1 from public.user_roles ur where ur.user_id = m.profile_id and ur.role::text = 'administrator') as is_platform_admin
  from public.community_group_memberships m
  join public.profiles p on p.id = m.profile_id
`

export function createCommunityRepository(input: { query?: CommunityQuery; testAccountFlagReady?: () => Promise<boolean> } = {}) {
  const queryRows: CommunityQuery = input.query ?? ((text, values) => databaseQuery(text, values))
  const flagReady = input.testAccountFlagReady ?? testAccountFlagReady
  /** The group select, with member counts that leave out test / tutorial accounts once 0125 is applied. */
  const groupSelect = async () => groupSelectSql(await flagReady())

  /** Live groups for the directory; `search` matches the name or description. */
  async function listDirectory(viewerId: string, options: { search?: string; limit?: number } = {}) {
    const search = options.search?.trim() ?? ''
    const limit = options.limit ?? 100
    const rows = await queryRows(
      `${await groupSelect()}
       where g.archived_at is null
         and ${loadTestGroupVisibleSql('g', '$1')}
         ${search ? `and (g.name ilike $3 escape '\\' or g.description ilike $3 escape '\\')` : ''}
       ${DIRECTORY_ORDER}
       limit $2`,
      search ? [viewerId, limit, likePattern(search)] : [viewerId, limit],
    ) as GroupRow[]
    return rows.map(mapGroup)
  }

  /**
   * Round 10: the full directory behind "Browse all" / search, one page at a time, with the
   * category, join-setting and sort filters. `total` counts every match for "Page X of Y".
   */
  async function browseDirectory(viewerId: string, options: {
    search?: string
    /** Round I (I2): a category slug, or an old fixed value (maritime_news, ..., other) from an older link. */
    category?: string | null
    joinPolicy?: GroupJoinPolicy | null
    sort?: DirectorySort
    /** Leave out groups the viewer belongs to or asked to join ("Popular this week"). */
    notJoined?: boolean
    limit?: number
    offset?: number
  } = {}) {
    const search = options.search?.trim() ?? ''
    const values: unknown[] = [viewerId]
    const where = ['g.archived_at is null', loadTestGroupVisibleSql('g', '$1')]
    if (search) {
      values.push(likePattern(search))
      where.push(`(g.name ilike $${values.length} escape '\\' or g.description ilike $${values.length} escape '\\')`)
    }
    if (options.category) {
      values.push(options.category)
      where.push(`(cc.slug = $${values.length} or cc.legacy_key = $${values.length})`)
    }
    if (options.joinPolicy) {
      values.push(options.joinPolicy)
      where.push(`g.join_policy = $${values.length}`)
    }
    if (options.notJoined) where.push(`(vm.status is null or vm.status not in ('active', 'pending'))`)
    const whereSql = where.join(' and ')
    const order = {
      active: 'order by recent_post_count desc, member_count desc, lower(g.name), g.id',
      members: 'order by member_count desc, lower(g.name), g.id',
      name: 'order by lower(g.name), g.id',
      newest: 'order by g.created_at desc, g.id',
    }[options.sort ?? 'active']
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 24), 1), 100)
    const offset = Math.max(Math.trunc(options.offset ?? 0), 0)
    const [rows, totals] = await Promise.all([
      queryRows(
        `${await groupSelect()}
         where ${whereSql}
         ${order}
         limit $${values.length + 1} offset $${values.length + 2}`,
        [...values, limit, offset],
      ) as Promise<GroupRow[]>,
      queryRows(
        `select count(*)::int as total
         from public.community_groups g
         ${CATEGORY_JOIN}
         left join public.community_group_memberships vm on vm.group_id = g.id and vm.profile_id = $1
         where ${whereSql}`,
        values,
      ) as Promise<Array<QueryResultRow & { total: number | string }>>,
    ])
    return { groups: rows.map(mapGroup), total: Number(totals[0]?.total ?? 0) }
  }

  /** Groups the viewer belongs to or has asked to join (live groups only). */
  async function listViewerGroups(viewerId: string) {
    const rows = await queryRows(
      `${await groupSelect()}
       where g.archived_at is null
         and vm.status in ('active', 'pending')
       order by case when vm.status = 'active' then 0 else 1 end, lower(g.name), g.id`,
      [viewerId],
    ) as GroupRow[]
    return rows.map(mapGroup)
  }

  /** Live groups by slug, in the order requested (directory suggestions). */
  async function listBySlugs(viewerId: string, slugs: string[]) {
    if (!slugs.length) return []
    const rows = await queryRows(
      `${await groupSelect()}
       where g.archived_at is null and g.slug = any($2::text[])`,
      [viewerId, slugs],
    ) as GroupRow[]
    const bySlug = new Map(rows.map((row) => [row.slug, mapGroup(row)] as const))
    return slugs.flatMap((slug) => {
      const group = bySlug.get(slug)
      return group ? [group] : []
    })
  }

  /**
   * Round G (G5): communities for this member. Persona, department or rank matches, communities
   * their connections are in, and communities owned by organizations they follow, then size.
   * Never a joined, requested (pending) or dismissed community. A private community is suggested
   * by name, description and member count only (the card never shows its posts).
   */
  async function listSuggestedGroups(viewerId: string, input: {
    profileSlugs: readonly string[]
    limit: number
    weights: { personaOrRank: number; connectionMember: number; connectionMemberCap: number; linkedToFollowedOrg: number; popularity: number }
  }): Promise<Array<CommunityGroup & { reason: string | null }>> {
    const W = input.weights
    const rows = await queryRows(
      `with viewer_connections as (
         select case when c.user_low_id = $1 then c.user_high_id else c.user_low_id end as id
         from public.connections c
         where c.status = 'accepted' and (c.user_low_id = $1 or c.user_high_id = $1)
       ),
       candidates as (
         select g.id,
           g.slug = any($2::text[]) as profile_match,
           (select count(*) from public.community_group_memberships cm
            where cm.group_id = g.id and cm.status = 'active' and cm.profile_id in (select id from viewer_connections))::int as connections_in,
           g.owner_company_id is not null and exists (
             select 1 from public.organization_follows f where f.company_id = g.owner_company_id and f.follower_id = $1
           ) as followed_org,
           ${memberCountSql('g.id', 'active', await flagReady())}::int as members
         from public.community_groups g
         where g.archived_at is null
           and not g.is_load_test
           and not exists (
             select 1 from public.community_group_memberships own
             where own.group_id = g.id and own.profile_id = $1 and own.status in ('active', 'pending')
           )
           and not exists (
             select 1 from public.suggestion_dismissals d
             where d.viewer_id = $1 and d.kind = 'community' and d.target_id = g.id and d.created_at > now() - interval '180 days'
           )
       ),
       ranked as (
         select c.*,
           case when c.profile_match then $3::real else 0 end
             + least(c.connections_in * $4::real, $5::real)
             + case when c.followed_org then $6::real else 0 end
             + ln(1 + c.members) * $7::real as score
         from candidates c
       )
       ${(await groupSelect())
         .replace('select g.id,', 'select ranked.profile_match, ranked.connections_in, ranked.followed_org, g.id,')
         .replace('from public.community_groups g', 'from ranked join public.community_groups g on g.id = ranked.id')}
       order by ranked.score desc, lower(g.name), g.id
       limit $8`,
      [viewerId, [...input.profileSlugs], W.personaOrRank, W.connectionMember, W.connectionMemberCap, W.linkedToFollowedOrg, W.popularity, Math.min(Math.max(Math.trunc(input.limit), 1), 24)],
    ) as Array<GroupRow & Record<string, unknown>>
    return rows.map((row) => ({ ...mapGroup(row), reason: communityReason(row) }))
  }

  /**
   * Global search: live groups whose name or description matches. Round I (I2): `category` (a category slug)
   * narrows the results to one category, the search page's category facet.
   */
  async function searchGroups(viewerId: string, search: string, limit = 20, category: string | null = null) {
    const trimmed = search.trim()
    if (!trimmed) return []
    const rows = await queryRows(
      `${await groupSelect()}
       where g.archived_at is null
         and (g.name ilike $3 escape '\\' or g.description ilike $3 escape '\\')
         ${category ? 'and cc.slug = $4 and cc.hidden_at is null' : ''}
       order by case when g.name ilike $3 escape '\\' then 0 else 1 end, ${DIRECTORY_ORDER.replace('order by ', '')}
       limit $2`,
      category ? [viewerId, limit, likePattern(trimmed), category] : [viewerId, limit, likePattern(trimmed)],
    ) as GroupRow[]
    return rows.map(mapGroup)
  }

  /**
   * Round I (I2): the search page's category facet: shown categories among the live groups matching the search,
   * with how many match, in admin order.
   */
  async function countSearchGroupsByCategory(search: string): Promise<CommunityCategoryChip[]> {
    const trimmed = search.trim()
    if (!trimmed) return []
    const rows = await queryRows(
      `select cc.id, cc.slug, cc.name, cc.icon, cc.hidden_at, count(*)::int as total
       from public.community_groups g
       join public.community_categories cc on cc.id = g.category_id and cc.hidden_at is null
       where g.archived_at is null
         and not g.is_load_test
         and (g.name ilike $1 escape '\\' or g.description ilike $1 escape '\\')
       group by cc.id
       order by cc.position, lower(cc.name), cc.id`,
      [likePattern(trimmed)],
    ) as Array<QueryResultRow & { id: string; slug: string; name: string; icon: string | null; total: number | string }>
    return rows.map((row) => ({ id: row.id, slug: row.slug, name: row.name, icon: row.icon, hidden: false, count: Number(row.total) }))
  }

  /** A group by slug with the viewer's membership; archived groups are returned with `archived: true`. */
  async function getBySlug(viewerId: string, slug: string) {
    const rows = await queryRows(`${await groupSelect()} where g.slug = $2 limit 1`, [viewerId, slug]) as GroupRow[]
    return rows[0] ? mapGroup(rows[0]) : null
  }

  /**
   * SEO round 1 (6b): a community's about page for signed-out visitors and search engines. Public, live
   * communities only (private, archived and load-test ones are not found). Nothing about a viewer, and no
   * people: members, moderators and posts are never read here.
   */
  async function getPublicBySlug(slug: string): Promise<PublicCommunityGroup | null> {
    const rows = await queryRows(
      `${await groupSelect()}
       where g.slug = $2
         and g.visibility = 'public'
         and g.archived_at is null
         and not g.is_load_test
       limit 1`,
      [null, slug],
    ) as GroupRow[]
    const row = rows[0]
    if (!row) return null
    // An allowlist: nothing about the viewer, the creator or recent activity.
    const group = mapGroup(row)
    return {
      id: group.id,
      slug: group.slug,
      name: group.name,
      description: group.description,
      rules: group.rules,
      coverUrl: group.coverUrl,
      iconUrl: group.iconUrl,
      icon: group.icon,
      visibility: group.visibility,
      joinPolicy: group.joinPolicy,
      memberCount: group.memberCount,
      ownerOrganization: group.ownerOrganization,
      category: group.category ?? null,
    }
  }

  /** SEO round 1 (6b): the communities getPublicBySlug opens, for the sitemap. */
  async function listPublicSitemapGroups(limit = 50_000): Promise<Array<{ slug: string; updatedAt: string | null }>> {
    const rows = await queryRows(
      `select g.slug, g.updated_at
       from public.community_groups g
       where g.visibility = 'public'
         and g.archived_at is null
         and not g.is_load_test
       order by g.created_at asc, g.id asc
       limit $1`,
      [Math.min(Math.max(Math.trunc(limit), 1), 50_000)],
    ) as Array<QueryResultRow & { slug: string; updated_at: string | Date | null }>
    return rows.map((row) => ({
      slug: row.slug,
      updatedAt: row.updated_at ? (row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at)) : null,
    }))
  }

  async function getById(viewerId: string, groupId: string) {
    const rows = await queryRows(`${await groupSelect()} where g.id = $2 limit 1`, [viewerId, groupId]) as GroupRow[]
    return rows[0] ? mapGroup(rows[0]) : null
  }

  async function getMembership(groupId: string, profileId: string): Promise<ViewerMembership | null> {
    const rows = await queryRows(
      `select role, status from public.community_group_memberships where group_id = $1 and profile_id = $2 limit 1`,
      [groupId, profileId],
    ) as MembershipRow[]
    return rows[0] ? { role: rows[0].role, status: rows[0].status } : null
  }

  /**
   * Active members: owner, admins, then members; `search` matches name or headline. Test / tutorial accounts (0125)
   * are only listed when they run the community, the same rule as the member count.
   */
  async function listMembers(groupId: string, options: { search?: string; limit?: number; adminsOnly?: boolean } = {}) {
    const search = options.search?.trim() ?? ''
    const limit = options.limit ?? 200
    const values: unknown[] = [groupId, limit]
    if (search) values.push(likePattern(search))
    const listed = listedMemberSql('m', 'p', await flagReady())
    const rows = await queryRows(
      `${MEMBER_SELECT}
       where ${listed}m.group_id = $1
         and m.status = 'active'
         and p.account_status = 'active'
         ${options.adminsOnly ? `and m.role in ('admin', 'owner')` : ''}
         ${search ? `and (p.full_name ilike $3 escape '\\' or p.headline ilike $3 escape '\\')` : ''}
       ${MEMBER_ORDER}
       limit $2`,
      values,
    ) as MemberRow[]
    return rows.map(mapMember)
  }

  /** Members waiting for approval (private groups), oldest request first. */
  async function listPendingRequests(groupId: string) {
    const rows = await queryRows(
      `${MEMBER_SELECT}
       where m.group_id = $1 and m.status = 'pending' and p.account_status = 'active'
       order by m.requested_at asc, p.id`,
      [groupId],
    ) as MemberRow[]
    return rows.map(mapMember)
  }

  async function countPendingRequests(groupId: string) {
    const rows = await queryRows(
      `select ${memberCountSql('$1::uuid', 'pending', await flagReady())}::int as count`,
      [groupId],
    ) as Array<QueryResultRow & { count: number | string }>
    return Number(rows[0]?.count ?? 0)
  }

  /**
   * Joins (public) or asks to join (private): inserts the membership, or revives a row the
   * member left or that was declined. Existing active/pending/removed rows are left as they are.
   */
  async function upsertJoin(groupId: string, profileId: string, status: 'active' | 'pending') {
    const rows = await queryRows(
      `insert into public.community_group_memberships (group_id, profile_id, role, status, requested_at, joined_at)
       values ($1, $2, 'member', $3, now(), case when $3 = 'active' then now() else null end)
       on conflict (group_id, profile_id) do nothing
       returning status`,
      [groupId, profileId, status],
    ) as Array<QueryResultRow & { status: MembershipStatus }>
    return rows.length === 1
  }

  /** Leaving (or withdrawing a request) deletes the row so the member can join again later. */
  async function deleteMembership(groupId: string, profileId: string) {
    const rows = await queryRows(
      `delete from public.community_group_memberships
       where group_id = $1 and profile_id = $2 and role <> 'owner'
       returning profile_id`,
      [groupId, profileId],
    )
    return rows.length === 1
  }

  async function approveRequest(groupId: string, profileId: string) {
    const rows = await queryRows(
      `update public.community_group_memberships
       set status = 'active', joined_at = now(), updated_at = now()
       where group_id = $1 and profile_id = $2 and status = 'pending'
       returning profile_id`,
      [groupId, profileId],
    )
    return rows.length === 1
  }

  /** Approves every pending request of a group; returns the approved profile ids (for notifications). */
  async function approveAllRequests(groupId: string) {
    const rows = await queryRows(
      `update public.community_group_memberships
       set status = 'active', joined_at = now(), updated_at = now()
       where group_id = $1 and status = 'pending'
       returning profile_id as id`,
      [groupId],
    ) as IdRow[]
    return rows.map((row) => row.id)
  }

  /**
   * Sea N Shore administrators join at once whatever the join setting: inserts an active
   * membership, or revives a left/declined/removed row, keeping an existing owner/moderator role.
   */
  async function activateMembership(groupId: string, profileId: string) {
    await queryRows(
      `insert into public.community_group_memberships (group_id, profile_id, role, status, requested_at, joined_at)
       values ($1, $2, 'member', 'active', now(), now())
       on conflict (group_id, profile_id) do update
         set status = 'active', joined_at = coalesce(public.community_group_memberships.joined_at, now()), updated_at = now()`,
      [groupId, profileId],
    )
  }

  async function declineRequest(groupId: string, profileId: string) {
    const rows = await queryRows(
      `delete from public.community_group_memberships
       where group_id = $1 and profile_id = $2 and status = 'pending'
       returning profile_id`,
      [groupId, profileId],
    )
    return rows.length === 1
  }

  /** Removed members keep a row with status 'removed' so they cannot simply rejoin. */
  async function removeMember(groupId: string, profileId: string) {
    const rows = await queryRows(
      `update public.community_group_memberships
       set status = 'removed', role = 'member', updated_at = now()
       where group_id = $1 and profile_id = $2 and status = 'active' and role <> 'owner'
       returning profile_id`,
      [groupId, profileId],
    )
    return rows.length === 1
  }

  async function setMemberRole(groupId: string, profileId: string, role: 'member' | 'admin') {
    const rows = await queryRows(
      `update public.community_group_memberships
       set role = $3, updated_at = now()
       where group_id = $1 and profile_id = $2 and status = 'active' and role <> 'owner'
       returning profile_id`,
      [groupId, profileId, role],
    )
    return rows.length === 1
  }

  /** Platform admin: the current owner becomes an admin and the chosen member the (active) owner. */
  async function setOwner(groupId: string, profileId: string) {
    await queryRows(
      `update public.community_group_memberships
       set role = 'admin', updated_at = now()
       where group_id = $1 and role = 'owner' and profile_id <> $2`,
      [groupId, profileId],
    )
    await queryRows(
      `insert into public.community_group_memberships (group_id, profile_id, role, status, requested_at, joined_at)
       values ($1, $2, 'owner', 'active', now(), now())
       on conflict (group_id, profile_id) do update
         set role = 'owner', status = 'active', joined_at = coalesce(public.community_group_memberships.joined_at, now()), updated_at = now()`,
      [groupId, profileId],
    )
  }

  /** Slugs already used that start with `base` (for `uniqueGroupSlug`). */
  async function listSlugsLike(base: string) {
    const rows = await queryRows(
      `select slug from public.community_groups where slug = $1 or slug like $2 escape '\\'`,
      [base, `${base.replace(/[\\%_]/g, (character) => `\\${character}`)}-%`],
    ) as SlugRow[]
    return rows.map((row) => row.slug)
  }

  async function createGroup(input: {
    name: string
    slug: string
    description: string
    rules: string
    visibility: GroupVisibility
    icon: string | null
    joinPolicy?: GroupJoinPolicy
    createdBy: string
    ownerId: string
    /** Organization Pro: the organization that owns the community. */
    ownerCompanyId?: string | null
    /** Round I (I2): an admin-managed category id. */
    categoryId?: string | null
  }) {
    const rows = await queryRows(
      `insert into public.community_groups (name, slug, description, rules, icon, visibility, join_policy, created_by, owner_company_id, category_id, category)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::uuid, ${LEGACY_CATEGORY_SQL('$10')})
       returning id`,
      [input.name, input.slug, input.description, input.rules, input.icon, input.visibility, input.joinPolicy ?? (input.visibility === 'private' ? 'approval' : 'open'), input.createdBy, input.ownerCompanyId ?? null, input.categoryId ?? null],
    ) as IdRow[]
    const groupId = rows[0]?.id
    if (!groupId) throw new Error('community_group_create_failed')
    await queryRows(
      `insert into public.community_group_memberships (group_id, profile_id, role, status, requested_at, joined_at)
       values ($1, $2, 'owner', 'active', now(), now())
       on conflict (group_id, profile_id) do update set role = 'owner', status = 'active', joined_at = coalesce(public.community_group_memberships.joined_at, now()), updated_at = now()`,
      [groupId, input.ownerId],
    )
    return groupId
  }

  async function updateGroup(groupId: string, input: {
    name: string
    description: string
    rules: string
    visibility: GroupVisibility
    icon: string | null
    joinPolicy?: GroupJoinPolicy
    /** Round I (I2): undefined keeps the stored category; null clears it. */
    categoryId?: string | null
  }) {
    const rows = await queryRows(
      `update public.community_groups
       set name = $2, description = $3, rules = $4, visibility = $5, icon = $6, join_policy = coalesce($7, join_policy),
           category_id = case when $8::boolean then $9::uuid else category_id end,
           category = case when $8::boolean then ${LEGACY_CATEGORY_SQL('$9')} else category end,
           updated_at = now()
       where id = $1
       returning id`,
      [groupId, input.name, input.description, input.rules, input.visibility, input.icon, input.joinPolicy ?? null, input.categoryId !== undefined, input.categoryId ?? null],
    ) as IdRow[]
    return rows.length === 1
  }

  /** Live communities a member owns personally (organization-owned ones count for the organization). */
  async function countLiveGroupsOwnedByMember(profileId: string) {
    const rows = await queryRows(
      `select count(*)::int as count
       from public.community_groups g
       where g.archived_at is null and g.owner_company_id is null
         and exists (select 1 from public.community_group_memberships m where m.group_id = g.id and m.profile_id = $1 and m.role = 'owner' and m.status = 'active')`,
      [profileId],
    ) as Array<QueryResultRow & { count: number | string }>
    return Number(rows[0]?.count ?? 0)
  }

  async function countLiveGroupsOwnedByOrganization(companyId: string) {
    const rows = await queryRows(
      `select count(*)::int as count from public.community_groups g where g.archived_at is null and g.owner_company_id = $1`,
      [companyId],
    ) as Array<QueryResultRow & { count: number | string }>
    return Number(rows[0]?.count ?? 0)
  }

  async function setArchived(groupId: string, archived: boolean) {
    const rows = await queryRows(
      archived
        ? `update public.community_groups set archived_at = coalesce(archived_at, now()), updated_at = now() where id = $1 returning id`
        : `update public.community_groups set archived_at = null, updated_at = now() where id = $1 returning id`,
      [groupId],
    ) as IdRow[]
    return rows.length === 1
  }

  /** Site admin: every group, live ones first, newest first within each block. */
  async function listAdminGroups(options: { search?: string; archived?: 'all' | 'live' | 'archived'; countries?: readonly string[] | null } = {}) {
    const search = options.search?.trim() ?? ''
    const archived = options.archived ?? 'all'
    const values: unknown[] = []
    if (search) values.push(likePattern(search))
    // Round GP Part E: a country admin's countries (the owner organization's, or else the owner member's residence).
    if (options.countries) values.push([...options.countries])
    const countriesParameter = values.length
    const rows = await queryRows(
      `select g.id, g.slug, g.name, g.description, g.rules, g.icon, g.icon_path, g.visibility, g.join_policy, g.archived_at, g.created_at,
              ${CATEGORY_SELECT},
              g.owner_company_id, owner_company.slug as owner_company_slug, owner_company.name as owner_company_name,
              ${memberCountSql('g.id', 'active', await flagReady())} as member_count,
              ${memberCountSql('g.id', 'pending', await flagReady())} as pending_count,
              owner.id as owner_id, owner.full_name as owner_name, owner.slug as owner_slug
       from public.community_groups g
       left join public.companies owner_company on owner_company.id = g.owner_company_id and owner_company.closed_at is null
       ${CATEGORY_JOIN}
       left join lateral (
         select p.id, p.full_name, p.slug
         from public.community_group_memberships om
         join public.profiles p on p.id = om.profile_id
         where om.group_id = g.id and om.role = 'owner' and om.status = 'active'
         order by om.joined_at asc nulls last
         limit 1
       ) owner on true
       where true
         ${archived === 'live' ? 'and g.archived_at is null' : archived === 'archived' ? 'and g.archived_at is not null' : ''}
         ${search ? `and (g.name ilike $1 escape '\\' or g.slug ilike $1 escape '\\')` : ''}
         ${options.countries ? `and ${groupCountrySql('g')} = any($${countriesParameter}::text[])` : ''}
       order by (g.archived_at is not null), g.created_at desc, g.id`,
      values,
    ) as AdminGroupRow[]
    return rows.map(mapAdminGroup)
  }

  /** Live groups the viewer administers (admin or owner), for post moderation in feeds. */
  async function listAdministeredGroupIds(viewerId: string) {
    const rows = await queryRows(
      `select m.group_id as id
       from public.community_group_memberships m
       join public.community_groups g on g.id = m.group_id
       where m.profile_id = $1 and m.status = 'active' and m.role in ('admin', 'owner') and g.archived_at is null`,
      [viewerId],
    ) as IdRow[]
    return rows.map((row) => row.id)
  }

  /** Profile ids of a group's active admins and owners (notification recipients). */
  async function listAdminIds(groupId: string) {
    const rows = await queryRows(
      `select m.profile_id as id
       from public.community_group_memberships m
       join public.profiles admin on admin.id = m.profile_id
       where m.group_id = $1 and m.status = 'active' and m.role in ('admin', 'owner') and admin.account_status = 'active'`,
      [groupId],
    ) as IdRow[]
    return rows.map((row) => row.id)
  }

  /** The group a live post belongs to, or null when it is an open-feed post. */
  async function getPostGroup(postId: string) {
    const rows = await queryRows(
      `select p.id as post_id, p.group_id, p.author_id from public.posts p where p.id = $1 and p.deleted_at is null limit 1`,
      [postId],
    ) as PostGroupRow[]
    const row = rows[0]
    if (!row) return null
    return { postId: row.post_id, groupId: row.group_id, authorId: row.author_id }
  }

  /** Soft-deletes a group post the way organization admins delete organization posts. */
  async function softDeleteGroupPost(actorId: string, postId: string, groupId: string) {
    const rows = await queryRows(
      `update public.posts
       set deleted_at = now(),
           deleted_by = $1,
           deletion_reason = 'Removed by a group admin.',
           purge_after = now() + interval '30 days',
           updated_at = now()
       where id = $2
         and group_id = $3
         and deleted_at is null
       returning id`,
      [actorId, postId, groupId],
    ) as IdRow[]
    if (rows.length !== 1) return false
    await queryRows(
      `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
       values ($1, 'content.post_deleted_by_group_admin', 'post', $2, jsonb_build_object('group_id', $3::text))`,
      [actorId, postId, groupId],
    )
    return true
  }

  async function insertAuditEvent(actorId: string, action: string, groupId: string, metadata: Record<string, unknown> = {}) {
    await queryRows(
      `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
       values ($1, $2, 'group', $3, $4::jsonb)`,
      [actorId, action, groupId, JSON.stringify(metadata)],
    )
  }

  /** Same upsert as the feed social writer, so a repeated request refreshes one notification. */
  async function upsertNotification(input: {
    recipientId: string
    actorId: string
    type: 'group_join_request' | 'group_join_approved'
    groupId: string
    dedupeKey: string
  }) {
    await queryRows(
      `insert into public.notifications (recipient_id, actor_id, notification_type, dedupe_key, group_id)
       values ($1, $2, $3, $4, $5)
       on conflict (recipient_id, dedupe_key) where dedupe_key is not null
       do update set actor_id = excluded.actor_id, notification_type = excluded.notification_type, group_id = excluded.group_id, created_at = now(), read_at = null`,
      [input.recipientId, input.actorId, input.type, input.dedupeKey, input.groupId],
    )
  }

  async function deleteNotification(recipientId: string, dedupeKey: string) {
    await queryRows(`delete from public.notifications where recipient_id = $1 and dedupe_key = $2`, [recipientId, dedupeKey])
  }

  /** Rank, vessel types and persona for group suggestions. */
  async function getSuggestionSignals(viewerId: string): Promise<GroupSuggestionSignals> {
    const rows = await queryRows(
      `select mp.rank, mp.vessel_types, p.persona
       from public.profiles p
       left join public.maritime_profiles mp on mp.user_id = p.id
       where p.id = $1
       limit 1`,
      [viewerId],
    ) as SignalRow[]
    const row = rows[0]
    return { rank: row?.rank ?? null, vesselTypes: row?.vessel_types ?? [], persona: row?.persona ?? null }
  }

  /** Site admin owner picker: an active member by sign-in email or profile handle. */
  async function findProfileByEmailOrSlug(value: string) {
    const needle = value.trim().replace(/^@/, '').toLowerCase()
    if (!needle) return null
    const rows = await queryRows(
      `select p.id, p.full_name, p.slug
       from public.profiles p
       where p.account_status = 'active'
         and (
           lower(p.slug) = $1
           or exists (select 1 from public.identity_accounts ia where ia.profile_id = p.id and lower(ia.email) = $1)
         )
       limit 1`,
      [needle],
    ) as ProfileLookupRow[]
    const row = rows[0]
    return row ? { id: row.id, fullName: row.full_name, slug: row.slug } : null
  }

  /**
   * Round 9C community images: swaps the banner (`cover_path`) or photo (`icon_path`) and returns
   * the previous key so the media service can delete the old object. Archived groups are updated
   * too (site admins tidy them up). Throws when the group does not exist.
   */
  async function replaceImagePath(groupId: string, kind: 'cover' | 'icon', nextPath: string | null): Promise<string | null> {
    const column = kind === 'cover' ? 'cover_path' : 'icon_path'
    const rows = await queryRows(
      `with current as (
         select ${column} as previous_path
         from public.community_groups
         where id = $1
         for update
       )
       update public.community_groups g
       set ${column} = $2,
           updated_at = now()
       from current
       where g.id = $1
       returning current.previous_path`,
      [groupId, nextPath],
    ) as Array<QueryResultRow & { previous_path: string | null }>
    if (rows.length !== 1) throw new Error('community_group_missing')
    return rows[0]?.previous_path ?? null
  }

  /** The stored banner and photo keys of a group (archived groups included), or null when it does not exist. */
  async function getImagePaths(groupId: string): Promise<{ coverPath: string | null; iconPath: string | null } | null> {
    const rows = await queryRows(
      `select cover_path, icon_path from public.community_groups where id = $1 limit 1`,
      [groupId],
    ) as Array<QueryResultRow & { cover_path: string | null; icon_path: string | null }>
    const row = rows[0]
    return row ? { coverPath: row.cover_path ?? null, iconPath: row.icon_path ?? null } : null
  }

  return {
    listDirectory,
    browseDirectory,
    countSearchGroupsByCategory,
    listViewerGroups,
    listBySlugs,
    listSuggestedGroups,
    searchGroups,
    getBySlug,
    getPublicBySlug,
    listPublicSitemapGroups,
    getById,
    getMembership,
    replaceImagePath,
    getImagePaths,
    listMembers,
    listPendingRequests,
    countPendingRequests,
    upsertJoin,
    deleteMembership,
    approveRequest,
    approveAllRequests,
    activateMembership,
    declineRequest,
    removeMember,
    setMemberRole,
    setOwner,
    listSlugsLike,
    createGroup,
    updateGroup,
    countLiveGroupsOwnedByMember,
    countLiveGroupsOwnedByOrganization,
    setArchived,
    listAdminGroups,
    listAdministeredGroupIds,
    listAdminIds,
    getPostGroup,
    softDeleteGroupPost,
    insertAuditEvent,
    upsertNotification,
    deleteNotification,
    getSuggestionSignals,
    findProfileByEmailOrSlug,
  }
}

export type CommunityRepository = ReturnType<typeof createCommunityRepository>

export function createCommunityRepositoryForClient(client: DatabaseQueryClient) {
  return createCommunityRepository({ query: async (text, values) => (await client.query(text, values)).rows })
}

export const communityRepository = createCommunityRepository()
