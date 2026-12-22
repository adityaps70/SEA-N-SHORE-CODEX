import { createSharedCache } from '@/lib/server/shared-cache'
import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { isTestAccountProfileSql, testAccountFlagReady } from '@/features/profiles/test-account-flag'
import { hashtagBodySearchPattern, isStorableHashtag, normaliseHashtag } from './parse'

/**
 * Hashtags (round 9B): `public.hashtags` holds every tag ever used, normalised (lower-case,
 * no "#"); `public.post_hashtags` links posts to them and `public.hashtag_follows` records
 * who follows a tag. Post counts only count live posts in the open feed (group posts stay
 * inside their group), matching what the hashtag page shows.
 */

export type HashtagSuggestion = {
  tag: string
  postCount: number
}

export type HashtagSummary = {
  tag: string
  postCount: number
  followerCount: number
}

export const HASHTAG_SUGGESTIONS_LIMIT = 8

type HashtagQuery = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

type HashtagSuggestionRow = QueryResultRow & { tag: string; post_count: number | string | null }
type HashtagSummaryRow = QueryResultRow & { tag: string; post_count: number | string | null; follower_count: number | string | null; tag_exists?: boolean | null }

function count(value: number | string | null | undefined) {
  const parsed = typeof value === 'string' ? Number.parseInt(value, 10) : value ?? 0
  return Number.isFinite(parsed) ? Number(parsed) : 0
}

/** Escapes LIKE wildcards: "_" is a valid tag character, so "#life_" must not match everything. */
function likeLiteral(value: string) {
  return value.replace(/[\\%_]/g, '\\$&')
}

/** `testAccountFlag` (0125 applied): posts by test / tutorial accounts are not counted, as they are not in the tag's feed. */
const livePublicPostsSql = (testAccountFlag: boolean) => `select count(*)::int
  from public.post_hashtags ph
  join public.posts p on p.id = ph.post_id
  where ph.hashtag_id = h.id and p.deleted_at is null and p.group_id is null
    and not ${isTestAccountProfileSql('p.author_id', testAccountFlag)}`

export function createHashtagRepository(input: { query?: HashtagQuery; testAccountFlagReady?: () => Promise<boolean> } = {}) {
  const queryRows: HashtagQuery = input.query ?? ((text, values) => databaseQuery(text, values))
  const flagReady = input.testAccountFlagReady ?? testAccountFlagReady

  /** Existing tags starting with the typed text, most used first. An empty query lists the most used tags. */
  async function searchHashtags(query: string, limit = HASHTAG_SUGGESTIONS_LIMIT): Promise<HashtagSuggestion[]> {
    const prefix = normaliseHashtag(query).slice(0, 64)
    if (prefix && !isStorableHashtag(prefix)) return []
    const rows = await queryRows(
      `select h.tag, (${livePublicPostsSql(await flagReady())}) as post_count
       from public.hashtags h
       where h.tag like $1 escape '\\'
       order by post_count desc, h.tag asc
       limit $2`,
      [`${likeLiteral(prefix)}%`, Math.max(1, Math.min(limit, 50))],
    ) as HashtagSuggestionRow[]
    return rows.map((row) => ({ tag: row.tag, postCount: count(row.post_count) }))
  }

  /** Post and follower counts for one tag, including legacy posts created before hashtag indexing. */
  async function getHashtagSummary(tag: string): Promise<HashtagSummary | null> {
    const normalised = normaliseHashtag(tag)
    if (!isStorableHashtag(normalised)) return null
    const bodyPattern = hashtagBodySearchPattern(normalised)
    if (!bodyPattern) return null
    const rows = await queryRows(
      `with requested as (select $1::text as tag)
       select requested.tag,
              (
                select count(*)::int
                from public.posts p
                where p.deleted_at is null
                  and p.group_id is null
                  and not ${isTestAccountProfileSql('p.author_id', await flagReady())}
                  and (
                    exists (
                      select 1
                      from public.post_hashtags ph
                      join public.hashtags indexed on indexed.id = ph.hashtag_id
                      where ph.post_id = p.id and indexed.tag = requested.tag
                    )
                    or p.body ~* $2
                  )
              ) as post_count,
              (
                select count(*)::int
                from public.hashtag_follows hf
                join public.hashtags followed on followed.id = hf.hashtag_id
                where followed.tag = requested.tag
              ) as follower_count,
              exists (select 1 from public.hashtags existing where existing.tag = requested.tag) as tag_exists
       from requested`,
      [normalised, bodyPattern],
    ) as HashtagSummaryRow[]
    const row = rows[0]
    if (!row?.tag) return null
    const postCount = count(row.post_count)
    if (!row.tag_exists && postCount === 0) return null
    return { tag: row.tag, postCount, followerCount: count(row.follower_count) }
  }

  /** Follows a tag, creating the tag row when it has never been used in a post yet. */
  async function followHashtag(profileId: string, tag: string) {
    const normalised = normaliseHashtag(tag)
    if (!isStorableHashtag(normalised)) return false
    await queryRows(`insert into public.hashtags (tag) values ($1) on conflict (tag) do nothing`, [normalised])
    await queryRows(
      `insert into public.hashtag_follows (profile_id, hashtag_id)
       select $1, h.id from public.hashtags h where h.tag = $2
       on conflict (profile_id, hashtag_id) do nothing`,
      [profileId, normalised],
    )
    return true
  }

  async function unfollowHashtag(profileId: string, tag: string) {
    const normalised = normaliseHashtag(tag)
    if (!isStorableHashtag(normalised)) return false
    await queryRows(
      `delete from public.hashtag_follows hf
       using public.hashtags h
       where h.id = hf.hashtag_id and hf.profile_id = $1 and h.tag = $2`,
      [profileId, normalised],
    )
    return true
  }

  async function isFollowingHashtag(profileId: string, tag: string) {
    const normalised = normaliseHashtag(tag)
    if (!isStorableHashtag(normalised)) return false
    const rows = await queryRows(
      `select exists (
         select 1 from public.hashtag_follows hf
         join public.hashtags h on h.id = hf.hashtag_id
         where hf.profile_id = $1 and h.tag = $2
       ) as following`,
      [profileId, normalised],
    ) as Array<QueryResultRow & { following: boolean | null }>
    return Boolean(rows[0]?.following)
  }

  return { searchHashtags, getHashtagSummary, followHashtag, unfollowHashtag, isFollowingHashtag }
}

export type HashtagRepository = ReturnType<typeof createHashtagRepository>

const baseHashtagRepository = createHashtagRepository()
// Round CAP (shared cache): the composer's "#" suggestions ask on every keystroke; the same answer for everyone.
const hashtagSuggestionCache = createSharedCache<HashtagSuggestion[]>({ name: 'hashtag_suggestions', ttlMs: 30_000, maxEntries: 500 })
export const hashtagRepository = {
  ...baseHashtagRepository,
  searchHashtags: async (query: string, limit = HASHTAG_SUGGESTIONS_LIMIT) =>
    [...await hashtagSuggestionCache.get(`${normaliseHashtag(query).slice(0, 64)}|${limit}`, () => baseHashtagRepository.searchHashtags(query, limit))],
}
