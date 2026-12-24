import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({
  mediaObjectExists: vi.fn<(key: string) => Promise<boolean>>(async () => true),
  createMediaDownloadUrl: vi.fn(async (input: { key: string }) => `https://bucket.example/${input.key}?X-Amz-Signature=p`),
}))
const cdn = vi.hoisted(() => ({ cdnFileUrl: vi.fn<(key: string, type: string) => string | null>(() => '/m/f/abc/file.mp4?Signature=s') }))
vi.mock('@/lib/aws/storage', () => storage)
vi.mock('@/lib/media-cdn/media-cdn', () => cdn)

const { mobileVideoUrls, postDocumentUrl, videoPosterUrl } = await import('./video-urls')

const VIDEO = '00000000-0000-4000-8000-000000000002/00000000-0000-4000-8000-0000000000a1/00000000-0000-4000-8000-0000000000c3.mp4'
const POSTER = VIDEO.replace('.mp4', '.poster.jpg')

describe('mobile video URLs', () => {
  beforeEach(() => vi.clearAllMocks())

  it('plays a video from its signed media-CDN copy', () => {
    expect(mobileVideoUrls.videoUrl(VIDEO, 'video/mp4')).toBe('/m/f/abc/file.mp4?Signature=s')
    expect(cdn.cdnFileUrl).toHaveBeenCalledWith(VIDEO, 'video/mp4')
    cdn.cdnFileUrl.mockReturnValueOnce(null)
    expect(mobileVideoUrls.videoUrl(VIDEO, 'video/mp4')).toBeNull()
  })

  it('signs the poster stored next to the video, as the website’s player shows it', async () => {
    expect(await videoPosterUrl(VIDEO)).toBe(`https://bucket.example/${POSTER}?X-Amz-Signature=p`)
    expect(storage.mediaObjectExists).toHaveBeenCalledWith(POSTER)
    expect(storage.createMediaDownloadUrl).toHaveBeenCalledWith({ key: POSTER, contentType: 'image/jpeg', contentDisposition: 'inline', cacheWindow: true })
  })

  it('has no poster when none was stored, the check fails, or the path is not a post video', async () => {
    storage.mediaObjectExists.mockResolvedValueOnce(false)
    expect(await videoPosterUrl(VIDEO)).toBeNull()
    storage.mediaObjectExists.mockRejectedValueOnce(new Error('throttled'))
    expect(await videoPosterUrl(VIDEO)).toBeNull()
    expect(await videoPosterUrl('profiles/a/photo.webp')).toBeNull()
    expect(storage.createMediaDownloadUrl).not.toHaveBeenCalled()
  })

  it('maps only the videos that have a poster', async () => {
    storage.mediaObjectExists.mockImplementation(async (key: string) => key === POSTER)
    const other = VIDEO.replace('c3.mp4', 'c4.mp4')
    const posters = await mobileVideoUrls.posterUrls([VIDEO, other])
    expect([...posters.keys()]).toEqual([VIDEO])
  })
})

describe('mobile document URLs (batch 6)', () => {
  beforeEach(() => vi.clearAllMocks())
  const PDF = VIDEO.replace('.mp4', '.pdf')

  it('signs a post’s PDF inline, hour-stable like the posters', async () => {
    expect(await postDocumentUrl(PDF)).toBe(`https://bucket.example/${PDF}?X-Amz-Signature=p`)
    expect(storage.createMediaDownloadUrl).toHaveBeenCalledWith({ key: PDF, contentType: 'application/pdf', contentDisposition: 'inline', cacheWindow: true })
    expect(await mobileVideoUrls.documentUrls!([PDF])).toEqual(new Map([[PDF, `https://bucket.example/${PDF}?X-Amz-Signature=p`]]))
  })

  it('signs nothing but PDFs, and leaves out one it cannot sign', async () => {
    expect(await postDocumentUrl(VIDEO)).toBeNull()
    storage.createMediaDownloadUrl.mockRejectedValueOnce(new Error('no bucket'))
    expect(await mobileVideoUrls.documentUrls!([PDF])).toEqual(new Map())
  })
})
