/**
 * "Send to a connection" (feed post share): who may be offered as a recipient and how each is described. Shared by
 * the website's share action (share-actions.ts) and the app (features/mobile-api/share.ts).
 */
export type ShareRecipient = {
  id: string
  slug: string
  fullName: string
  avatarUrl: string | null
  detail: string
}

/** At most this many matching connections are offered at once. */
export const SHARE_RECIPIENT_LIMIT = 20

export function shareRecipientDetail(profile: { rank: string | null; currentCompany: string | null; headline: string | null }) {
  return [profile.rank, profile.currentCompany].filter(Boolean).join(' · ') || profile.headline || 'Maritime professional'
}

export function toShareRecipient(profile: {
  id: string
  slug: string
  fullName: string
  avatarUrl?: string | null
  rank: string | null
  currentCompany: string | null
  headline: string | null
}): ShareRecipient {
  return { id: profile.id, slug: profile.slug, fullName: profile.fullName, avatarUrl: profile.avatarUrl ?? null, detail: shareRecipientDetail(profile) }
}
