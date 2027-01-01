import { POST_VIDEO_MAX_SECONDS } from './media-policy'

/**
 * iPhone videos in the feed: the MediaConvert job and the check of what it made. Pure (no AWS, no database).
 *
 * The job reuses the course video pipeline's settings (src/features/learning/media-renditions.ts: Basic-tier
 * single-pass H.264, QVBR quality 7, AAC 128 kbit/s, MP4 with the index at the front) and adds what iPhone videos need:
 * - the phone's rotation is applied (portrait stays portrait);
 * - HDR and Dolby Vision (HLG, PQ) are tone mapped to SDR Rec.709 (PRESERVE_DETAILS), so the colours look right in
 *   every browser. This uses the output Color corrector, which AWS's pricing page lists as a Professional-tier
 *   feature, so feed jobs are billed at the Professional rate (Mumbai US$0.012 per normalized minute, against
 *   US$0.0075 for Basic);
 * - one 720p-class MP4 only (the feed plays MP4; no HLS ladder), at most 30 frames a second, so each minute is one HD
 *   output minute (2 normalized minutes);
 * - the input is cut at 3 minutes, so a video can never cost more than 3 minutes whatever the device said.
 * The output is written next to the upload with `.mp4` (the path the post stores), so the poster
 * (`<object>.poster.jpg`) and every player work as for any MP4.
 */
export const FEED_VIDEO_MAX_LONG_SIDE = 1280
export const FEED_VIDEO_MAX_SHORT_SIDE = 720
export const FEED_VIDEO_FRAME_RATE = 30
export const FEED_VIDEO_CLIP_END_TIMECODE = '00:03:00:00'

function even(value: number) {
  return Math.max(2, Math.round(value / 2) * 2)
}

/**
 * The output frame for the size the device read (already turned the way it is watched): fits inside 1280x720 (or
 * 720x1280 for portrait), keeps the shape, never enlarges. Unknown: a 1280x720 frame, the video fitted inside it.
 */
export function feedVideoOutputFrame(display: { width: number | null; height: number | null } | null) {
  const width = display?.width ?? 0
  const height = display?.height ?? 0
  if (!(width > 0 && height > 0)) return { Width: 1280, Height: 720, ScalingBehavior: 'FIT_NO_UPSCALE' as const }
  const scale = Math.min(1, FEED_VIDEO_MAX_LONG_SIDE / Math.max(width, height), FEED_VIDEO_MAX_SHORT_SIDE / Math.min(width, height))
  return { Width: even(width * scale), Height: even(height * scale), ScalingBehavior: 'STRETCH_TO_OUTPUT' as const }
}

/** `s3://bucket/<profile>/<post>/<object>`: MediaConvert adds `.mp4` (one output, no name modifier). */
function destinationOf(bucket: string, outputPath: string) {
  return `s3://${bucket}/${outputPath.replace(/\.mp4$/i, '')}`
}

export function buildFeedVideoJob(input: {
  bucket: string
  sourcePath: string
  outputPath: string
  roleArn: string
  withAudio: boolean
  display: { width: number | null; height: number | null } | null
}) {
  const frame = feedVideoOutputFrame(input.display)
  return {
    Role: input.roleArn,
    StatusUpdateInterval: 'SECONDS_60' as const,
    UserMetadata: { kind: 'feed_video' },
    Settings: {
      TimecodeConfig: { Source: 'ZEROBASED' as const },
      Inputs: [{
        FileInput: `s3://${input.bucket}/${input.sourcePath}`,
        TimecodeSource: 'ZEROBASED' as const,
        InputClippings: [{ EndTimecode: FEED_VIDEO_CLIP_END_TIMECODE }],
        VideoSelector: { Rotate: 'AUTO' as const, ColorSpace: 'FOLLOW' as const },
        ...(input.withAudio ? { AudioSelectors: { 'Audio Selector 1': { DefaultSelection: 'DEFAULT' as const } } } : {}),
      }],
      OutputGroups: [{
        Name: 'Feed MP4',
        OutputGroupSettings: { Type: 'FILE_GROUP_SETTINGS' as const, FileGroupSettings: { Destination: destinationOf(input.bucket, input.outputPath) } },
        Outputs: [{
          ContainerSettings: { Container: 'MP4' as const, Mp4Settings: { MoovPlacement: 'PROGRESSIVE_DOWNLOAD' as const } },
          VideoDescription: {
            Width: frame.Width,
            Height: frame.Height,
            ScalingBehavior: frame.ScalingBehavior,
            AntiAlias: 'ENABLED' as const,
            ColorMetadata: 'INSERT' as const,
            VideoPreprocessors: {
              ColorCorrector: { ColorSpaceConversion: 'FORCE_709' as const, HdrToSdrToneMapper: 'PRESERVE_DETAILS' as const },
            },
            CodecSettings: {
              Codec: 'H_264' as const,
              H264Settings: {
                RateControlMode: 'QVBR' as const,
                QvbrSettings: { QvbrQualityLevel: 7 },
                MaxBitrate: 2_500_000,
                QualityTuningLevel: 'SINGLE_PASS' as const,
                CodecProfile: 'MAIN' as const,
                CodecLevel: 'AUTO' as const,
                GopSize: 2,
                GopSizeUnits: 'SECONDS' as const,
                SceneChangeDetect: 'TRANSITION_DETECTION' as const,
                FramerateControl: 'SPECIFIED' as const,
                FramerateNumerator: FEED_VIDEO_FRAME_RATE,
                FramerateDenominator: 1,
                FramerateConversionAlgorithm: 'DUPLICATE_DROP' as const,
                ParControl: 'INITIALIZE_FROM_SOURCE' as const,
              },
            },
          },
          ...(input.withAudio
            ? { AudioDescriptions: [{ AudioSourceName: 'Audio Selector 1', CodecSettings: { Codec: 'AAC' as const, AacSettings: { Bitrate: 128_000, CodingMode: 'CODING_MODE_2_0' as const, SampleRate: 48000 } } }] }
            : {}),
        }],
      }],
    },
  }
}

export type FeedVideoJob = ReturnType<typeof buildFeedVideoJob>

function readUint32(bytes: Uint8Array, offset: number) {
  return ((bytes[offset]! << 24) >>> 0) + (bytes[offset + 1]! << 16) + (bytes[offset + 2]! << 8) + bytes[offset + 3]!
}

function readUint64(bytes: Uint8Array, offset: number) {
  return readUint32(bytes, offset) * 2 ** 32 + readUint32(bytes, offset + 4)
}

function boxType(bytes: Uint8Array, offset: number) {
  return String.fromCharCode(bytes[offset + 4]!, bytes[offset + 5]!, bytes[offset + 6]!, bytes[offset + 7]!)
}

/** Boxes in [start, end): their type, where their content starts, and where they end. */
function* boxes(bytes: Uint8Array, start: number, end: number) {
  let offset = start
  while (offset + 8 <= end) {
    let size = readUint32(bytes, offset)
    let header = 8
    if (size === 1) {
      if (offset + 16 > end) return
      size = readUint64(bytes, offset + 8)
      header = 16
    } else if (size === 0) {
      size = end - offset
    }
    if (size < header) return
    yield { type: boxType(bytes, offset), content: offset + header, end: offset + size }
    offset += size
  }
}

/**
 * The playing length of an MP4, read from its movie header (`moov` › `mvhd`), from the first bytes of the file (the
 * converted video has its index at the front). Null when the bytes are not a readable MP4.
 */
export function mp4DurationSeconds(bytes: Uint8Array): number | null {
  for (const box of boxes(bytes, 0, bytes.length)) {
    if (box.type !== 'moov') continue
    for (const child of boxes(bytes, box.content, Math.min(box.end, bytes.length))) {
      if (child.type !== 'mvhd') continue
      const version = bytes[child.content]
      const at = child.content + 4
      if (version === 1) {
        if (at + 28 > bytes.length) return null
        const timescale = readUint32(bytes, at + 16)
        const duration = readUint64(bytes, at + 20)
        return timescale > 0 ? duration / timescale : null
      }
      if (at + 16 > bytes.length) return null
      const timescale = readUint32(bytes, at + 8)
      const duration = readUint32(bytes, at + 12)
      return timescale > 0 ? duration / timescale : null
    }
    return null
  }
  return null
}

/** How many first bytes of the converted MP4 are read to find its length. */
export const FEED_VIDEO_CHECK_BYTES = 512 * 1024

export type FeedVideoCheck = { ok: true; seconds: number } | { ok: false; code: 'output_missing' | 'output_unreadable' | 'duration_mismatch' }

/**
 * The check before a converted video is shown and before its original may ever be deleted: the MP4 exists and is not
 * empty, its own header gives a playing length, and that length matches what MediaConvert reported and what the
 * device read (cut at 3 minutes), within a second or 3%.
 */
export async function checkConvertedFeedVideo(deps: {
  head: (key: string) => Promise<{ contentLength: number | null }>
  readPrefix: (key: string, bytes: number) => Promise<Uint8Array>
}, input: { outputPath: string; reportedMs: number | null; expectedSeconds: number | null }): Promise<FeedVideoCheck> {
  let length: number | null
  try {
    length = (await deps.head(input.outputPath)).contentLength
  } catch {
    return { ok: false, code: 'output_missing' }
  }
  if (!length || length <= 0) return { ok: false, code: 'output_missing' }
  let seconds: number | null
  try {
    seconds = mp4DurationSeconds(await deps.readPrefix(input.outputPath, Math.min(length, FEED_VIDEO_CHECK_BYTES)))
  } catch {
    return { ok: false, code: 'output_unreadable' }
  }
  if (seconds === null || !(seconds > 0)) return { ok: false, code: 'output_unreadable' }
  const close = (expected: number) => Math.abs(seconds - expected) <= Math.max(1, expected * 0.03)
  if (input.reportedMs !== null && !close(input.reportedMs / 1000)) return { ok: false, code: 'duration_mismatch' }
  if (input.expectedSeconds !== null && !close(Math.min(input.expectedSeconds, POST_VIDEO_MAX_SECONDS))) return { ok: false, code: 'duration_mismatch' }
  return { ok: true, seconds }
}
