import { hashtagSearchQuery } from '@/app/(app)/search/search-filters'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { HashtagSuggestion } from '@/features/hashtags/repository'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'
import type { NetworkProfile, RelationshipState } from '@/features/network/types'
import type { SearchHit } from '@/features/search/search-repository'
import type { SearchTab } from '@/features/search/search-service'
import { mobileError, mobileJson } from './http'
import { isListedAppCourse } from './learn'

/**
 * Mobile app (API v1): search people, jobs, organisations, posts, communities, courses, events and hashtags, with the
 * website's own search service (features/search/search-service.ts, the /search page): its relevance, typo matching,
 * rank synonyms, people boosts and every visibility rule (blocks, hidden profiles, closed jobs; for posts the feed's
 * rules: deleted, private communities the member is not in, hidden posts, muted people and pages) are the website's.
 *
 * GET /search?q=<text>[&type=all|people|jobs|orgs|posts|communities|courses|events|hashtags][&page=N]
 *   all (default): a few of each; one type: 20 a page with `hasMore`.
 *   → { query, type, page, people, jobs, orgs, posts, communities, courses, events, hashtags, hasMore, partial }
 *     each result { id, slug, name, subtitle, avatarUrl } (people also `connected`, `relationship` and `canMessage`);
 *     `partial` when the search ran out of time and some results may be missing (the website's rule: never an error
 *     for that). Jobs, posts and events open by id (slug null); a post result has no picture, as on the website.
 *   courses (G1): only courses the app shows (free and recorded, isAppCourse), opened by slug with
 *     GET /learn/courses/:slug; a page can hold fewer than 20 (the website's search also lists paid courses).
 *   hashtags (G1): the website's older search page's rule (app/(app)/search/page.tsx): tags starting with the words
 *     (a leading "#" ignored), most used first, 20 at most, no further pages; { tag, postCount }. A failed lookup
 *     empties the list with `partial` (that page's rule: a failure only empties its section).
 * Photos and logos are signed media-CDN addresses, as the website's search shows them (no cookies needed).
 * Recent searches (the empty search box) are features/mobile-api/recent-searches.ts.
 */
export type MobileSearchResult = {
  id: string
  /** People, organisations, communities and courses: their page; jobs, posts and events: null (opened by id). */
  slug: string | null
  name: string
  subtitle: string | null
  avatarUrl: string | null
  connected?: boolean
  /** People (G1): the member's relationship, for the website's search row button (Connect, Pending, Following). */
  relationship?: RelationshipState
  /** People (G1): the website's search row offers Message to accepted connections only. */
  canMessage?: boolean
}

export type MobileHashtagResult = { tag: string; postCount: number }

export type MobileSearchType = 'all' | 'people' | 'jobs' | 'orgs' | 'posts' | 'communities' | 'courses' | 'events' | 'hashtags'
const TYPES: readonly MobileSearchType[] = ['all', 'people', 'jobs', 'orgs', 'posts', 'communities', 'courses', 'events', 'hashtags']
/** Each type and the website's kind of result it lists (hashtags are not in the search service). */
const TYPE_KIND = {
  people: 'person', jobs: 'job', orgs: 'org', posts: 'post', communities: 'community', courses: 'course', events: 'event',
} as const satisfies Record<Exclude<MobileSearchType, 'all' | 'hashtags'>, SearchHit['kind']>
const MAX_QUERY = 80
const MAX_PAGE = 50
/** The website's older search page: 20 tags for the Hashtags chip, the first 3 under All. */
const HASHTAG_RESULTS = 20
const HASHTAGS_UNDER_ALL = 3

type SearchPage = { groups: Partial<Record<SearchHit['kind'], SearchHit[]>>; hasMore: boolean; partial: boolean }

export function createMobileSearch(deps: {
  page: (viewerId: string, query: string, tab: SearchTab, page: number) => Promise<SearchPage>
  /** Signed, cookie-free media address (lib/images/media-image-src.ts createMediaImageSrc). */
  sign: (path: string) => Promise<string>
  /** The website's search cards for these people with the member's relationship (network/queries.ts, member-taking). */
  people: (user: AwsVerifiedUser, ids: readonly string[]) => Promise<NetworkProfile[]>
  /** The published courses among these ids (read-only), to keep the ones the app shows. */
  coursesByIds: (ids: readonly string[]) => Promise<MarketplaceCourse[]>
  /** hashtags/repository.ts searchHashtags (prefix, most used first). */
  searchHashtags: (query: string, limit: number) => Promise<HashtagSuggestion[]>
}) {
  async function toResult(hit: SearchHit): Promise<MobileSearchResult> {
    // The website's search shows no picture for a post (features/search/search-service.ts toItem).
    const avatarUrl = hit.avatarPath && hit.kind !== 'post' ? await deps.sign(hit.avatarPath).catch(() => null) : null
    return {
      id: hit.id,
      slug: hit.kind === 'job' || hit.kind === 'post' || hit.kind === 'event' ? null : hit.slug,
      name: hit.name,
      subtitle: hit.subtitle,
      avatarUrl,
      ...(hit.kind === 'person' ? { connected: Boolean(hit.connected) } : {}),
    }
  }

  /**
   * People rows as the website's search lists them (search-v2.tsx): only the people its cards return (blocks, hidden
   * profiles), with the relationship. If the cards can't be read the rows stay as before, without the new fields.
   */
  async function withPeopleCards(user: AwsVerifiedUser, hits: SearchHit[]): Promise<Array<{ hit: SearchHit; relationship?: RelationshipState }>> {
    if (!hits.length) return []
    const cards = await deps.people(user, hits.map((hit) => hit.id)).catch(() => null)
    if (!cards) return hits.map((hit) => ({ hit }))
    const byId = new Map(cards.map((card) => [card.id, card]))
    return hits.flatMap((hit) => {
      const card = byId.get(hit.id)
      return card ? [{ hit, relationship: { following: card.relationship.following, connection: { ...card.relationship.connection } } }] : []
    })
  }

  /**
   * Courses the app may show (free and recorded); a failed lookup shows none rather than risk a paid one.
   * Incidents (26 Dec) are not courses: never in the app's course results (the app lists them from /learn/incidents).
   */
  async function appCourses(hits: SearchHit[]) {
    if (!hits.length) return { hits, failed: false }
    const courses = await deps.coursesByIds(hits.map((hit) => hit.id)).catch(() => null)
    if (!courses) return { hits: [], failed: true }
    const shown = new Set(courses.filter(isListedAppCourse).map((course) => course.id))
    return { hits: hits.filter((hit) => shown.has(hit.id)), failed: false }
  }

  async function hashtags(query: string, limit: number) {
    // The older search page loads the Hashtags chip's 20 and shows the first few under All.
    return deps.searchHashtags(hashtagSearchQuery(query), HASHTAG_RESULTS)
      .then((items) => ({ items: items.slice(0, limit).map(({ tag, postCount }): MobileHashtagResult => ({ tag, postCount })), failed: false }))
      .catch(() => ({ items: [] as MobileHashtagResult[], failed: true }))
  }

  return {
    /** GET /api/mobile/v1/search */
    async search(user: AwsVerifiedUser, request: Request) {
      const params = new URL(request.url).searchParams
      const query = (params.get('q') ?? '').trim()
      const type = (params.get('type') ?? 'all') as MobileSearchType
      const page = Number(params.get('page') ?? '1')
      if (!TYPES.includes(type)) return mobileError(400, 'invalid_request', 'Choose people, jobs, organisations, posts, communities, courses, events or hashtags.')
      if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) return mobileError(400, 'invalid_request', 'That page of results isn’t available.')
      if (query.length > MAX_QUERY) return mobileError(400, 'invalid_request', 'Search with 80 characters or fewer.')
      const empty = { people: [], jobs: [], orgs: [], posts: [], communities: [], courses: [], events: [], hashtags: [] }
      if (!query) return mobileJson({ query, type, page, ...empty, hasMore: false, partial: false })

      if (type === 'hashtags') {
        // One list of 20, no further pages (the older search page's Hashtags chip).
        const tags = page === 1 ? await hashtags(query, HASHTAG_RESULTS) : { items: [], failed: false }
        return mobileJson({ query, type, page, ...empty, hashtags: tags.items, hasMore: false, partial: tags.failed })
      }

      const tab: SearchTab = type
      const [result, tags] = await Promise.all([
        deps.page(user.id, query, tab, type === 'all' ? 1 : page),
        type === 'all' ? hashtags(query, HASHTAGS_UNDER_ALL) : Promise.resolve({ items: [] as MobileHashtagResult[], failed: false }),
      ])
      const shows = (listType: keyof typeof TYPE_KIND) => type === 'all' || type === listType
      const [people, courses] = await Promise.all([
        shows('people') ? withPeopleCards(user, result.groups.person ?? []) : Promise.resolve([]),
        shows('courses') ? appCourses(result.groups.course ?? []) : Promise.resolve({ hits: [], failed: false }),
      ])
      const lists = await Promise.all(Object.entries(TYPE_KIND).map(async ([listType, kind]) => {
        if (!shows(listType as keyof typeof TYPE_KIND)) return [listType, []] as const
        if (kind === 'person') {
          return [listType, await Promise.all(people.map(async ({ hit, relationship }): Promise<MobileSearchResult> => ({
            ...await toResult(hit),
            ...(relationship ? { relationship, canMessage: relationship.connection.kind === 'connected' } : {}),
          })))] as const
        }
        const hits = kind === 'course' ? courses.hits : result.groups[kind] ?? []
        return [listType, await Promise.all(hits.map(toResult))] as const
      }))
      return mobileJson({
        query, type, page: type === 'all' ? 1 : page,
        ...Object.fromEntries(lists),
        hashtags: tags.items,
        hasMore: type !== 'all' && result.hasMore,
        partial: result.partial || courses.failed || tags.failed,
      })
    },
  }
}
