import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { SEARCH_KINDS, type SearchKind } from '@/features/search/search-weights'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1, batch 5): the member's recent searches for the empty search box, as the website keeps them
 * (features/search/search-log.ts: committed searches in public.search_queries, kept 90 days; Clear all hides them from
 * the list). The website's own versions (features/search/search-actions.ts) are server actions that find the member
 * from the cookie session; these take the bearer member's id.
 *
 * GET    /search/recent   { searches: string[] }  the latest 8, newest first; none while the search ranking switch is
 *                         off for the member (the website's rule) or when the list can't be read (best effort)
 * DELETE /search/recent   { cleared: true }  Clear all
 * POST   /search/recent { query, resultCount, clickedKind? }   { recorded }
 *        A committed search: the member pressed Search, tapped "See all results" or opened a result (never each
 *        keystroke). clickedKind is the kind of result opened (person, org, community, job, course, event, post).
 *        Best effort, as on the website: a lost log line never fails the search (recorded false).
 */
const recordBody = z.object({
  query: z.string().max(80).refine((value) => value.trim().length > 0),
  resultCount: z.number().int().min(0).max(1_000_000),
  clickedKind: z.enum(SEARCH_KINDS).nullable().optional(),
}).strict()

export function createMobileRecentSearches(deps: {
  /** The website's search ranking switch for this member (features/ranking/switches.ts, area 'search'). */
  searchEnabled: (profileId: string) => Promise<boolean>
  recent: (viewerId: string) => Promise<string[]>
  clear: (viewerId: string) => Promise<void>
  record: (viewerId: string, query: string, entry: { resultCount: number; clickedKind: SearchKind | null }) => Promise<void>
}) {
  return {
    /** GET /api/mobile/v1/search/recent */
    async list(user: AwsVerifiedUser) {
      try {
        if (!await deps.searchEnabled(user.id)) return mobileJson({ searches: [] })
        return mobileJson({ searches: await deps.recent(user.id) })
      } catch {
        return mobileJson({ searches: [] })
      }
    },

    /** DELETE /api/mobile/v1/search/recent */
    async clear(user: AwsVerifiedUser) {
      await deps.clear(user.id)
      return mobileJson({ cleared: true })
    },

    /** POST /api/mobile/v1/search/recent */
    async record(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = recordBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Send the search (up to 80 characters) and its result count.')
      try {
        await deps.record(user.id, parsed.data.query, { resultCount: parsed.data.resultCount, clickedKind: parsed.data.clickedKind ?? null })
        return mobileJson({ recorded: true })
      } catch {
        return mobileJson({ recorded: false })
      }
    },
  }
}
