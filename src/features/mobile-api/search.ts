import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { SearchHit } from '@/features/search/search-repository'
import type { SearchTab } from '@/features/search/search-service'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1): search people, jobs and organisations, with the website's own search service
 * (features/search/search-service.ts, the /search page): its relevance, typo matching, rank synonyms, people boosts
 * and every visibility rule (blocks, hidden profiles, closed jobs) are the website's.
 *
 * GET /search?q=<text>[&type=all|people|jobs|orgs][&page=N]
 *   all (default): a few of each, { people, jobs, orgs }; one type: 20 a page with `hasMore`.
 *   → { query, type, page, people, jobs, orgs, hasMore, partial }
 *     each result { id, slug, name, subtitle, avatarUrl } (people also `connected`); `partial` when the search ran out
 *     of time and some results may be missing (the website's rule: never an error for that).
 * Photos and logos are signed media-CDN addresses, as the website's search shows them (no cookies needed).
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

export type MobileSearchType = 'all' | 'people' | 'jobs' | 'orgs'
const TYPES: readonly MobileSearchType[] = ['all', 'people', 'jobs', 'orgs']
const MAX_QUERY = 80
const MAX_PAGE = 50

type SearchPage = { groups: Partial<Record<SearchHit['kind'], SearchHit[]>>; hasMore: boolean; partial: boolean }

export function createMobileSearch(deps: {
  page: (viewerId: string, query: string, tab: SearchTab, page: number) => Promise<SearchPage>
  /** Signed, cookie-free media address (lib/images/media-image-src.ts createMediaImageSrc). */
  sign: (path: string) => Promise<string>
}) {
  async function toResult(hit: SearchHit): Promise<MobileSearchResult> {
    const avatarUrl = hit.avatarPath ? await deps.sign(hit.avatarPath).catch(() => null) : null
    return {
      id: hit.id,
      slug: hit.kind === 'job' ? null : hit.slug,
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
      if (!TYPES.includes(type)) return mobileError(400, 'invalid_request', 'Choose people, jobs or organisations.')
      if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) return mobileError(400, 'invalid_request', 'That page of results isn’t available.')
      if (query.length > MAX_QUERY) return mobileError(400, 'invalid_request', 'Search with 80 characters or fewer.')
      if (!query) return mobileJson({ query, type, page, people: [], jobs: [], orgs: [], hasMore: false, partial: false })

      const tab: SearchTab = type
      const result = await deps.page(user.id, query, tab, type === 'all' ? 1 : page)
      const [people, jobs, orgs] = await Promise.all([
        type === 'all' || type === 'people' ? Promise.all((result.groups.person ?? []).map(toResult)) : [],
        type === 'all' || type === 'jobs' ? Promise.all((result.groups.job ?? []).map(toResult)) : [],
        type === 'all' || type === 'orgs' ? Promise.all((result.groups.org ?? []).map(toResult)) : [],
      ])
      return mobileJson({ query, type, page: type === 'all' ? 1 : page, people, jobs, orgs, hasMore: type !== 'all' && result.hasMore, partial: result.partial })
    },
  }
}
