import type { FaqGroup, FaqItem } from '@/components/marketing/faq/faq-data'

/**
 * How-to videos in the Help centre (/help#how-to-videos): the owner's tutorial videos, self-hosted in the
 * media bucket (no YouTube: no ads, no suggested videos, and it plays inside the app's Help view).
 *
 * Adding a video is a data change in HELP_VIDEO_SLOTS below:
 * 1. Upload the MP4 (and optionally a poster image and a .vtt captions file) to the media bucket under
 *    `help-videos/` (see the pull request that added this file for the exact steps).
 * 2. Fill in that slot's title, description, length, keys and the FAQ answers that link to it.
 *
 * A slot is shown only once its `videoKey` is set and the rest of the slot is filled in (helpVideoSlotProblems
 * finds nothing); the section stays hidden until at least one is. The `[placeholder]` texts below are never shown.
 *
 * The page never links the bucket directly: the player loads /api/help-videos/<slug>/<asset>, which looks the
 * slot up here and redirects to a short-lived signed link (captions are served from this site, since a <track>
 * needs a same-origin file). Only keys listed here can ever be served.
 */
export const HELP_VIDEO_KEY_PREFIX = 'help-videos/'

/** The owner shares seven tutorial videos. */
export const HELP_VIDEO_SLOT_COUNT = 7

/** Marks text the owner has not written yet. A slot whose title or description still has it is never shown. */
export const HELP_VIDEO_PLACEHOLDER = '[placeholder]'

export type HelpVideoSlot = {
  /** URL-safe id: the card's anchor is /help#video-<slug> and the player loads /api/help-videos/<slug>/video. */
  slug: string
  title: string
  /** One or two plain sentences on what the video shows. */
  description: string
  /** Running time as m:ss or mm:ss (for example 2:45). */
  length: string
  /** The MP4 in the media bucket, under help-videos/ (for example help-videos/create-your-profile.mp4). Empty: not shown. */
  videoKey: string
  /** Optional poster image (.jpg, .png or .webp) under help-videos/. Empty: the player shows a plain dark box. */
  posterKey: string
  /** Optional English captions (.vtt) under help-videos/. */
  captionsKey: string
  /** FAQ question ids (src/components/marketing/faq/faq-data.ts) whose answers show "Watch: <title>". */
  faqIds: readonly string[]
  /**
   * The video shows a free-trial, plan-price or payment screen. Those screens change on 1 Jan 2027 (auto-pay
   * trials, src/features/billing/trial-copy.ts), so these are the videos to check, and re-record if needed, then.
   */
  showsTrialOrPayment: boolean
}

// The owner's seven tutorials (16 Dec): full quality H.264/AAC MP4s with fast start, a .jpg poster of the same name,
// no captions. None shows a free-trial, plan-price or payment screen (owner, from the scripts).
export const HELP_VIDEO_SLOTS: readonly HelpVideoSlot[] = [
  {
    slug: 'make-your-profile',
    title: 'How to make your profile',
    description: 'Sign up, complete the welcome steps, and add your photo, experience and certificates.',
    length: '2:58',
    videoKey: 'help-videos/make-your-profile.mp4',
    posterKey: 'help-videos/make-your-profile.jpg',
    captionsKey: '',
    faqIds: ['register-seafarer', 'maritime-passport'],
    showsTrialOrPayment: false,
  },
  {
    slug: 'create-an-organisation',
    title: 'How to create an organisation',
    description: 'Add your company from your profile and send it to Sea N Shore for verification.',
    length: '2:08',
    videoKey: 'help-videos/create-an-organisation.mp4',
    posterKey: 'help-videos/create-an-organisation.jpg',
    captionsKey: '',
    faqIds: ['register-company', 'unclaimed'],
    showsTrialOrPayment: false,
  },
  {
    slug: 'organisation-approval',
    title: 'How to ask for your organisation\'s approval',
    description: 'Follow your organisation\'s review, and ask to join an organisation that is already listed.',
    length: '1:45',
    videoKey: 'help-videos/organisation-approval.mp4',
    posterKey: 'help-videos/organisation-approval.jpg',
    captionsKey: '',
    faqIds: ['register-company', 'team'],
    showsTrialOrPayment: false,
  },
  {
    slug: 'team-roles',
    title: 'How to assign roles to your team',
    description: 'Add people to your organisation\'s team and choose what each person can do.',
    length: '2:00',
    videoKey: 'help-videos/team-roles.mp4',
    posterKey: 'help-videos/team-roles.jpg',
    captionsKey: '',
    faqIds: ['team'],
    showsTrialOrPayment: false,
  },
  {
    slug: 'post-jobs-and-events',
    title: 'How to post jobs and events',
    description: 'Post a job or an event for your organisation\'s page.',
    length: '2:51',
    videoKey: 'help-videos/post-jobs-and-events.mp4',
    posterKey: 'help-videos/post-jobs-and-events.jpg',
    captionsKey: '',
    faqIds: ['post-job', 'sell'],
    showsTrialOrPayment: false,
  },
  {
    slug: 'apply-for-jobs',
    title: 'How to apply for jobs',
    description: 'Apply with your Maritime Passport, and see what the recruiter sees.',
    length: '2:17',
    videoKey: 'help-videos/apply-for-jobs.mp4',
    posterKey: 'help-videos/apply-for-jobs.jpg',
    captionsKey: '',
    faqIds: ['apply', 'maritime-match'],
    showsTrialOrPayment: false,
  },
  {
    slug: 'connect-and-message',
    title: 'How to connect and message',
    description: 'Grow your network and message other members.',
    length: '1:31',
    videoKey: 'help-videos/connect-and-message.mp4',
    posterKey: 'help-videos/connect-and-message.jpg',
    captionsKey: '',
    faqIds: ['connections', 'messaging'],
    showsTrialOrPayment: false,
  },
]

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const KEY_NAME = '[a-z0-9]+(?:[-_][a-z0-9]+)*'
const VIDEO_KEY = new RegExp(`^help-videos/${KEY_NAME}\\.mp4$`)
const POSTER_KEY = new RegExp(`^help-videos/${KEY_NAME}\\.(?:jpe?g|png|webp)$`)
const CAPTIONS_KEY = new RegExp(`^help-videos/${KEY_NAME}\\.vtt$`)
const LENGTH = /^(\d{1,2}):([0-5]\d)$/

/** Why a slot cannot be shown yet; empty when it can. */
export function helpVideoSlotProblems(slot: HelpVideoSlot): string[] {
  const problems: string[] = []
  if (!SLUG.test(slot.slug)) problems.push('slug')
  if (!slot.videoKey.trim()) problems.push('videoKey missing')
  else if (!VIDEO_KEY.test(slot.videoKey)) problems.push('videoKey')
  if (slot.posterKey && !POSTER_KEY.test(slot.posterKey)) problems.push('posterKey')
  if (slot.captionsKey && !CAPTIONS_KEY.test(slot.captionsKey)) problems.push('captionsKey')
  if (!slot.title.trim() || slot.title.includes(HELP_VIDEO_PLACEHOLDER)) problems.push('title')
  if (!slot.description.trim() || slot.description.includes(HELP_VIDEO_PLACEHOLDER)) problems.push('description')
  if (helpVideoSeconds(slot.length) === null) problems.push('length')
  return problems
}

/** Seconds in an m:ss / mm:ss length, or null when it is not one (or is 0:00). */
export function helpVideoSeconds(length: string): number | null {
  const match = LENGTH.exec(length.trim())
  if (!match) return null
  const seconds = Number(match[1]) * 60 + Number(match[2])
  return seconds > 0 ? seconds : null
}

/** ISO 8601 duration for <time dateTime>, e.g. 2:45 → PT2M45S. */
export function helpVideoIsoDuration(length: string): string | null {
  const seconds = helpVideoSeconds(length)
  return seconds === null ? null : `PT${Math.floor(seconds / 60)}M${seconds % 60}S`
}

/** "2 minutes 45 seconds", for screen readers. */
export function helpVideoSpokenLength(length: string): string | null {
  const seconds = helpVideoSeconds(length)
  if (seconds === null) return null
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  const parts = [
    minutes ? `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}` : '',
    rest ? `${rest} ${rest === 1 ? 'second' : 'seconds'}` : '',
  ]
  return parts.filter(Boolean).join(' ')
}

/** The slots that can be shown, in list order. */
export function configuredHelpVideos(slots: readonly HelpVideoSlot[] = HELP_VIDEO_SLOTS): HelpVideoSlot[] {
  return slots.filter((slot) => helpVideoSlotProblems(slot).length === 0)
}

/** The configured slot with this slug, or null. */
export function findConfiguredHelpVideo(slug: string, slots: readonly HelpVideoSlot[] = HELP_VIDEO_SLOTS): HelpVideoSlot | null {
  return configuredHelpVideos(slots).find((slot) => slot.slug === slug) ?? null
}

export const HOW_TO_VIDEOS_SECTION_ID = 'how-to-videos'
/** "Watch how-to videos", by the FAQ on the landing page and on /help. Shown only when a video is configured. */
export const HOW_TO_VIDEOS_LINK = { href: `/help#${HOW_TO_VIDEOS_SECTION_ID}`, label: 'Watch how-to videos' } as const

/** The id of a video's card on /help. */
export function helpVideoAnchorId(slug: string): string {
  return `video-${slug}`
}

/** Deep link to a video's card, from anywhere on the site (and from the app's Help view). */
export function helpVideoHref(slug: string): string {
  return `/help#${helpVideoAnchorId(slug)}`
}

export type HelpVideoAsset = 'video' | 'poster' | 'captions'

/** Same-origin address the player loads a video, poster or captions from. */
export function helpVideoAssetPath(slug: string, asset: HelpVideoAsset): string {
  return `/api/help-videos/${slug}/${asset}`
}

/** The FAQ with a "Watch: <title>" link on every answer a configured video lists. */
export function withHelpVideoLinks(groups: FaqGroup[], videos: readonly HelpVideoSlot[]): FaqGroup[] {
  if (!videos.length) return groups
  return groups.map((group) => ({ ...group, items: withHelpVideoLinksOn(group.items, videos) }))
}

/** The same links on a plain list of questions (the landing page's FAQ). */
export function withHelpVideoLinksOn(items: FaqItem[], videos: readonly HelpVideoSlot[]): FaqItem[] {
  return items.map((item) => {
    const linked = videos.filter((video) => video.faqIds.includes(item.id))
    return linked.length ? { ...item, videos: linked.map((video) => ({ href: helpVideoHref(video.slug), title: video.title })) } : item
  })
}
