/**
 * SEO round 1 (8): rules for guides (admin-written articles at /guides/<slug>). The database checks the same limits
 * (migration 0120_guides.sql).
 */
export const GUIDE_LIMITS = {
  slug: 100,
  title: 120,
  summary: 300,
  bodyHtml: 200_000,
  coverAlt: 200,
  related: 10,
} as const

export const GUIDE_STATUSES = ['draft', 'published'] as const
export type GuideStatus = (typeof GUIDE_STATUSES)[number]

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isGuideSlug(value: string) {
  return value.length <= GUIDE_LIMITS.slug && SLUG.test(value)
}

/** "How to renew your CoC (2027)" → "how-to-renew-your-coc-2027". */
export function guideSlugFrom(text: string) {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, GUIDE_LIMITS.slug)
    .replace(/-+$/g, '')
}

export function guidePath(slug: string) {
  return `/guides/${slug}`
}

export const GUIDES_INDEX_PATH = '/guides'

export const GUIDE_COVER_MIME_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const
export type GuideCoverMime = keyof typeof GUIDE_COVER_MIME_TYPES
export const GUIDE_COVER_MAX_BYTES = 5 * 1024 * 1024

const COVER_PATH = /^site\/guides\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/

export function isGuideCoverPath(value: string) {
  return COVER_PATH.test(value)
}

export function guideCoverMime(path: string): GuideCoverMime | null {
  const extension = COVER_PATH.exec(path)?.[1]
  if (extension === 'jpg') return 'image/jpeg'
  if (extension === 'png') return 'image/png'
  if (extension === 'webp') return 'image/webp'
  return null
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/**
 * Related links as an admin pastes them, one per line: a job address or id ("https://seanshore.in/jobs/<id>",
 * "/jobs/<id>", "<id>") and a course address or slug ("…/learn/courses/<slug>", "<slug>"). Unknown lines are returned
 * so the form can say which ones it could not read.
 */
export function parseRelatedLinks(text: string) {
  const jobIds: string[] = []
  const courseSlugs: string[] = []
  const unreadable: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    let path = line
    try {
      if (/^https?:\/\//i.test(line)) path = new URL(line).pathname
    } catch {
      unreadable.push(line)
      continue
    }
    const job = (/^\/?jobs\/([0-9a-f-]{36})\/?$/i.exec(path) ?? /^([0-9a-f-]{36})$/i.exec(path))?.[1]
    if (job && UUID.test(job)) {
      jobIds.push(job.toLowerCase())
      continue
    }
    const course = /^\/?learn\/courses\/([a-z0-9-]+)\/?$/i.exec(path)?.[1] ?? (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path) ? path : null)
    if (course) {
      courseSlugs.push(course.toLowerCase())
      continue
    }
    unreadable.push(line)
  }
  return { jobIds: [...new Set(jobIds)], courseSlugs: [...new Set(courseSlugs)], unreadable }
}

const GUIDE_DATE = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })

/** "9 Dec 2026", or null for a missing or unreadable date. */
export function formatGuideDate(value: string | null | undefined) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : GUIDE_DATE.format(date)
}
