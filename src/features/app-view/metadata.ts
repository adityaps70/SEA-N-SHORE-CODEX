import type { Metadata } from 'next'

/** Kept out of search results, so the app-view copies never compete with the website pages (and not in the sitemap). */
export const APP_VIEW_ROBOTS = { index: false, follow: false } as const

/** Metadata for an app-view page: its title and noindex. No canonical: a noindex page should not name one. */
export function appViewMetadata(title: string): Metadata {
  return { title, robots: APP_VIEW_ROBOTS }
}
