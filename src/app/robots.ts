import type { MetadataRoute } from 'next'
import { siteOrigin } from '@/features/learning/course-seo'
import { SITEMAP_SECTIONS, sitemapIndexUrl, sitemapSectionUrl } from './sitemaps/sitemap-urls'

// Reads the site address at request time (it differs between local, preview and production).
/** Crawlable (for its noindex) although the rest of /auth/ is not. */
const SIGN_IN_PATH = '/auth/sign-in'

export const dynamic = 'force-dynamic'

export default function robots(): MetadataRoute.Robots {
  const origin = siteOrigin()
  return {
    rules: {
      userAgent: '*',
      // SEO round 1: the sign-in page may be fetched so crawlers read its noindex and drop it from search (a
      // blocked page can stay indexed from links alone). The longer, more specific allow wins over '/auth/'.
      allow: ['/', SIGN_IN_PATH],
      // The rest of sign-in, APIs and member-only areas. The public catalogue and course pages stay crawlable;
      // free previews are crawlable too but carry noindex, which crawlers only see if they may fetch them.
      disallow: [
        '/api/',
        '/auth/',
        '/admin',
        '/onboarding',
        '/opportunities',
        '/learn/my-learning',
        '/learn/studio',
        '/learn/teach',
        '/learn/courses/*/learn',
      ],
    },
    // Round H (H5): the sitemap index and every per-type sitemap it lists. Job pages (/jobs) stay crawlable.
    sitemap: [sitemapIndexUrl(origin), ...SITEMAP_SECTIONS.map((section) => sitemapSectionUrl(origin, section))],
  }
}
