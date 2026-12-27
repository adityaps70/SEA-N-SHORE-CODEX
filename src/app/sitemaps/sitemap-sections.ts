import type { MetadataRoute } from 'next'
import { communityRepository } from '@/features/community/repository'
import { groupHref } from '@/features/community/types'
import { calendarEventRepository } from '@/features/events/calendar-repository'
import { eventPath } from '@/features/events/event-seo'
import { guidePath } from '@/features/guides/guide-policy'
import { guidesRepository } from '@/features/guides/repository'
import { listSitemapJobs } from '@/features/jobs/repository'
import { incidentPath, INCIDENTS_PATH } from '@/features/learning/course-categories'
import { siteOrigin } from '@/features/learning/course-seo'
import { publicCourseRepository } from '@/features/learning/public-course-repository'
import { organizationPath } from '@/features/organizations/organization-seo'
import { organizationWorkspaceRepository } from '@/features/organizations/workspace-repository'
import { listSearchIndexableProfiles } from '@/features/profiles/repository'
import { SITEMAP_MAX_URLS } from './sitemap-urls'

/** Public pages anyone can read. Signed-in pages, previews and member-only areas are left out. */
const PUBLIC_PAGES: Array<{ path: string; changeFrequency: 'daily' | 'weekly' | 'monthly' | 'yearly'; priority: number }> = [
  { path: '/', changeFrequency: 'weekly', priority: 1 },
  { path: '/learn', changeFrequency: 'daily', priority: 0.9 },
  // Incident Investigation (owner, 26 Dec): listed (with each published incident's teaser page) once one is published.
  { path: INCIDENTS_PATH, changeFrequency: 'weekly', priority: 0.8 },
  // Round H (H5): the jobs list opens for signed-out visitors (each live job is in the jobs sitemap).
  { path: '/jobs', changeFrequency: 'daily', priority: 0.9 },
  // SEO round 1 (8): the guides list (each published guide is in the guides sitemap).
  { path: '/guides', changeFrequency: 'weekly', priority: 0.7 },
  { path: '/pricing', changeFrequency: 'monthly', priority: 0.7 },
  { path: '/about', changeFrequency: 'monthly', priority: 0.6 },
  { path: '/help', changeFrequency: 'monthly', priority: 0.5 },
  { path: '/contact', changeFrequency: 'yearly', priority: 0.4 },
  { path: '/newsletter', changeFrequency: 'monthly', priority: 0.4 },
  { path: '/accessibility', changeFrequency: 'yearly', priority: 0.2 },
  { path: '/privacy', changeFrequency: 'yearly', priority: 0.2 },
  { path: '/terms', changeFrequency: 'yearly', priority: 0.2 },
  { path: '/refunds', changeFrequency: 'yearly', priority: 0.2 },
  { path: '/shipping', changeFrequency: 'yearly', priority: 0.2 },
  { path: '/copyright', changeFrequency: 'yearly', priority: 0.2 },
]

/**
 * Addresses for one sitemap. A failed lookup gives an empty sitemap rather than an error, so the other
 * types (and the fixed pages) are still served.
 */
export async function sitemapSectionEntries(section: string): Promise<MetadataRoute.Sitemap> {
  const origin = siteOrigin()
  switch (section) {
    case 'pages': {
      // Incidents: /learn/incidents is noindex until one is published, so it and the incident pages are listed only then.
      const incidents = await publicCourseRepository.listPublicIncidentUrls(SITEMAP_MAX_URLS).catch(() => [])
      const pages = PUBLIC_PAGES.filter((page) => page.path !== INCIDENTS_PATH || incidents.length > 0).map((page) => ({
        url: `${origin}${page.path === '/' ? '' : page.path}`,
        changeFrequency: page.changeFrequency,
        priority: page.priority,
      }))
      // Incident Investigation (owner, 26 Dec): each incident page is public as its signed-out teaser (isAccessibleForFree
      // false), so it is listed once more now that the full members-only version is live.
      return [
        ...pages,
        ...incidents.slice(0, SITEMAP_MAX_URLS - pages.length).map((incident) => ({
          url: `${origin}${incidentPath(encodeURIComponent(incident.slug))}`,
          lastModified: incident.updatedAt,
          changeFrequency: 'monthly' as const,
          priority: 0.7,
        })),
      ]
    }
    case 'courses': {
      const courses = await publicCourseRepository.listPublicCourseUrls(SITEMAP_MAX_URLS).catch(() => [])
      return courses.slice(0, SITEMAP_MAX_URLS).map((course) => ({
        url: `${origin}/learn/courses/${encodeURIComponent(course.slug)}`,
        lastModified: course.updatedAt,
        changeFrequency: 'weekly' as const,
        priority: 0.8,
      }))
    }
    case 'jobs': {
      // Published, live jobs only: closed, expired and removed jobs never reach this list.
      const jobs = await listSitemapJobs(SITEMAP_MAX_URLS).catch(() => [])
      return jobs.slice(0, SITEMAP_MAX_URLS).map((job) => ({
        url: `${origin}/jobs/${encodeURIComponent(job.id)}`,
        lastModified: job.updatedAt,
        changeFrequency: 'daily' as const,
        priority: 0.8,
      }))
    }
    case 'people': {
      const profiles = await listSearchIndexableProfiles(SITEMAP_MAX_URLS).catch(() => [])
      return profiles.slice(0, SITEMAP_MAX_URLS).map((profile) => ({
        url: `${origin}/people/${encodeURIComponent(profile.slug)}`,
        lastModified: profile.updatedAt,
        changeFrequency: 'weekly' as const,
        priority: 0.5,
      }))
    }
    case 'organizations': {
      // Round ARCH (Phase 2): the same rule as the public page itself (claimed and listed to members).
      const organizations = await organizationWorkspaceRepository.listPublicSitemapOrganizations(SITEMAP_MAX_URLS).catch(() => [])
      return organizations.slice(0, SITEMAP_MAX_URLS).map((organization) => ({
        url: `${origin}${organizationPath(encodeURIComponent(organization.slug))}`,
        ...(organization.updatedAt ? { lastModified: organization.updatedAt } : {}),
        changeFrequency: 'weekly' as const,
        priority: 0.6,
      }))
    }
    case 'guides': {
      // SEO round 1 (8): published guides only; drafts are never listed.
      const guides = await guidesRepository.listSitemap(SITEMAP_MAX_URLS).catch(() => [])
      return guides.slice(0, SITEMAP_MAX_URLS).map((guide) => ({
        url: `${origin}${guidePath(encodeURIComponent(guide.slug))}`,
        lastModified: guide.updatedAt,
        changeFrequency: 'monthly' as const,
        priority: 0.7,
      }))
    }
    case 'events': {
      // SEO round 1 (6): published, listed events that have not ended (ended pages carry noindex).
      const events = await calendarEventRepository.listPublicEventsForSitemap(SITEMAP_MAX_URLS).catch(() => [])
      return events.slice(0, SITEMAP_MAX_URLS).map((event) => ({
        url: `${origin}${eventPath(encodeURIComponent(event.id))}`,
        lastModified: event.updatedAt,
        changeFrequency: 'daily' as const,
        priority: 0.6,
      }))
    }
    case 'communities': {
      // SEO round 1 (6b): public, live communities (their about page; posts and members stay signed-in only).
      const groups = await communityRepository.listPublicSitemapGroups(SITEMAP_MAX_URLS).catch(() => [])
      return groups.slice(0, SITEMAP_MAX_URLS).map((group) => ({
        url: `${origin}${groupHref(encodeURIComponent(group.slug))}`,
        ...(group.updatedAt ? { lastModified: group.updatedAt } : {}),
        changeFrequency: 'weekly' as const,
        priority: 0.5,
      }))
    }
    default:
      return []
  }
}
