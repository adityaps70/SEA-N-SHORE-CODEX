import type { Metadata } from 'next'
import { BRAND_ICONS } from '@/components/brand/brand-assets'
import { metaDescription } from '@/lib/seo/meta'
import { incidentPath, INCIDENTS_PATH } from './course-categories'
import { courseCoverPath, courseWorkload, siteOrigin } from './course-seo'
import type { IncidentCardData, PublishedIncident } from './incident-repository'

/**
 * Incidents (owner, 26 Dec): search and share data for /learn/incidents and each incident page. Never the schema.org
 * Course type: an incident page is a VideoObject (its video) and an Article (its written summary); the list is an
 * ItemList of incident pages. Share previews (Open Graph, Twitter) carry the title, the short intro and the cover.
 */

export const INCIDENTS_TITLE = 'Incident Investigation'
export const INCIDENTS_DESCRIPTION = 'Real incidents at sea, told in a few minutes: a short video and a written summary of what happened and what to learn, based on official reports.'

/** The incident's short intro, as plain text for search results and share cards. */
export function incidentDescription(incident: Pick<PublishedIncident['course'], 'description' | 'subtitle'>) {
  return metaDescription(incident.description, incident.subtitle)
}

function shareImages(thumbnailPath: string | null, title: string) {
  const cover = courseCoverPath(thumbnailPath)
  return cover
    ? [{ url: cover, alt: `${title}: cover image` }]
    : [{ url: BRAND_ICONS.ogImage, width: 1200, height: 630, alt: 'Sea N Shore' }]
}

/** /learn/incidents. Indexed once at least one incident is published. */
export function incidentsIndexMetadata(hasIncidents: boolean): Metadata {
  const images = shareImages(null, INCIDENTS_TITLE)
  return {
    title: INCIDENTS_TITLE,
    description: INCIDENTS_DESCRIPTION,
    alternates: { canonical: INCIDENTS_PATH },
    ...(hasIncidents ? {} : { robots: { index: false, follow: true } }),
    openGraph: { type: 'website', siteName: 'Sea N Shore', title: INCIDENTS_TITLE, description: INCIDENTS_DESCRIPTION, url: INCIDENTS_PATH, images },
    twitter: { card: 'summary_large_image', title: INCIDENTS_TITLE, description: INCIDENTS_DESCRIPTION, images: images.map((image) => image.url) },
  }
}

/** One incident page: its own title, short intro, canonical address and cover for share previews. */
export function incidentMetadata(incident: PublishedIncident): Metadata {
  const { course } = incident
  const description = incidentDescription(course)
  const path = incidentPath(course.slug)
  const images = shareImages(course.thumbnailPath, course.title)
  return {
    title: course.title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: 'article',
      siteName: 'Sea N Shore',
      title: course.title,
      description,
      url: path,
      publishedTime: course.publishedAt,
      images,
    },
    twitter: { card: 'summary_large_image', title: course.title, description, images: images.map((image) => image.url) },
  }
}

/** schema.org VideoObject and Article for one incident page (never Course). */
export function incidentJsonLd(incident: PublishedIncident) {
  const { course, video, article } = incident
  const origin = siteOrigin()
  const url = `${origin}${incidentPath(course.slug)}`
  const cover = courseCoverPath(course.thumbnailPath)
  const image = `${origin}${cover ?? BRAND_ICONS.ogImage}`
  const description = incidentDescription(course)
  const publisher = { '@type': 'Organization', name: 'Sea N Shore', url: origin }
  const duration = video?.durationSeconds ? courseWorkload(video.durationSeconds) : null
  const graph: Record<string, unknown>[] = []
  if (video) {
    graph.push({
      '@type': 'VideoObject',
      name: course.title,
      description,
      thumbnailUrl: [image],
      uploadDate: course.publishedAt,
      ...(duration ? { duration } : {}),
      url,
      inLanguage: course.language,
      publisher,
    })
  }
  if (article) {
    graph.push({
      '@type': 'Article',
      headline: course.title.slice(0, 110),
      description,
      image: [image],
      datePublished: course.publishedAt,
      url,
      mainEntityOfPage: url,
      inLanguage: course.language,
      author: { '@type': 'Organization', name: course.mentorName || 'Sea N Shore' },
      publisher,
      ...(incident.facts.incidentType ? { about: incident.facts.incidentType } : {}),
    })
  }
  return { '@context': 'https://schema.org', '@graph': graph }
}

/** schema.org ItemList of incident pages, in the order shown (newest first). */
export function incidentListJsonLd(incidents: readonly Pick<IncidentCardData, 'slug'>[]) {
  const origin = siteOrigin()
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: INCIDENTS_TITLE,
    itemListElement: incidents.map((incident, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      url: `${origin}${incidentPath(incident.slug)}`,
    })),
  }
}
