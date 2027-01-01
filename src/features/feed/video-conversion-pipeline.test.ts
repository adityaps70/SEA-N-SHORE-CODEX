// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * iPhone videos in the feed: the MediaConvert job (HDR to SDR, rotation, 3-minute cut, one MP4 next to the upload),
 * the MP4 length check, signing refused at the daily and monthly limits, the post storing the MP4 path and queueing the
 * conversion, the app's `videoStatus`, and the 80% email's wording. Placeholder data only.
 */
const storage = vi.hoisted(() => ({
  createMediaUploadUrl: vi.fn(async () => 'https://upload.example.test/signed'),
  deleteMediaObject: vi.fn(),
}))
const pending = vi.hoisted(() => ({
  createPendingPostMediaUpload: vi.fn(async (input: { profileId: string; postId: string; mimeType: string; size: number }) => ({
    uploadUrl: 'https://upload.example.test/signed',
    storagePath: `${input.profileId}/${input.postId}/99999999-9999-4999-8999-999999999999.${input.mimeType === 'video/quicktime' ? 'mov' : 'mp4'}`,
    mimeType: input.mimeType,
    size: input.size,
  })),
  removeFeedImage: vi.fn(),
  resolveFeedMediaUrls: vi.fn(async () => new Map()),
}))
vi.mock('@/lib/aws/storage', () => storage)
vi.mock('./media', () => pending)
vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))
vi.mock('./service', () => ({ assertPendingMediaDiscardableWithAurora: vi.fn() }))

import { buildFeedVideoJob, checkConvertedFeedVideo, feedVideoOutputFrame, mp4DurationSeconds } from './video-conversion-job'
import { createPostMediaUploadsFor } from './media-uploads'
import { FEED_VIDEO_DAILY_LIMIT_MESSAGE, FEED_VIDEO_MONTHLY_CAP_MESSAGE } from './video-conversions'
import { renderFeedVideoCapEmail } from './video-conversion-worker'
import {
  FEED_VIDEO_FAILED_AUTHOR_MESSAGE,
  FEED_VIDEO_PREPARING_MESSAGE,
  feedVideoConversionFromUrl,
  withFeedVideoConversion,
} from './media-policy'

const profileId = '11111111-1111-4111-8111-111111111111'
const postId = '22222222-2222-4222-8222-222222222222'

function box(type: string, content: Uint8Array) {
  const out = new Uint8Array(8 + content.length)
  new DataView(out.buffer).setUint32(0, out.length)
  out.set([...type].map((c) => c.charCodeAt(0)), 4)
  out.set(content, 8)
  return out
}

function mvhd(version: 0 | 1, timescale: number, duration: number) {
  const body = new Uint8Array(version === 1 ? 112 : 100)
  const view = new DataView(body.buffer)
  body[0] = version
  if (version === 1) {
    view.setUint32(20, timescale)
    view.setUint32(24, Math.floor(duration / 2 ** 32))
    view.setUint32(28, duration % 2 ** 32)
  } else {
    view.setUint32(12, timescale)
    view.setUint32(16, duration)
  }
  return box('mvhd', body)
}

function mp4(seconds: number, version: 0 | 1 = 0) {
  const ftyp = box('ftyp', new Uint8Array([...'isom'].map((c) => c.charCodeAt(0)).concat([0, 0, 2, 0])))
  const moov = box('moov', mvhd(version, 600, Math.round(seconds * 600)))
  return new Uint8Array([...ftyp, ...moov])
}

beforeEach(() => vi.clearAllMocks())

describe('the iPhone video MediaConvert job', () => {
  const job = buildFeedVideoJob({
    bucket: 'placeholder-bucket',
    sourcePath: `${profileId}/${postId}/a.mov`,
    outputPath: `${profileId}/${postId}/a.mp4`,
    roleArn: 'arn:aws:iam::123456789012:role/placeholder',
    withAudio: true,
    display: { width: 1080, height: 1920 },
  })
  const output = job.Settings.OutputGroups[0]!.Outputs[0]!

  it('turns HDR and Dolby Vision into SDR with tone mapping, and follows the phone’s rotation', () => {
    expect(job.Settings.Inputs[0]!.VideoSelector).toEqual({ Rotate: 'AUTO', ColorSpace: 'FOLLOW' })
    expect(output.VideoDescription.VideoPreprocessors.ColorCorrector).toEqual({ ColorSpaceConversion: 'FORCE_709', HdrToSdrToneMapper: 'PRESERVE_DETAILS' })
  })

  it('makes one H.264 MP4 next to the upload, with the course pipeline’s quality settings, cut at 3 minutes', () => {
    expect(job.Settings.Inputs[0]!.InputClippings).toEqual([{ EndTimecode: '00:03:00:00' }])
    expect(job.Settings.OutputGroups).toHaveLength(1)
    expect(job.Settings.OutputGroups[0]!.OutputGroupSettings.FileGroupSettings.Destination).toBe(`s3://placeholder-bucket/${profileId}/${postId}/a`)
    expect(output.ContainerSettings).toEqual({ Container: 'MP4', Mp4Settings: { MoovPlacement: 'PROGRESSIVE_DOWNLOAD' } })
    expect(output.VideoDescription.CodecSettings.H264Settings).toMatchObject({ RateControlMode: 'QVBR', QvbrSettings: { QvbrQualityLevel: 7 }, QualityTuningLevel: 'SINGLE_PASS', FramerateNumerator: 30 })
    expect(output.AudioDescriptions?.[0]?.CodecSettings.AacSettings.Bitrate).toBe(128_000)
  })

  it('keeps portrait videos portrait at 720p and never enlarges', () => {
    expect([output.VideoDescription.Width, output.VideoDescription.Height]).toEqual([720, 1280])
    expect(feedVideoOutputFrame({ width: 3840, height: 2160 })).toMatchObject({ Width: 1280, Height: 720 })
    expect(feedVideoOutputFrame({ width: 640, height: 480 })).toMatchObject({ Width: 640, Height: 480 })
    expect(feedVideoOutputFrame(null)).toEqual({ Width: 1280, Height: 720, ScalingBehavior: 'FIT_NO_UPSCALE' })
  })

  it('leaves audio out for the retry of a silent video', () => {
    const silent = buildFeedVideoJob({ bucket: 'b', sourcePath: 'p/q/a.mov', outputPath: 'p/q/a.mp4', roleArn: 'r', withAudio: false, display: null })
    expect(silent.Settings.Inputs[0]).not.toHaveProperty('AudioSelectors')
    expect(silent.Settings.OutputGroups[0]!.Outputs[0]).not.toHaveProperty('AudioDescriptions')
  })
})

describe('the converted video check', () => {
  it('reads the playing length from the MP4 header (both header versions) and refuses what is not an MP4', () => {
    expect(mp4DurationSeconds(mp4(42.5))).toBeCloseTo(42.5)
    expect(mp4DurationSeconds(mp4(170, 1))).toBeCloseTo(170)
    expect(mp4DurationSeconds(new Uint8Array([1, 2, 3]))).toBeNull()
    expect(mp4DurationSeconds(box('ftyp', new Uint8Array(8)))).toBeNull()
  })

  it('passes only an MP4 that exists and is as long as reported and as the device read', async () => {
    const deps = (seconds: number, size: number | null = 10_000) => ({ head: vi.fn(async () => ({ contentLength: size })), readPrefix: vi.fn(async () => mp4(seconds)) })
    expect(await checkConvertedFeedVideo(deps(60), { outputPath: 'x.mp4', reportedMs: 60_100, expectedSeconds: 60.4 })).toEqual({ ok: true, seconds: 60 })
    expect(await checkConvertedFeedVideo(deps(60, 0), { outputPath: 'x.mp4', reportedMs: 60_000, expectedSeconds: 60 })).toEqual({ ok: false, code: 'output_missing' })
    expect(await checkConvertedFeedVideo(deps(30), { outputPath: 'x.mp4', reportedMs: 60_000, expectedSeconds: 60 })).toEqual({ ok: false, code: 'duration_mismatch' })
    expect(await checkConvertedFeedVideo(deps(30), { outputPath: 'x.mp4', reportedMs: 30_000, expectedSeconds: 60 })).toEqual({ ok: false, code: 'duration_mismatch' })
    // A video the device read as a little over 3 minutes was cut at 3 minutes.
    expect(await checkConvertedFeedVideo(deps(180), { outputPath: 'x.mp4', reportedMs: 180_000, expectedSeconds: 180.4 })).toEqual({ ok: true, seconds: 180 })
    expect(await checkConvertedFeedVideo({ head: vi.fn(async () => ({ contentLength: 9 })), readPrefix: vi.fn(async () => new Uint8Array(9)) }, { outputPath: 'x.mp4', reportedMs: null, expectedSeconds: null })).toEqual({ ok: false, code: 'output_unreadable' })
  })
})

describe('signing an iPhone video upload', () => {
  const batch = (mimeType: 'video/quicktime' | 'video/mp4') => ({ postId, files: [{ mimeType, size: 150 * 1024 * 1024, video: { durationSeconds: 60, width: 1080, height: 1920 } }] }) as never

  it('reserves the conversion first and refuses with the daily or monthly message', async () => {
    const reserveVideoConversion = vi.fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: FEED_VIDEO_DAILY_LIMIT_MESSAGE, reason: 'daily_limit' })
      .mockResolvedValueOnce({ ok: false, error: FEED_VIDEO_MONTHLY_CAP_MESSAGE, reason: 'monthly_cap' })
    expect(await createPostMediaUploadsFor(profileId, batch('video/quicktime'), { reserveVideoConversion })).toMatchObject({ ok: true })
    expect(reserveVideoConversion).toHaveBeenCalledWith({
      profileId, postId, sourcePath: `${profileId}/${postId}/99999999-9999-4999-8999-999999999999.mov`, sourceBytes: 150 * 1024 * 1024, video: { durationSeconds: 60, width: 1080, height: 1920 },
    })
    expect(await createPostMediaUploadsFor(profileId, batch('video/quicktime'), { reserveVideoConversion })).toEqual({ ok: false, error: FEED_VIDEO_DAILY_LIMIT_MESSAGE })
    expect(await createPostMediaUploadsFor(profileId, batch('video/quicktime'), { reserveVideoConversion })).toEqual({ ok: false, error: FEED_VIDEO_MONTHLY_CAP_MESSAGE })
  })

  it('reserves nothing for an MP4 (today’s path)', async () => {
    const reserveVideoConversion = vi.fn()
    expect(await createPostMediaUploadsFor(profileId, batch('video/mp4'), { reserveVideoConversion })).toMatchObject({ ok: true })
    expect(reserveVideoConversion).not.toHaveBeenCalled()
  })
})

describe('posting an iPhone video', () => {
  async function serviceWith(queued: boolean) {
    const repository = {
      isMemberReady: vi.fn(async () => true),
      isPostMediaAttached: vi.fn(async () => false),
      insertStandardPost: vi.fn(async () => undefined),
      insertPostMedia: vi.fn(async () => undefined),
      queueVideoConversion: vi.fn(async () => queued),
      replacePostHashtags: vi.fn(async () => []),
      replaceOrganizationMentions: vi.fn(async () => []),
      listOrganizationAdminIds: vi.fn(async () => new Map()),
    }
    vi.doUnmock('./service')
    const { createFeedService } = await vi.importActual<typeof import('./service')>('./service')
    const service = createFeedService({ createId: () => postId, withTransaction: async (fn: (r: never) => Promise<unknown>) => fn(repository as never) } as never)
    return { service, repository }
  }
  const mov = { storagePath: `${profileId}/${postId}/99999999-9999-4999-8999-999999999999.mov`, mimeType: 'video/quicktime', altText: null, position: 0, fileName: 'clip.mov', pageCount: null }

  it('stores the MP4 it will become and queues the conversion in the same transaction', async () => {
    const { service, repository } = await serviceWith(true)
    await service.createStandardPost(profileId, { id: postId, category: 'learning', body: 'Placeholder', media: [mov] } as never)
    expect(repository.queueVideoConversion).toHaveBeenCalledWith(profileId, postId, mov.storagePath)
    expect(repository.insertPostMedia).toHaveBeenCalledWith(postId, expect.objectContaining({ storagePath: mov.storagePath.replace(/\.mov$/, '.mp4'), mimeType: 'video/mp4' }))
  })

  it('refuses a video whose conversion was never reserved by this member', async () => {
    const { service, repository } = await serviceWith(false)
    await expect(service.createStandardPost(profileId, { id: postId, category: 'learning', body: 'Placeholder', media: [mov] } as never)).rejects.toThrow('feed_video_conversion_unavailable')
    expect(repository.insertPostMedia).not.toHaveBeenCalled()
  })
})

describe('the state on a converting video', () => {
  it('travels on the media URL and back', () => {
    expect(withFeedVideoConversion('/api/feed-media?path=a', 'preparing')).toBe('/api/feed-media?path=a&conversion=preparing')
    expect(feedVideoConversionFromUrl('/api/feed-media?path=a&conversion=failed')).toBe('failed')
    expect(feedVideoConversionFromUrl('/api/feed-media?path=a')).toBeNull()
    expect(feedVideoConversionFromUrl(undefined)).toBeNull()
  })

  it('tells the member in plain words', () => {
    expect(FEED_VIDEO_PREPARING_MESSAGE).toBe('This video is being prepared. It usually takes a few minutes.')
    expect(FEED_VIDEO_FAILED_AUTHOR_MESSAGE).toBe('This video couldn’t be prepared. Delete this post and post the video again, or post it as an MP4 or WebM video of up to 100 MB.')
  })
})

describe('the 80% email', () => {
  it('gives counts and a link only', () => {
    const email = renderFeedVideoCapEmail({ minutes: 241, capMinutes: 300, percent: 80, siteUrl: 'https://example.test' })
    expect(email.subject).toBe('Feed video conversions: 80% of this month\'s 300 minutes used')
    expect(email.text).toContain('241 of this month\'s 300')
    expect(email.text).toContain('Course videos have their own separate limit')
    expect(email.html).toContain('href="https://example.test/admin"')
  })
})

describe('the failed-video notice before migration 0137', () => {
  it('writes nothing until the notice type exists', async () => {
    const { notifyFailedFeedVideos } = await import('./video-conversion-worker')
    const query = vi.fn(async () => [{ present: false }] as Array<Record<string, unknown>>)
    expect(await notifyFailedFeedVideos(query)).toBe(0)
    expect(query).toHaveBeenCalledTimes(1)
    expect(String((query.mock.calls[0] as unknown[])[0])).toContain('pg_enum')
  })
})
