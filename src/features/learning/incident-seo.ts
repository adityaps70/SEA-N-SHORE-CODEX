import type { Metadata } from 'next'
import { BRAND_ICONS } from '@/components/brand/brand-assets'
import { metaDescription } from '@/lib/seo/meta'
import { incidentPath, INCIDENTS_PATH } from './course-categories'
import { courseCoverPath, siteOrigin } from './course-seo'
import type { IncidentCardData, PublishedIncidentSummary } from './incident-repository'

/**
 * Incident Investigation (owner, 26 Dec): search and share data for /learn/incidents and each incident page. Never the
 * schema.org Course type. Share previews (Open Graph, Twitter) carry the title, the short intro and the cover, which
 * stay public for link previews and search.
 *
 * Members only: the video and the article need an account, and a signed-out visitor (a search engine too) is never sent
 * the video address. So an incident page is an Article marked isAccessibleForFree: false, with the members-only part
 * named by its CSS class (schema.org hasPart, as for paywalled content). No VideoObject: the video is not on the page a
 * search engine sees, and a VideoObject without contentUrl or embedUrl for a video it cannot find would be misleading.
 * Built from the course row only, so the data is the same signed in and signed out and never holds a lesson's content.
 */

export const INCIDENTS_TITLE = 'Incident Investigation'
/** The CSS class of the members-only part of an incident page (the sign-up box signed out, the material signed in). */
export const INCIDENT_MEMBERS_ONLY_CLASS = 'incident-members-only'
export const INCIDENTS_DESCRIPTION = 'Real incidents at sea, told in a few minutes: a short video and a written summary of what happened and what to learn, based on official reports.'

/** The incident's short intro, as plain text for search results and share cards. */
export function incidentDescription(incident: Pick<PublishedIncidentSummary['course'], 'description' | 'subtitle'>) {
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
    openGraph: { type: 'website', siteName: `Sea N Shore · ${INCIDENTS_TITLE}`, title: INCIDENTS_TITLE, description: INCIDENTS_DESCRIPTION, url: INCIDENTS_PATH, images },
    twitter: { card: 'summary_large_image', title: INCIDENTS_TITLE, description: INCIDENTS_DESCRIPTION, images: images.map((image) => image.url) },
  }
}

/** The browser and share title of one incident page: "<title> · Incident Investigation". */
export function incidentPageTitle(title: string) {
  return `${title} · ${INCIDENTS_TITLE}`
}

/** One incident page: its own title, short intro, canonical address and cover for share previews. */
export function incidentMetadata(incident: PublishedIncidentSummary): Metadata {
  const { course } = incident
  const description = incidentDescription(course)
  const path = incidentPath(course.slug)
  const images = shareImages(course.thumbnailPath, course.title)
  const title = incidentPageTitle(course.title)
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: 'article',
      siteName: `Sea N Shore · ${INCIDENTS_TITLE}`,
      title,
      description,
      url: path,
      publishedTime: course.publishedAt,
      images,
    },
    twitter: { card: 'summary_large_image', title, description, images: images.map((image) => image.url) },
  }
}

/**
 * schema.org Article for one incident page (never Course, never a video address): not free to read without an account,
 * the members-only part named by its class. The same for every visitor.
 */
export function incidentJsonLd(incident: PublishedIncidentSummary) {
  const { course } = incident
  const origin = siteOrigin()
  const url = `${origin}${incidentPath(course.slug)}`
  const cover = courseCoverPath(course.thumbnailPath)
  const image = `${origin}${cover ?? BRAND_ICONS.ogImage}`
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: course.title.slice(0, 110),
    description: incidentDescription(course),
    image: [image],
    datePublished: course.publishedAt,
    url,
    mainEntityOfPage: url,
    inLanguage: course.language,
    author: { '@type': 'Organization', name: course.mentorName || 'Sea N Shore' },
    publisher: { '@type': 'Organization', name: 'Sea N Shore', url: origin },
    isPartOf: { '@type': 'CollectionPage', name: INCIDENTS_TITLE, url: `${origin}${INCIDENTS_PATH}` },
    ...(incident.facts.incidentType ? { about: incident.facts.incidentType } : {}),
    isAccessibleForFree: false,
    hasPart: { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: `.${INCIDENT_MEMBERS_ONLY_CLASS}` },
  }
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
