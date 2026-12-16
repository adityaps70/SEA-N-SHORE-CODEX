import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HelpVideoSlot } from '@/features/help/how-to-videos'

const { createMediaDownloadUrl, getMediaObject, slots } = vi.hoisted(() => ({
  createMediaDownloadUrl: vi.fn(),
  getMediaObject: vi.fn(),
  slots: { value: [] as HelpVideoSlot[] },
}))

vi.mock('@/lib/aws/storage', () => ({ createMediaDownloadUrl, getMediaObject }))
vi.mock('@/features/help/how-to-videos', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/help/how-to-videos')>()
  return {
    ...actual,
    get HELP_VIDEO_SLOTS() {
      return slots.value
    },
  }
})

const configured: HelpVideoSlot = {
  slug: 'create-your-profile',
  title: 'Create your profile',
  description: 'Sign up, confirm your email and fill in your Maritime Passport.',
  length: '2:45',
  videoKey: 'help-videos/create-your-profile.mp4',
  posterKey: 'help-videos/create-your-profile.webp',
  captionsKey: 'help-videos/create-your-profile.vtt',
  faqIds: [],
  showsTrialOrPayment: false,
}

const unconfigured: HelpVideoSlot = { ...configured, slug: 'tutorial-2', title: '[placeholder] Title', videoKey: '' }

async function get(slug: string, asset: string) {
  const { GET } = await import('./route')
  return GET(new Request(`https://seaandshore.example/api/help-videos/${slug}/${asset}`), { params: Promise.resolve({ slug, asset }) })
}

describe('GET /api/help-videos/[slug]/[asset]', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    slots.value = [configured, unconfigured]
    createMediaDownloadUrl.mockResolvedValue('https://media.s3.example/signed')
    getMediaObject.mockResolvedValue({ body: new TextEncoder().encode('﻿WEBVTT\n\n00:00.000 --> 00:02.000\nHello'), contentType: 'text/vtt', contentLength: 40 })
  })

  it('redirects a configured video to a signed, hour-stable MP4 link', async () => {
    const response = await get('create-your-profile', 'video')
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('https://media.s3.example/signed')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(createMediaDownloadUrl).toHaveBeenCalledWith({
      key: 'help-videos/create-your-profile.mp4',
      contentType: 'video/mp4',
      contentDisposition: 'inline',
      cacheWindow: true,
    })
  })

  it('redirects the poster with its image type', async () => {
    const response = await get('create-your-profile', 'poster')
    expect(response.status).toBe(302)
    expect(createMediaDownloadUrl).toHaveBeenCalledWith(expect.objectContaining({ key: 'help-videos/create-your-profile.webp', contentType: 'image/webp' }))
  })

  it('serves captions from this site as WebVTT', async () => {
    const response = await get('create-your-profile', 'captions')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/vtt; charset=utf-8')
    expect(await response.text()).toMatch(/^WEBVTT/)
    expect(getMediaObject).toHaveBeenCalledWith({ key: 'help-videos/create-your-profile.vtt', maxBytes: 2 * 1024 * 1024 })
  })

  it('refuses a captions file that is not WebVTT', async () => {
    getMediaObject.mockResolvedValueOnce({ body: new TextEncoder().encode('<html>'), contentType: 'text/html', contentLength: 6 })
    expect((await get('create-your-profile', 'captions')).status).toBe(404)
  })

  it('answers 404 without touching S3 for an unconfigured slot, an unknown slug or asset, or a missing poster or captions', async () => {
    slots.value = [configured, unconfigured, { ...configured, slug: 'no-extras', videoKey: 'help-videos/no-extras.mp4', posterKey: '', captionsKey: '' }]
    for (const [slug, asset] of [
      ['tutorial-2', 'video'],
      ['nope', 'video'],
      ['create-your-profile', 'download'],
      ['../profiles', 'video'],
      ['no-extras', 'poster'],
      ['no-extras', 'captions'],
    ] as const) {
      const response = await get(slug, asset)
      expect(response.status, `${slug}/${asset}`).toBe(404)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
    }
    expect(createMediaDownloadUrl).not.toHaveBeenCalled()
    expect(getMediaObject).not.toHaveBeenCalled()
  })

  it('answers 404 when signing fails (for example, no media bucket configured)', async () => {
    createMediaDownloadUrl.mockRejectedValueOnce(new Error('aws_media_bucket_missing'))
    expect((await get('create-your-profile', 'video')).status).toBe(404)
  })
})
