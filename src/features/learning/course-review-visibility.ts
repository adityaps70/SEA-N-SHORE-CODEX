import type { PublicCourseReviews } from './course-rating-repository'

/** Which of these members a block stands between with the viewer (either direction). */
export type BlockedAmong = (viewerId: string, profileIds: string[]) => Promise<Set<string>>

/**
 * The owner's 24 Dec rule, as the app already applies it (mobile-api/learn.ts): a signed-in member never sees the
 * written review of someone a block stands between them and (either direction). The average and count stay as they
 * are. If the block lookup fails, only the viewer's own review is shown, so a blocked person's never is.
 * Signed-out visitors see every approved review, as before.
 */
export async function reviewsShownTo(data: PublicCourseReviews, viewerId: string | null, blockedAmong: BlockedAmong): Promise<PublicCourseReviews> {
  if (!viewerId || data.reviews.length === 0) return data
  const others = [...new Set(data.reviews.map((review) => review.reviewer.id).filter((id) => id !== viewerId))]
  if (!others.length) return data
  const blocked = await blockedAmong(viewerId, others).catch(() => null)
  const reviews = data.reviews.filter((review) =>
    review.reviewer.id === viewerId || (blocked !== null && !blocked.has(review.reviewer.id)))
  return { ...data, reviews }
}
