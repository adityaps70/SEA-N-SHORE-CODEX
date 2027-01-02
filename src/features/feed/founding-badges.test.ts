import { describe, expect, it, vi } from 'vitest'
import { applyFoundingBadges, feedPostAuthorIds, withFoundingBadges } from './founding-badges'
import type { FeedAuthor, FeedComment, FeedPost } from './types'

const author = (id: string): FeedAuthor => ({ id, slug: `m-${id}`, fullName: `Member ${id}`, avatarPath: null, headline: null, rank: null, currentCompany: null })
const comment = (id: string, authorId: string, replies: FeedComment[] = []): FeedComment => ({ id, body: 'x', createdAt: '2027-01-05T00:00:00Z', author: author(authorId), replies })
const post = (authorId: string, extra: Partial<FeedPost> = {}): FeedPost => ({
  id: `p-${authorId}`, category: 'general', body: 'x', postType: 'standard', createdAt: '2027-01-05T00:00:00Z', updatedAt: '2027-01-05T00:00:00Z',
  author: author(authorId), media: null, poll: null, likeCount: 0, viewerLiked: false, commentCount: 0, viewerSaved: false, comments: [], ...extra,
} as FeedPost)

describe('Founding Member badges on a feed page', () => {
  const page = [
    post('a', { comments: [comment('c1', 'b', [comment('c2', 'c')])] }),
    post('d', { repostOf: { ...post('e'), author: author('e') } as never }),
  ]

  it('looks up every author once: posts, reposted originals, comments and replies', () => {
    expect(feedPostAuthorIds(page).sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('marks only the holders, everywhere they appear', () => {
    const [first, second] = withFoundingBadges(page, new Set(['a', 'c', 'e']))
    expect(first!.author.foundingMember).toBe(true)
    expect(first!.comments[0]!.author.foundingMember).toBeUndefined()
    expect(first!.comments[0]!.replies![0]!.author.foundingMember).toBe(true)
    expect(second!.author.foundingMember).toBeUndefined()
    expect(second!.repostOf!.author.foundingMember).toBe(true)
  })

  it('leaves the page as it was when nobody holds it or the lookup fails', async () => {
    expect(withFoundingBadges(page, new Set())).toBe(page)
    await expect(applyFoundingBadges(page, vi.fn(async () => { throw new Error('down') }))).resolves.toBe(page)
    const none = vi.fn(async () => new Set<string>())
    await expect(applyFoundingBadges([], none)).resolves.toEqual([])
    expect(none).not.toHaveBeenCalled()
  })
})
