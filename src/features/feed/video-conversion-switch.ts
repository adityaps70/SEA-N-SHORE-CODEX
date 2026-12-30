/**
 * The owner's switch for iPhone videos in the feed (Dec 2026). Off unless the task carries
 * FEED_VIDEO_CONVERSION_ENABLED=true. While off, the feed accepts exactly what it did before (photos, MP4 or WebM
 * videos up to 100 MB, PDFs) and the outbox worker converts nothing. It must be set on the web task (uploads, the
 * composer and the app's settings) and on the outbox worker task (the conversions) together.
 *
 * Server-only: read from the task's environment at request time. Client components get the answer as a prop.
 */
export const FEED_VIDEO_CONVERSION_SWITCH = 'FEED_VIDEO_CONVERSION_ENABLED'

export function feedVideoConversionEnabled(
  environment: Readonly<Record<string, string | undefined>> = typeof process === 'undefined' ? {} : process.env,
): boolean {
  return environment[FEED_VIDEO_CONVERSION_SWITCH]?.trim().toLowerCase() === 'true'
}
