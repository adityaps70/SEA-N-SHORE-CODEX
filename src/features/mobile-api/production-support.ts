import { guideCoverSrc } from '@/features/guides/guide-cover'
import { guideReadingMinutes, sanitizeGuideHtml } from '@/features/guides/guide-html'
import { guidePath, isGuideSlug } from '@/features/guides/guide-policy'
import { guidesRepository } from '@/features/guides/repository'
import { getNewsletterConfig } from '@/features/newsletter/config'
import { supportRepository } from '@/features/support/repository'
import { supportIpHashFromHeaders } from '@/features/support/request-context'
import { loadSupportViewer } from '@/features/support/viewer'
import { siteOrigin } from '@/lib/site-url'
import { revalidatePath } from 'next/cache'
import { createMobileGuides } from './guides'
import { createMobileSupport } from './support'

/** Bearer-bound: every support call takes the id of the member behind the app's token (never the cookie session). */
export const mobileSupport = createMobileSupport({
  viewer: (profileId, email) => loadSupportViewer(profileId, email),
  list: (profileId) => supportRepository.listTicketsForMember(profileId),
  get: (profileId, ticketId) => supportRepository.getTicketForMember(profileId, ticketId),
  create: (ticket) => supportRepository.createTicket(ticket),
  reply: (profileId, ticketId, body) => supportRepository.replyAsMember(profileId, ticketId, body),
  ipHash: (request) => supportIpHashFromHeaders(request.headers, getNewsletterConfig().tokenSecret),
  refresh: (ticketId) => {
    try {
      revalidatePath('/help/requests')
      revalidatePath(`/help/requests/${ticketId}`)
    } catch {
      // Best effort.
    }
  },
})

function siteHost() {
  try {
    return new URL(siteOrigin()).host
  } catch {
    return null
  }
}

export const mobileGuides = createMobileGuides({
  listPublished: () => guidesRepository.listPublished(),
  getPublishedBySlug: (slug) => guidesRepository.getPublishedBySlug(slug),
  relatedJobs: (ids) => guidesRepository.liveRelatedJobs(ids),
  relatedCourses: (ids) => guidesRepository.publicRelatedCourses(ids),
  coverUrl: (path) => guideCoverSrc(path),
  sanitize: (html) => sanitizeGuideHtml(html, siteHost()),
  readingMinutes: guideReadingMinutes,
  isGuideSlug,
  webUrl: (slug) => new URL(guidePath(slug), siteOrigin()).toString(),
})
