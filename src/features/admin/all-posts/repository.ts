import type { QueryResultRow } from 'pg'
import { cursorTimestampSql } from '@/features/feed/repository'
import { companyCountrySql, groupCountrySql, postCountrySql } from '@/features/country-admins/item-country-sql'
import type { CountryAdminLevel, CountryAdminSection } from '@/features/country-admins/sections'
import type { SectionScope } from '@/features/country-admins/scope'
import { countrySchemaReady } from '@/features/countries/country-schema'
import { query as databaseQuery } from '@/lib/db/client'
import { resolveAllPostsScope } from './access'
import {
  ALL_POSTS_PAGE_SIZE,
  ALL_POSTS_POST_TYPES,
  type AllPostsCursor,
  type AllPostsFilters,
  type AllPostsPostType,
} from './filters'

/**
 * Admin › All posts: every live post on the platform, newest first, for moderation. Home feed posts, organization
 * posts, community posts (private communities included) and job shares are all rows of public.posts; test and
 * load-test accounts are included (the page marks them). Removed posts (deleted_at set, by moderation or by their
 * author) are left out, as everywhere outside Admin › Deleted content, where they can be restored.
 *
 * Indexes (no new one is needed):
 * - the page is a keyset scan of posts_feed_idx (created_at desc, id desc) where deleted_at is null (migration 0002),
 *   read newest first and stopped after one page, so a deep page costs the same as the first;
 * - one community: posts_group_feed_idx (group_id, created_at desc, id desc) where group_id is not null and
 *   deleted_at is null (0055); one organization: posts_company_created_idx (company_id, created_at desc) (0044);
 * - reported / not reported: content_reports_target_idx (target_type, target_id, status, updated_at desc) (0026);
 *   job shares: job_shares_post_idx (post_id) (0094).
 * The text filter (links or phone numbers) and the country filter are checked row by row on that scan. When most posts
 * do not match, a page reads further back to fill up; that is fine at today's volume. If it is ever slow, a pg_trgm
 * index on posts.body would be the next step (not added here).
 */

/**
 * "Has links or phone numbers", matched on the post text in Postgres (case-insensitive regular expressions). Kept
 * simple on purpose; it finds what moderators look for, and may also flag a few harmless posts:
 * - url: an address starting http:// or https:// or www., or a bare domain ending in a common top-level domain
 *   (placeholder-ship.in, bit.ly/x, wa.me/…); an email address does not count, its domain follows an "@";
 * - indianPhone: an Indian mobile number, ten digits starting 6–9, with an optional +91, 91 or 0 in front, written
 *   whole or as 5 + 5 with a space or hyphen (90000 00000, +91-9000000000);
 * - internationalPhone: a "+" and 8 to 15 digits (the E.164 limit), single spaces, dots or hyphens allowed between
 *   digits (+63 900 000 0000, +44 20 0000 0000).
 */
export const CONTACT_PATTERNS = {
  url: String.raw`(https?://|www\.)[^[:space:]]+|(^|[^a-z0-9@._-])[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*\.(com|in|net|org|co|io|me|ly|gl|info|biz|app|xyz|link|site|online|ph|uk|ae|sg)(/|[^a-z0-9.-]|$)`,
  indianPhone: String.raw`(^|[^0-9+])(\+?91[ -]?|0)?[6-9][0-9]{4}[ -]?[0-9]{5}([^0-9]|$)`,
  internationalPhone: String.raw`\+[0-9]([ .-]?[0-9]){7,14}([^0-9]|$)`,
} as const

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export type AllPostsRow = {
  id: string
  /** The post text (up to 1,000 characters; reposts with no comment have none). */
  body: string
  postType: AllPostsPostType
  category: string
  /** Exact creation time, ISO 8601 (UTC, microseconds). */
  createdAt: string
  repostOfPostId: string | null
  author: {
    id: string
    fullName: string
    slug: string | null
    /** One sign-in email, only for the "Test account" guess (admin-ui › looksLikeTestAccount); never shown. */
    email: string | null
    /** profiles.is_load_test (migration 0097). */
    loadTest: boolean
    /** profiles.is_test_account, when that column exists (it arrives with a later migration); false before. */
    testAccount: boolean
  }
  community: { id: string; name: string; slug: string; isPrivate: boolean; archived: boolean } | null
  organization: { id: string; name: string; slug: string } | null
  jobShare: { jobId: string; title: string } | null
  /** The post's country for country scoping (access.ts), or null when none is stored. */
  country: string | null
  reports: { total: number; open: number }
}

export type AllPostsPage = {
  posts: AllPostsRow[]
  /** Where the next (older) page starts, or null on the last page. */
  nextCursor: AllPostsCursor | null
  scope: SectionScope
}

export type AllPostsPlaceOptions = {
  communities: Array<{ id: string; name: string; isPrivate: boolean; archived: boolean }>
  organizations: Array<{ id: string; name: string }>
}

const text = (value: unknown) => (typeof value === 'string' ? value : value == null ? '' : String(value))
const optionalText = (value: unknown) => (typeof value === 'string' && value ? value : null)
const count = (value: unknown) => {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}
const isoTime = (value: unknown) => (value instanceof Date ? value.toISOString() : text(value))

export function createAllPostsRepository(input: {
  query?: Query
  now?: () => number
  /** Tests only: the section that opens All posts to country admins (defaults to access.ts). */
  countrySection?: CountryAdminSection | null
  /** Round GP safety net: false before migration 0108 (no stored countries: no post has a country). */
  countrySchemaReady?: () => Promise<boolean>
} = {}) {
  const queryRows: Query = input.query ?? ((sql, values) => databaseQuery<QueryResultRow>(sql, values))
  const now = input.now ?? (() => Date.now())
  const scopeOptions = input.countrySection === undefined ? {} : { countrySection: input.countrySection }
  const countryColumnsReady = input.countrySchemaReady ?? countrySchemaReady

  // profiles.is_test_account arrives with a later migration. Until then the "Test account" marker is the name and
  // email guess and the load-test flag. A positive answer is kept; a negative one is checked again every minute.
  let testAccountColumn: { present: boolean; checkedAt: number } | null = null
  async function hasTestAccountColumn() {
    if (testAccountColumn && (testAccountColumn.present || now() - testAccountColumn.checkedAt < 60_000)) return testAccountColumn.present
    try {
      const rows = await queryRows(
        `select 1 as present from information_schema.columns
         where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_test_account'
         limit 1`,
      )
      testAccountColumn = { present: rows.length > 0, checkedAt: now() }
    } catch {
      testAccountColumn = { present: false, checkedAt: now() }
    }
    return testAccountColumn.present
  }

  /** The caller's scope (access.ts), or SectionForbiddenError ('admin_forbidden'). */
  function requireAccess(userId: string, level: CountryAdminLevel = 'view') {
    return resolveAllPostsScope(queryRows, userId, level, scopeOptions)
  }

  async function listPosts(
    userId: string,
    filters: AllPostsFilters,
    options: { cursor?: AllPostsCursor | null; limit?: number } = {},
  ): Promise<AllPostsPage> {
    const scope = await requireAccess(userId, 'view')
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? ALL_POSTS_PAGE_SIZE), 1), 100)
    const values: unknown[] = []
    const add = (value: unknown) => {
      values.push(value)
      return `$${values.length}`
    }
    const jobShared = `exists (select 1 from public.job_shares js where js.post_id = p.id)`
    const reported = `exists (select 1 from public.content_reports r where r.target_type = 'post' and r.target_id = p.id)`
    const where = ['p.deleted_at is null']
    const countrySql = await countryColumnsReady() ? postCountrySql('p') : 'null::text'

    if (scope.kind === 'country') where.push(`${countrySql} = any(${add(scope.countries)}::text[])`)
    if (filters.country) where.push(`${countrySql} = ${add(filters.country)}`)
    // Days are India time: "from 1 Dec" starts at 00:00 IST, "to 1 Dec" ends at 24:00 IST.
    if (filters.from) where.push(`p.created_at >= (${add(filters.from)}::date)::timestamp at time zone 'Asia/Kolkata'`)
    if (filters.to) where.push(`p.created_at < (${add(filters.to)}::date + 1)::timestamp at time zone 'Asia/Kolkata'`)
    if (filters.postType && ALL_POSTS_POST_TYPES.includes(filters.postType)) where.push(`p.post_type = ${add(filters.postType)}::public.post_type`)
    if (filters.postedIn === 'home') where.push(`p.group_id is null and p.company_id is null and not ${jobShared}`)
    if (filters.postedIn === 'community') where.push('p.group_id is not null')
    if (filters.postedIn === 'organization') where.push('p.company_id is not null')
    if (filters.postedIn === 'job_share') where.push(jobShared)
    if (filters.groupId) where.push(`p.group_id = ${add(filters.groupId)}::uuid`)
    if (filters.companyId) where.push(`p.company_id = ${add(filters.companyId)}::uuid`)
    if (filters.hasContact) {
      where.push(`(p.body ~* ${add(CONTACT_PATTERNS.url)} or p.body ~ ${add(CONTACT_PATTERNS.indianPhone)} or p.body ~ ${add(CONTACT_PATTERNS.internationalPhone)})`)
    }
    if (filters.reported === 'yes') where.push(reported)
    if (filters.reported === 'no') where.push(`not ${reported}`)
    if (options.cursor) where.push(`(p.created_at, p.id) < (${add(options.cursor.createdAt)}::timestamptz, ${add(options.cursor.id)}::uuid)`)
    const limitParameter = add(limit + 1)
    const testAccountSql = await hasTestAccountColumn() ? 'coalesce(author.is_test_account, false)' : 'false'

    const rows = await queryRows(
      `select
         p.id,
         left(p.body, 1000) as body,
         p.post_type::text as post_type,
         p.category::text as category,
         p.repost_of_post_id,
         ${cursorTimestampSql('p.created_at')} as created_at,
         author.id as author_id,
         author.full_name as author_name,
         author.slug as author_slug,
         (select ia.email from public.identity_accounts ia where ia.profile_id = author.id order by ia.created_at asc, ia.id asc limit 1) as author_email,
         coalesce(author.is_load_test, false) as author_load_test,
         ${testAccountSql} as author_test_account,
         g.id as group_id,
         g.name as group_name,
         g.slug as group_slug,
         g.visibility as group_visibility,
         (g.archived_at is not null) as group_archived,
         c.id as company_id,
         c.name as company_name,
         c.slug as company_slug,
         share.job_id as shared_job_id,
         share.job_title as shared_job_title,
         ${countrySql} as country,
         reports.total as report_count,
         reports.open as open_report_count
       from public.posts p
       join public.profiles author on author.id = p.author_id
       left join public.community_groups g on g.id = p.group_id
       left join public.companies c on c.id = p.company_id
       left join lateral (
         select js.job_id, j.title as job_title
         from public.job_shares js
         join public.jobs j on j.id = js.job_id
         where js.post_id = p.id
         order by js.created_at desc
         limit 1
       ) share on true
       left join lateral (
         select count(*) as total, count(*) filter (where r.status in ('open', 'reviewing')) as open
         from public.content_reports r
         where r.target_type = 'post' and r.target_id = p.id
       ) reports on true
       where ${where.join('\n         and ')}
       order by p.created_at desc, p.id desc
       limit ${limitParameter}`,
      values,
    )

    const posts = rows.slice(0, limit).map((row): AllPostsRow => ({
      id: text(row.id),
      body: text(row.body),
      postType: (ALL_POSTS_POST_TYPES as readonly string[]).includes(text(row.post_type)) ? text(row.post_type) as AllPostsPostType : 'standard',
      category: text(row.category),
      createdAt: isoTime(row.created_at),
      repostOfPostId: optionalText(row.repost_of_post_id),
      author: {
        id: text(row.author_id),
        fullName: text(row.author_name) || 'Unknown member',
        slug: optionalText(row.author_slug),
        email: optionalText(row.author_email),
        loadTest: row.author_load_test === true,
        testAccount: row.author_test_account === true,
      },
      community: row.group_id
        ? {
            id: text(row.group_id),
            name: text(row.group_name),
            slug: text(row.group_slug),
            isPrivate: row.group_visibility === 'private',
            archived: row.group_archived === true,
          }
        : null,
      organization: row.company_id ? { id: text(row.company_id), name: text(row.company_name), slug: text(row.company_slug) } : null,
      jobShare: row.shared_job_id ? { jobId: text(row.shared_job_id), title: text(row.shared_job_title) || 'A job' } : null,
      country: optionalText(row.country),
      reports: { total: count(row.report_count), open: count(row.open_report_count) },
    }))
    const last = posts[posts.length - 1]
    return {
      posts,
      nextCursor: rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null,
      scope,
    }
  }

  /**
   * The community-or-organization picker: every community (private and archived ones included) and every
   * organization that has posted, A to Z (500 of each at most). A country admin sees those of their countries.
   */
  async function listPlaceOptions(userId: string): Promise<AllPostsPlaceOptions> {
    const scope = await requireAccess(userId, 'view')
    const countries = scope.kind === 'country' ? scope.countries : null
    if (countries && !await countryColumnsReady()) return { communities: [], organizations: [] }
    const [communities, organizations] = await Promise.all([
      queryRows(
        `select g.id, g.name, g.visibility, (g.archived_at is not null) as archived
         from public.community_groups g
         ${countries ? `where ${groupCountrySql('g')} = any($1::text[])` : ''}
         order by lower(g.name), g.id
         limit 500`,
        countries ? [countries] : [],
      ),
      queryRows(
        `select c.id, c.name
         from public.companies c
         where exists (select 1 from public.posts p where p.company_id = c.id)
         ${countries ? `and ${companyCountrySql('c.id')} = any($1::text[])` : ''}
         order by lower(c.name), c.id
         limit 500`,
        countries ? [countries] : [],
      ),
    ])
    return {
      communities: communities.map((row) => ({
        id: text(row.id),
        name: text(row.name),
        isPrivate: row.visibility === 'private',
        archived: row.archived === true,
      })),
      organizations: organizations.map((row) => ({ id: text(row.id), name: text(row.name) })),
    }
  }

  return { requireAccess, listPosts, listPlaceOptions }
}

export type AllPostsRepository = ReturnType<typeof createAllPostsRepository>

export const allPostsRepository = createAllPostsRepository()
