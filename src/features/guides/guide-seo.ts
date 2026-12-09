import type { Metadata } from 'next'
import { BRAND_ASSETS } from '@/components/brand/brand-assets'
import { BUSINESS } from '@/config/business'
import { indexableMetadata, metaDescription } from '@/lib/seo/meta'
import { GUIDES_INDEX_PATH, guidePath } from './guide-policy'
import type { Guide } from './types'

/** SEO round 1 (8): search metadata and schema.org Article data for /guides and /guides/<slug>. */
export const GUIDES_INDEX_TITLE = 'Maritime career guides'
export const GUIDES_INDEX_DESCRIPTION = 'Practical guides for seafarers and shore professionals: certificates, sign-on, interviews, courses and career moves, from the Sea N Shore team.'

export function guidesIndexMetadata(): Metadata {
  return indexableMetadata({ title: GUIDES_INDEX_TITLE, description: metaDescription(GUIDES_INDEX_DESCRIPTION), path: GUIDES_INDEX_PATH })
}

/** `coverSrc` is the cover's image address (relative or absolute), when the guide has one. */
export function guideMetadata(guide: Pick<Guide, 'slug' | 'title' | 'summary'>, coverSrc: string | null): Metadata {
  const metadata = indexableMetadata({
    title: guide.title,
    description: metaDescription(guide.summary),
    path: guidePath(guide.slug),
    images: coverSrc ? [coverSrc] : undefined,
  })
  return { ...metadata, openGraph: { ...metadata.openGraph, type: 'article' } }
}

function absolute(src: string, origin: string) {
  return /^https?:\/\//.test(src) ? src : `${origin}${src.startsWith('/') ? '' : '/'}${src}`
}

/** schema.org Article. Guides are written by the Sea N Shore team, so the author is the organization. */
export function guideJsonLd(guide: Guide, origin: string, coverSrc: string | null) {
  const url = `${origin}${guidePath(guide.slug)}`
  const organization = {
    '@type': 'Organization',
    name: BUSINESS.brandName,
    url: origin,
    logo: { '@type': 'ImageObject', url: `${origin}${BRAND_ASSETS.stacked.src}` },
  }
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: guide.title.slice(0, 110),
    description: metaDescription(guide.summary),
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    url,
    ...(coverSrc ? { image: [absolute(coverSrc, origin)] } : {}),
    datePublished: guide.publishedAt ?? guide.createdAt,
    dateModified: guide.updatedAt,
    author: organization,
    publisher: organization,
    inLanguage: 'en',
  }
}
