import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { Guide, GuideRelatedCourse, GuideRelatedJob, GuideSummary } from '@/features/guides/types'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1, batch 7): the published guides, as the website's public /guides pages show them. The body is the
 * website's own sanitised HTML (the same allow-list the page renders). Related jobs show only while they are open,
 * related courses only while they are public: the website repository's rules.
 *
 * GET /guides          { guides: [{ slug, title, summary, coverUrl, coverAlt, publishedAt, updatedAt }] }
 * GET /guides/:slug    { guide: { …, bodyHtml, readingMinutes, webUrl }, relatedJobs, relatedCourses } | 404
 */

export type MobileGuidesDependencies = {
  listPublished: () => Promise<GuideSummary[]>
  getPublishedBySlug: (slug: string) => Promise<Guide | null>
  relatedJobs: (ids: readonly string[]) => Promise<GuideRelatedJob[]>
  relatedCourses: (ids: readonly string[]) => Promise<GuideRelatedCourse[]>
  coverUrl: (path: string | null) => Promise<string | null>
  sanitize: (html: string) => string
  readingMinutes: (html: string) => number
  isGuideSlug: (slug: string) => boolean
  webUrl: (slug: string) => string
}

export function createMobileGuides(deps: MobileGuidesDependencies) {
  const cover = (path: string | null) => deps.coverUrl(path).catch(() => null)
  const card = async (guide: GuideSummary) => ({
    slug: guide.slug,
    title: guide.title,
    summary: guide.summary,
    coverUrl: await cover(guide.coverPath),
    coverAlt: guide.coverAlt,
    publishedAt: guide.publishedAt,
    updatedAt: guide.updatedAt,
  })

  return {
    /** Public content: the same for every signed-in member. */
    async list() {
      const guides = await deps.listPublished()
      return mobileJson({ guides: await Promise.all(guides.map(card)) })
    },

    async guide(_user: AwsVerifiedUser, slug: string) {
      const guide = deps.isGuideSlug(slug) ? await deps.getPublishedBySlug(slug) : null
      if (!guide) return mobileError(404, 'not_found', 'This guide isn’t available.')
      const [summary, relatedJobs, relatedCourses] = await Promise.all([
        card(guide),
        deps.relatedJobs(guide.relatedJobIds).catch(() => []),
        deps.relatedCourses(guide.relatedCourseIds).catch(() => []),
      ])
      const bodyHtml = deps.sanitize(guide.bodyHtml)
      return mobileJson({
        guide: { ...summary, bodyHtml, readingMinutes: deps.readingMinutes(bodyHtml), webUrl: deps.webUrl(guide.slug) },
        relatedJobs,
        relatedCourses,
      })
    },
  }
}
