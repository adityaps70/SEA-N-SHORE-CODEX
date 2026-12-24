import { z } from 'zod'
import { feedRepository } from './repository'

/**
 * Tagging people in a post's photos (round 9B), moved unchanged from the website's server actions in
 * ./photo-tag-actions.ts, which now call these with the cookie session's member. The mobile API calls them for the
 * member behind the bearer token. Who can be tagged is checked again when the post is created (insertPhotoTags).
 */

/** A member the composer may tag in a photo (round 9B). */
export type PhotoTagCandidate = {
  id: string
  slug: string
  fullName: string
  avatarUrl: string | null
  detail: string
  /** True for the member's accepted connections, which are listed first. */
  connected: boolean
}

export type PhotoTagCandidatesResult =
  | { ok: true; candidates: PhotoTagCandidate[] }
  | { ok: false; error: string }

export type RemovePhotoTagResult =
  | { ok: true }
  | { ok: false; error: string }

const CONNECTION_LIMIT = 12
const OTHER_MEMBER_LIMIT = 8
const CANDIDATES_ERROR = 'We could not load people to tag. Check your internet connection and try again.'
export const REMOVE_PHOTO_TAG_ERROR = 'You can only remove your own tag.'

const candidateSearchSchema = z.object({ query: z.string().trim().max(80).default('') })

export const removePhotoTagSchema = z.object({
  postId: z.string().uuid(),
  mediaId: z.string().uuid(),
  /** Defaults to the signed-in member; the post author may name any tagged member. */
  profileId: z.string().uuid().optional(),
})

function candidateDetail(profile: { rank: string | null; currentCompany: string | null; headline: string | null }) {
  return [profile.rank, profile.currentCompany].filter(Boolean).join(' · ') || profile.headline || 'Maritime professional'
}

type CandidateProfile = {
  id: string
  slug: string
  fullName: string
  avatarUrl?: string | null
  rank: string | null
  currentCompany: string | null
  headline: string | null
}

function toCandidate(profile: CandidateProfile, connected: boolean): PhotoTagCandidate {
  return {
    id: profile.id,
    slug: profile.slug,
    fullName: profile.fullName,
    avatarUrl: profile.avatarUrl ?? null,
    detail: candidateDetail(profile),
    connected,
  }
}

/** The signed-in member's people searches: their accepted connections, and the website's member search. */
export type PhotoTagCandidateSources = {
  connections: (query: string) => Promise<{ profiles: CandidateProfile[] }>
  networkProfiles: (limit: number, query: string) => Promise<CandidateProfile[]>
}

/**
 * People the signed-in member can tag in a photo: accepted connections first, then other
 * members matching the search. Blocked pairs are dropped again server-side when the post
 * is created (`insertPhotoTags`).
 */
export async function searchPhotoTagCandidatesWith(sources: PhotoTagCandidateSources, query: string): Promise<PhotoTagCandidatesResult> {
  const parsed = candidateSearchSchema.safeParse({ query })
  if (!parsed.success) return { ok: false, error: 'Search with 80 characters or fewer.' }
  try {
    const [hub, others] = await Promise.all([
      sources.connections(parsed.data.query),
      sources.networkProfiles(OTHER_MEMBER_LIMIT, parsed.data.query).catch(() => []),
    ])
    const candidates = hub.profiles.slice(0, CONNECTION_LIMIT).map((profile) => toCandidate(profile, true))
    const seen = new Set(candidates.map((candidate) => candidate.id))
    for (const profile of others) {
      if (seen.has(profile.id)) continue
      seen.add(profile.id)
      candidates.push(toCandidate(profile, false))
    }
    return { ok: true, candidates }
  } catch {
    return { ok: false, error: CANDIDATES_ERROR }
  }
}

/**
 * Removes a photo tag for a member known by id. The repository only deletes when that member is the tagged person or
 * the post's author, so a member cannot untag anyone else.
 */
export async function removePhotoTagFor(
  actorId: string,
  input: z.infer<typeof removePhotoTagSchema>,
): Promise<RemovePhotoTagResult> {
  const profileId = input.profileId ?? actorId
  try {
    const removed = await feedRepository.deletePhotoTag(actorId, input.postId, input.mediaId, profileId)
    if (!removed) return { ok: false, error: REMOVE_PHOTO_TAG_ERROR }
  } catch {
    return { ok: false, error: 'We could not remove this tag. Please try again.' }
  }
  return { ok: true }
}
