import { describe, expect, it, vi } from 'vitest'
import { allPostsMediaKind, createAllPostsMediaSigner } from './media'
import type { AllPostsMediaItem } from './repository'

vi.mock('@/lib/aws/storage', () => ({ createMediaDownloadUrl: vi.fn() }))
vi.mock('@/lib/media-cdn/media-cdn', () => ({ cdnFileUrl: vi.fn(), cdnImageSrc: vi.fn() }))
vi.mock('@/features/mobile-api/video-urls', () => ({ videoPosterUrl: vi.fn() }))

const item = (id: string, storagePath: string, mimeType: string, extra: Partial<AllPostsMediaItem> = {}): AllPostsMediaItem => ({
  id, storagePath, mimeType, altText: null, fileName: null, pageCount: null, ...extra,
})

function signer(overrides: Partial<Parameters<typeof createAllPostsMediaSigner>[0]> = {}) {
  const deps = {
    imageThumbnail: vi.fn((path: string) => `/m/i/${path}/768.webp?sig`),
    videoFile: vi.fn((path: string) => `/m/f/${path}/file.mp4?sig`),
    original: vi.fn(async (path: string) => `https://media.placeholder.example/${path}?sig`),
    poster: vi.fn(async (path: string) => `https://media.placeholder.example/${path}.poster.jpg?sig`),
    ...overrides,
  }
  return { sign: createAllPostsMediaSigner(deps), deps }
}

describe('Admin › All posts media links', () => {
  it('photos: the CDN thumbnail, and the original to open full size', async () => {
    const { sign, deps } = signer()
    const views = await sign([item('a', 'p/photo.jpg', 'image/jpeg', { altText: 'Placeholder alt' })])
    expect(views.get('a')).toEqual({ kind: 'image', id: 'a', thumbnailUrl: '/m/i/p/photo.jpg/768.webp?sig', fullUrl: 'https://media.placeholder.example/p/photo.jpg?sig', altText: 'Placeholder alt' })
    expect(deps.original).toHaveBeenCalledWith('p/photo.jpg', 'image/jpeg')
  })

  it('photos without the CDN use the signed original for both', async () => {
    const { sign } = signer({ imageThumbnail: vi.fn(() => null) })
    expect((await sign([item('a', 'p/photo.png', 'image/png')])).get('a')).toMatchObject({ thumbnailUrl: 'https://media.placeholder.example/p/photo.png?sig', fullUrl: 'https://media.placeholder.example/p/photo.png?sig' })
  })

  it('videos: the CDN copy and the poster; the signed original when the CDN cannot sign it; no poster is fine', async () => {
    const { sign, deps } = signer()
    expect((await sign([item('v', 'p/video.mp4', 'video/mp4')])).get('v')).toEqual({
      kind: 'video', id: 'v', url: '/m/f/p/video.mp4/file.mp4?sig', posterUrl: 'https://media.placeholder.example/p/video.mp4.poster.jpg?sig', mimeType: 'video/mp4',
    })
    expect(deps.original).not.toHaveBeenCalled()

    const fallback = signer({ videoFile: vi.fn(() => null), poster: vi.fn(async () => { throw new Error('s3_unavailable') }) })
    expect((await fallback.sign([item('v', 'p/video.webm', 'video/webm')])).get('v')).toMatchObject({ url: 'https://media.placeholder.example/p/video.webm?sig', posterUrl: null })
  })

  it('documents: name, type, pages and a signed link; a link that cannot be made shows as unavailable', async () => {
    const { sign } = signer()
    expect((await sign([item('d', 'p/doc.pdf', 'application/pdf', { fileName: 'Placeholder.pdf', pageCount: 2 })])).get('d')).toEqual({
      kind: 'document', id: 'd', url: 'https://media.placeholder.example/p/doc.pdf?sig', fileName: 'Placeholder.pdf', mimeType: 'application/pdf', pageCount: 2,
    })
    const broken = signer({ original: vi.fn(async () => { throw new Error('no_bucket') }) })
    expect((await broken.sign([item('d', 'p/doc.pdf', 'application/pdf')])).get('d')).toMatchObject({ url: null })
  })

  it('knows each kind', () => {
    expect(allPostsMediaKind('image/webp')).toBe('image')
    expect(allPostsMediaKind('video/mp4')).toBe('video')
    expect(allPostsMediaKind('application/pdf')).toBe('document')
  })
})
