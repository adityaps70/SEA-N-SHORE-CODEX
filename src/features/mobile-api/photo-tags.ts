import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { PhotoTagCandidatesResult, RemovePhotoTagResult } from '@/features/feed/photo-tag-candidates'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1), batch 6: tagging people in a post's photos, with the website's own code
 * (features/feed/photo-tag-candidates.ts, behind the website's "Tag people" dialog and its "Remove my tag" button).
 *
 * GET /posts/photo-tag-candidates?q=<text>   who the member can tag: their accepted connections first (up to 12),
 *     then other members from the website's people search (up to 8); blocks and privacy as on the website
 *     → 200 { candidates: [{ id, slug, fullName, avatarUrl, detail, connected }] }
 *     The app sends the chosen ids as `taggedProfileIds` on each photo when it posts (create-post.ts); the website's
 *     post service keeps only people the member may tag, on photos only, and notifies them.
 * DELETE /posts/:id/photo-tags/:mediaId[?profileId=<id>]   removes a tag: the member's own (no profileId), or, for the
 *     post's author, anyone's in their photo → 200 { removed: true }
 *
 * Errors: 400 invalid_request (a search over 80 characters), 404 not_found (ids that aren't ids), 403 not_permitted
 * (not the tagged person or the post's author, or no such tag: the website's words), 503 temporarily_unavailable.
 * Never 401 for these: the app signs out on 401.
 */
export type MobilePhotoTagsDependencies = {
  searchFor: (user: AwsVerifiedUser) => (query: string) => Promise<PhotoTagCandidatesResult>
  removeTag: (actorId: string, input: { postId: string; mediaId: string; profileId?: string }) => Promise<RemovePhotoTagResult>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TAG_NOT_FOUND = 'This tag could not be found.'
const SEARCH_TOO_LONG = 'Search with 80 characters or fewer.'

export function createMobilePhotoTags(deps: MobilePhotoTagsDependencies) {
  return {
    /** GET /api/mobile/v1/posts/photo-tag-candidates */
    async candidates(user: AwsVerifiedUser, request: Request) {
      const query = new URL(request.url).searchParams.get('q') ?? ''
      const result = await deps.searchFor(user)(query)
      if (!result.ok) {
        return result.error === SEARCH_TOO_LONG
          ? mobileError(400, 'invalid_request', result.error)
          : mobileError(503, 'temporarily_unavailable', result.error)
      }
      return mobileJson({
        candidates: result.candidates.map((candidate) => ({
          id: candidate.id,
          slug: candidate.slug,
          fullName: candidate.fullName,
          avatarUrl: candidate.avatarUrl,
          detail: candidate.detail,
          connected: candidate.connected,
        })),
      })
    },

    /** DELETE /api/mobile/v1/posts/:id/photo-tags/:mediaId */
    async remove(user: AwsVerifiedUser, postId: string, mediaId: string, request: Request) {
      const profileId = new URL(request.url).searchParams.get('profileId')
      if (!UUID.test(postId) || !UUID.test(mediaId) || (profileId !== null && !UUID.test(profileId))) {
        return mobileError(404, 'not_found', TAG_NOT_FOUND)
      }
      const result = await deps.removeTag(user.id, { postId, mediaId, ...(profileId ? { profileId } : {}) })
      if (!result.ok) {
        return result.error === 'You can only remove your own tag.'
          ? mobileError(403, 'not_permitted', result.error)
          : mobileError(503, 'temporarily_unavailable', result.error)
      }
      return mobileJson({ removed: true })
    },
  }
}
