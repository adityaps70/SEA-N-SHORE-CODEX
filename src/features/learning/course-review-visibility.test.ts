import { describe, expect, it, vi } from 'vitest'
import type { PublicCourseReviews } from './course-rating-repository'
import { reviewsShownTo } from './course-review-visibility'

const VIEWER = '00000000-0000-4000-8000-000000000001'
const BLOCKED = '00000000-0000-4000-8000-000000000002'
const OTHER = '00000000-0000-4000-8000-000000000003'

function review(id: string, reviewerId: string) {
  return { id, rating: 4, body: `Review ${id}`, reviewedAt: '2026-12-01T00:00:00.000Z', reviewer: { id: reviewerId, slug: null, name: 'Member' }, reply: null }
}

function data(): PublicCourseReviews {
  return { averageRating: 4.2, reviewCount: 9, reviews: [review('r1', BLOCKED), review('r2', OTHER), review('r3', VIEWER)] } as unknown as PublicCourseReviews
}

describe('reviewsShownTo (website course page)', () => {
  it('hides the whole review of a blocked person and keeps the average and count', async () => {
    const blockedAmong = vi.fn(async () => new Set([BLOCKED]))
    const shown = await reviewsShownTo(data(), VIEWER, blockedAmong)
    expect(shown.reviews.map((r) => r.id)).toEqual(['r2', 'r3'])
    expect(shown.averageRating).toBe(4.2)
    expect(shown.reviewCount).toBe(9)
    expect(blockedAmong).toHaveBeenCalledWith(VIEWER, [BLOCKED, OTHER])
  })

  it('shows signed-out visitors every review without a lookup', async () => {
    const blockedAmong = vi.fn(async () => new Set([BLOCKED]))
    expect((await reviewsShownTo(data(), null, blockedAmong)).reviews).toHaveLength(3)
    expect(blockedAmong).not.toHaveBeenCalled()
  })

  it('shows only the viewer\'s own review when the lookup fails', async () => {
    const shown = await reviewsShownTo(data(), VIEWER, async () => { throw new Error('down') })
    expect(shown.reviews.map((r) => r.id)).toEqual(['r3'])
    expect(shown.reviewCount).toBe(9)
  })

  it('skips the lookup when the only review is the viewer\'s own', async () => {
    const blockedAmong = vi.fn(async () => new Set<string>())
    const own = { averageRating: 5, reviewCount: 1, reviews: [review('r3', VIEWER)] } as unknown as PublicCourseReviews
    expect((await reviewsShownTo(own, VIEWER, blockedAmong)).reviews).toHaveLength(1)
    expect(blockedAmong).not.toHaveBeenCalled()
  })
})
