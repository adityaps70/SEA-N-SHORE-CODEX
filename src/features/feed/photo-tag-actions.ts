'use server'

import { revalidatePath } from 'next/cache'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { getNetworkHub } from '@/features/network/queries'
import { getAwsNetworkProfiles } from '@/features/profiles/aws-queries'
import {
  removePhotoTagFor,
  removePhotoTagSchema,
  searchPhotoTagCandidatesWith,
  type PhotoTagCandidatesResult,
  type RemovePhotoTagResult,
} from './photo-tag-candidates'

export type { PhotoTagCandidate, PhotoTagCandidatesResult, RemovePhotoTagResult } from './photo-tag-candidates'

/**
 * People the signed-in member can tag in a photo: accepted connections first, then other
 * members matching the search. Blocked pairs are dropped again server-side when the post
 * is created (`insertPhotoTags`).
 */
export async function searchPhotoTagCandidates(query: string): Promise<PhotoTagCandidatesResult> {
  return searchPhotoTagCandidatesWith({
    connections: (search) => getNetworkHub('connections', search),
    networkProfiles: (limit, search) => getAwsNetworkProfiles(limit, search),
  }, query)
}

/**
 * Removes a photo tag. The repository only deletes when the signed-in member is the tagged
 * person or the post's author, so a member cannot untag anyone else.
 */
export async function removeMyPhotoTag(input: { postId: string; mediaId: string; profileId?: string }): Promise<RemovePhotoTagResult> {
  const parsed = removePhotoTagSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'This tag could not be found.' }

  const user = await requireAwsUser()
  const result = await removePhotoTagFor(user.id, parsed.data)
  if (!result.ok) return result

  revalidatePath('/home')
  revalidatePath('/posts/[id]', 'page')
  revalidatePath('/people/[slug]', 'page')
  return { ok: true }
}
