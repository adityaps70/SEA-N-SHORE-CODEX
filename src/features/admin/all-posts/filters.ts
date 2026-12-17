import { isCountryCode } from '@/features/countries/catalog'

/**
 * Admin › All posts: the filters in the page address, read and written in one place. Anything invalid is ignored
 * (the filter is simply off), so a hand-edited address never errors.
 */

/** Rows per page. Keyset pages (newest first), so a deep page costs the same as the first. */
export const ALL_POSTS_PAGE_SIZE = 50

/** public.post_type (migration 0002: standard, poll; 0015: repost). */
export const ALL_POSTS_POST_TYPES = ['standard', 'poll', 'repost'] as const
export type AllPostsPostType = (typeof ALL_POSTS_POST_TYPES)[number]

export const ALL_POSTS_POST_TYPE_LABELS: Record<AllPostsPostType, string> = {
  standard: 'Post',
  poll: 'Poll',
  repost: 'Repost',
}

/**
 * Where a post was posted. home: the home feed only (no community, no organization, not a job share); community:
 * posts.group_id (public or private); organization: posts.company_id (published as an organization); job_share: a
 * job shared to the feed (job_shares.post_id, migration 0094).
 */
export const ALL_POSTS_PLACES = ['home', 'community', 'organization', 'job_share'] as const
export type AllPostsPlace = (typeof ALL_POSTS_PLACES)[number]

export const ALL_POSTS_PLACE_LABELS: Record<AllPostsPlace, string> = {
  home: 'Home feed',
  community: 'Communities',
  organization: 'Organizations',
  job_share: 'Job shares',
}

export type AllPostsReported = 'yes' | 'no'

export type AllPostsFilters = {
  /** First day (YYYY-MM-DD, India time), inclusive. */
  from: string | null
  /** Last day (YYYY-MM-DD, India time), inclusive. */
  to: string | null
  postType: AllPostsPostType | null
  postedIn: AllPostsPlace | null
  /** One community (community_groups.id). */
  groupId: string | null
  /** One organization (companies.id). */
  companyId: string | null
  /** ISO 3166-1 alpha-2, matched against the post's country (see access.ts). */
  country: string | null
  /** Only posts whose text has a link or a phone number (repository.ts › CONTACT_PATTERNS). */
  hasContact: boolean
  /** Only posts with a photo or video, their own or the reposted original's (owner, 17 Dec). */
  hasMedia: boolean
  reported: AllPostsReported | null
}

export const EMPTY_ALL_POSTS_FILTERS: AllPostsFilters = {
  from: null,
  to: null,
  postType: null,
  postedIn: null,
  groupId: null,
  companyId: null,
  country: null,
  hasContact: false,
  hasMedia: false,
  reported: null,
}

/** The newest-first position to continue after: the last row's exact creation time (microseconds) and id. */
export type AllPostsCursor = { createdAt: string; id: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/

type SearchParams = Record<string, string | string[] | undefined>

function first(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? ''
}

function day(value: string) {
  const match = DAY.exec(value)
  if (!match) return null
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  return date.toISOString().slice(0, 10) === value ? value : null
}

function oneOf<T extends string>(values: readonly T[], value: string): T | null {
  return (values as readonly string[]).includes(value) ? value as T : null
}

/** "community:<id>" or "organization:<id>", from the one community-or-organization picker. */
export function parseAllPostsPlace(value: string): { groupId: string | null; companyId: string | null } {
  const [kind, id = ''] = value.split(':')
  if (!UUID.test(id)) return { groupId: null, companyId: null }
  if (kind === 'community') return { groupId: id.toLowerCase(), companyId: null }
  if (kind === 'organization') return { groupId: null, companyId: id.toLowerCase() }
  return { groupId: null, companyId: null }
}

export function allPostsPlaceValue(filters: Pick<AllPostsFilters, 'groupId' | 'companyId'>) {
  if (filters.groupId) return `community:${filters.groupId}`
  if (filters.companyId) return `organization:${filters.companyId}`
  return ''
}

export function encodeAllPostsCursor(cursor: AllPostsCursor) {
  return `${cursor.createdAt}_${cursor.id}`
}

export function decodeAllPostsCursor(value: string): AllPostsCursor | null {
  const separator = value.lastIndexOf('_')
  if (separator <= 0) return null
  const createdAt = value.slice(0, separator)
  const id = value.slice(separator + 1)
  return CURSOR_TIME.test(createdAt) && UUID.test(id) ? { createdAt, id: id.toLowerCase() } : null
}

export function parseAllPostsSearchParams(params: SearchParams): { filters: AllPostsFilters; cursor: AllPostsCursor | null } {
  const country = first(params.country).toUpperCase()
  const reported = first(params.reported)
  return {
    filters: {
      from: day(first(params.from)),
      to: day(first(params.to)),
      postType: oneOf(ALL_POSTS_POST_TYPES, first(params.type)),
      postedIn: oneOf(ALL_POSTS_PLACES, first(params.in)),
      ...parseAllPostsPlace(first(params.place)),
      country: isCountryCode(country) ? country : null,
      hasContact: first(params.contact) === '1',
      hasMedia: first(params.media) === '1',
      reported: reported === 'yes' || reported === 'no' ? reported : null,
    },
    cursor: decodeAllPostsCursor(first(params.after)),
  }
}

/** The page address for these filters, optionally continuing after a cursor. */
export function allPostsHref(filters: AllPostsFilters, cursor?: AllPostsCursor | null) {
  const query = new URLSearchParams()
  if (filters.from) query.set('from', filters.from)
  if (filters.to) query.set('to', filters.to)
  if (filters.postType) query.set('type', filters.postType)
  if (filters.postedIn) query.set('in', filters.postedIn)
  const place = allPostsPlaceValue(filters)
  if (place) query.set('place', place)
  if (filters.country) query.set('country', filters.country)
  if (filters.hasContact) query.set('contact', '1')
  if (filters.hasMedia) query.set('media', '1')
  if (filters.reported) query.set('reported', filters.reported)
  if (cursor) query.set('after', encodeAllPostsCursor(cursor))
  const text = query.toString()
  return text ? `/admin/posts?${text}` : '/admin/posts'
}

export function hasAllPostsFilters(filters: AllPostsFilters) {
  return allPostsHref(filters) !== '/admin/posts'
}
