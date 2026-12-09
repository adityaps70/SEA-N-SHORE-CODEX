import { sitemapSectionEntries } from '@/app/sitemaps/sitemap-sections'
import { siteOrigin } from '@/features/learning/course-seo'

/**
 * SEO round 1 (10): the addresses the worker asks Google about. Index status: every address in the public sitemaps
 * (profiles left out: they are the members' own pages). Page speed: the main page types, one example of each.
 */
const INSPECTED_SECTIONS = ['pages', 'jobs', 'courses', 'guides', 'organizations', 'events', 'communities'] as const

export async function inspectionAddresses(): Promise<string[]> {
  const lists = await Promise.all(INSPECTED_SECTIONS.map((section) => sitemapSectionEntries(section).catch(() => [])))
  return [...new Set(lists.flat().map((entry) => entry.url))]
}

export async function pageSpeedAddresses(): Promise<string[]> {
  const origin = siteOrigin()
  const [jobs, courses, guides] = await Promise.all(
    (['jobs', 'courses', 'guides'] as const).map((section) => sitemapSectionEntries(section).catch(() => [])),
  )
  return [
    `${origin}/`,
    `${origin}/jobs`,
    `${origin}/learn`,
    jobs[0]?.url,
    courses[0]?.url,
    guides[0]?.url,
  ].filter((url): url is string => Boolean(url))
}
