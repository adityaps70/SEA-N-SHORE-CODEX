import { removePhotoTagFor, searchPhotoTagCandidatesWith } from '@/features/feed/photo-tag-candidates'
import { getNetworkHubFor } from '@/features/network/queries'
import { profileQueriesFor } from '@/features/profiles/aws-queries'
import { createMobilePhotoTags } from './photo-tags'

/**
 * Mobile app (API v1): the website's photo tagging for the member behind the bearer token: their connections and
 * people search (getNetworkHubFor and profileQueriesFor, never the cookie-bound versions), and the website's removal.
 */
export const mobilePhotoTags = createMobilePhotoTags({
  searchFor: (user) => (query) => searchPhotoTagCandidatesWith({
    connections: (search) => getNetworkHubFor(user, 'connections', search),
    networkProfiles: (limit, search) => profileQueriesFor(user).getAwsNetworkProfiles(limit, search),
  }, query),
  removeTag: (actorId, input) => removePhotoTagFor(actorId, input),
})
