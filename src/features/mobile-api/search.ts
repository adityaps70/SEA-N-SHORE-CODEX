import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { SearchHit } from '@/features/search/search-repository'
import type { SearchTab } from '@/features/search/search-service'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1): search people, jobs, organisations, posts and communities, with the website's own search
 * service (features/search/search-service.ts, the /search page): its relevance, typo matching, rank synonyms, people
 * boosts and every visibility rule (blocks, hidden profiles, closed jobs; for posts the feed's rules: deleted, private
 * communities the member is not in, hidden posts, muted people and pages) are the website's.
 *
 * GET /search?q=<text>[&type=all|people|jobs|orgs|posts|communities][&page=N]
 *   all (default): a few of each, { people, jobs, orgs, posts, communities }; one type: 20 a page with `hasMore`.
 *   → { query, type, page, people, jobs, orgs, posts, communities, hasMore, partial }
 *     each result { id, slug, name, subtitle, avatarUrl } (people also `connected`); `partial` when the search ran out
 *     of time and some results may be missing (the website's rule: never an error for that). Jobs and posts open by
 *     id (slug null); a post result has no picture, as on the website.
 * Photos and logos are signed media-CDN addresses, as the website's search shows them (no cookies needed).
 * Recent searches (the empty search box) are features/mobile-api/recent-searches.ts.
 */
export type MobileSearchResult = {
  id: string
  /** People and organisations: their page; jobs: null (opened by id). */
  slug: string | null
  name: string
  subtitle: string | null
  avatarUrl: string | null
  connected?: boolean
}

export type MobileSearchType = 'all' | 'people' | 'jobs' | 'orgs' | 'posts' | 'communities'
const TYPES: readonly MobileSearchType[] = ['all', 'people', 'jobs', 'orgs', 'posts', 'communities']
/** Each type and the website's kind of result it lists. */
const TYPE_KIND = { people: 'person', jobs: 'job', orgs: 'org', posts: 'post', communities: 'community' } as const satisfies Record<Exclude<MobileSearchType, 'all'>, SearchHit['kind']>
const MAX_QUERY = 80
const MAX_PAGE = 50

type SearchPage = { groups: Partial<Record<SearchHit['kind'], SearchHit[]>>; hasMore: boolean; partial: boolean }

export function createMobileSearch(deps: {
  page: (viewerId: string, query: string, tab: SearchTab, page: number) => Promise<SearchPage>
  /** Signed, cookie-free media address (lib/images/media-image-src.ts createMediaImageSrc). */
  sign: (path: string) => Promise<string>
}) {
  async function toResult(hit: SearchHit): Promise<MobileSearchResult> {
    // The website's search shows no picture for a post (features/search/search-service.ts toItem).
    const avatarUrl = hit.avatarPath && hit.kind !== 'post' ? await deps.sign(hit.avatarPath).catch(() => null) : null
    return {
      id: hit.id,
      slug: hit.kind === 'job' || hit.kind === 'post' ? null : hit.slug,
      name: hit.name,
      subtitle: hit.subtitle,
      avatarUrl,
      ...(hit.kind === 'person' ? { connected: Boolean(hit.connected) } : {}),
    }
  }

  return {
    /** GET /api/mobile/v1/search */
    async search(user: AwsVerifiedUser, request: Request) {
      const params = new URL(request.url).searchParams
      const query = (params.get('q') ?? '').trim()
      const type = (params.get('type') ?? 'all') as MobileSearchType
      const page = Number(params.get('page') ?? '1')
      if (!TYPES.includes(type)) return mobileError(400, 'invalid_request', 'Choose people, jobs, organisations, posts or communities.')
      if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) return mobileError(400, 'invalid_request', 'That page of results isn’t available.')
      if (query.length > MAX_QUERY) return mobileError(400, 'invalid_request', 'Search with 80 characters or fewer.')
      const empty = { people: [], jobs: [], orgs: [], posts: [], communities: [] }
      if (!query) return mobileJson({ query, type, page, ...empty, hasMore: false, partial: false })

      const tab: SearchTab = type
      const result = await deps.page(user.id, query, tab, type === 'all' ? 1 : page)
      const lists = await Promise.all(Object.entries(TYPE_KIND).map(async ([listType, kind]) => [
        listType,
        type === 'all' || type === listType ? await Promise.all((result.groups[kind] ?? []).map(toResult)) : [],
      ] as const))
      return mobileJson({ query, type, page: type === 'all' ? 1 : page, ...Object.fromEntries(lists), hasMore: type !== 'all' && result.hasMore, partial: result.partial })
    },
  }
}
