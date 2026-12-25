import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { FeedPost } from '@/features/feed/types'
import { documentStoragePaths, toMobilePost, toMobilePosts, type MobileVideoUrls } from './feed'

/** Batch 6: a post's PDF reaches the app as a signed URL, never the website's cookie-checked /api/feed-media route. */
const author = { id: '00000000-0000-4000-8000-000000000002', slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null }
const PDF = '00000000-0000-4000-8000-000000000002/00000000-0000-4000-8000-0000000000a1/00000000-0000-4000-8000-0000000000c3.pdf'
const document = { storagePath: PDF, mimeType: 'application/pdf', altText: null, signedUrl: `/api/feed-media/${PDF}`, fileName: 'Stability booklet.pdf' }

function post(overrides: Partial<FeedPost> = {}): FeedPost {
  return {
    id: '00000000-0000-4000-8000-0000000000a1', category: 'general' as FeedPost['category'], body: 'Notes', postType: 'standard',
    createdAt: '2026-12-10T08:00:00.000Z', updatedAt: '2026-12-10T08:00:00.000Z', author, media: null, mediaItems: [document], poll: null,
    reactionCount: 0, viewerReaction: null, likeCount: 0, viewerLiked: false, commentCount: 0, viewerSaved: false, viewerOwns: false, comments: [],
    ...overrides,
  } as FeedPost
}

function urls(signed = true) {
  return {
    videoUrl: () => null,
    posterUrls: vi.fn(async () => new Map<string, string>()),
    documentUrls: vi.fn(async (paths: string[]) => new Map(signed ? paths.map((path) => [path, `https://media.example/${path}?X-Amz-Signature=d`] as const) : [])),
  } satisfies MobileVideoUrls
}

describe('documents in the app (batch 6)', () => {
  it('signs each PDF once a page, reposted originals included, and never sends the cookie-checked route', async () => {
    const videos = urls()
    const original = post({ id: '00000000-0000-4000-8000-0000000000b2' })
    const repost = post({ mediaItems: [], repostOf: { id: original.id, category: original.category, body: '', postType: 'standard', createdAt: original.createdAt, updatedAt: original.updatedAt, author, media: null, mediaItems: [document], poll: null } })
    const [first, second] = await toMobilePosts([repost, original], videos)
    expect(second!.media).toEqual([{ id: null, kind: 'document', url: `https://media.example/${PDF}?X-Amz-Signature=d`, mimeType: 'application/pdf', altText: null, fileName: 'Stability booklet.pdf', posterUrl: null, pageCount: null }])
    expect(first!.repostOf!.media[0]!.url).toBe(`https://media.example/${PDF}?X-Amz-Signature=d`)
    expect(JSON.stringify([first, second])).not.toContain('/api/feed-media')
    expect(videos.documentUrls).toHaveBeenCalledTimes(1)
    expect(videos.documentUrls).toHaveBeenCalledWith([PDF])
  })

  it('leaves a document out when it cannot be signed, and signs nothing for a page without documents', async () => {
    const unsigned = urls(false)
    const [mobile] = await toMobilePosts([post({ mediaItems: [document, { storagePath: 'p/1.webp', mimeType: 'image/webp', altText: null, signedUrl: 'https://cdn.example/1.webp' }] })], unsigned)
    expect(mobile!.media.map((item) => item.kind)).toEqual(['image'])
    const none = urls()
    await toMobilePosts([post({ mediaItems: [] })], none)
    expect(none.documentUrls).not.toHaveBeenCalled()
  })

  it('lists only document paths, once each', () => {
    expect(documentStoragePaths([post(), post()])).toEqual([PDF])
    // Without the signing step (single-post helpers) a document keeps the website's URL as before.
    expect(toMobilePost(post()).media[0]!.url).toBe(`/api/feed-media/${PDF}`)
  })
})

describe('the PDF page count in the app (25 Dec)', () => {
  it('passes on the page count saved with the post, on documents only', async () => {
    const photo = { storagePath: 'p/1.webp', mimeType: 'image/webp', altText: null, signedUrl: 'https://cdn.example/1.webp', pageCount: 4 }
    const original = post({ id: '00000000-0000-4000-8000-0000000000b2', mediaItems: [{ ...document, pageCount: 12 }] })
    const repost = post({ mediaItems: [], repostOf: { id: original.id, category: original.category, body: '', postType: 'standard', createdAt: original.createdAt, updatedAt: original.updatedAt, author, media: null, mediaItems: [{ ...document, pageCount: 3 }], poll: null } })
    const [first, second, third] = await toMobilePosts([repost, original, post({ mediaItems: [photo] })], urls())
    expect(second!.media[0]).toMatchObject({ kind: 'document', pageCount: 12 })
    expect(first!.repostOf!.media[0]).toMatchObject({ kind: 'document', pageCount: 3 })
    // A photo never carries one, whatever the row says.
    expect(third!.media[0]).toMatchObject({ kind: 'image', pageCount: null })
  })

  it('sends null for a document saved without a page count (or with a broken one)', async () => {
    for (const pageCount of [undefined, null, 0, -1, Number.NaN]) {
      const [mobile] = await toMobilePosts([post({ mediaItems: [{ ...document, pageCount }] })], urls())
      expect(mobile!.media[0]!.pageCount).toBeNull()
    }
  })

  it('reads it with the post (the feed query already selects it): no extra lookup per post', () => {
    const repository = readFileSync('src/features/feed/repository.ts', 'utf8')
    expect(repository).toMatch(/'page_count', media\.page_count/)
    const feed = readFileSync('src/features/mobile-api/feed.ts', 'utf8')
    expect(feed).toMatch(/const pageCount = kind === 'document' && typeof item\.pageCount === 'number'/)
  })
})
