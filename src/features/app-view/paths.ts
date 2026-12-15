/**
 * The "app view" (Dec 2026): the website pages the store apps open in their in-app browser, under /app-view, with no
 * site header or footer. The store apps sell nothing (Apple 3.1.1, Google Play billing), so in the app view a link to a
 * page that sells (pricing, checkout, plans, billing) is shown as its words only, never as a link. The wording of the
 * pages themselves is the same as on the website: both render the same content components.
 *
 * Everything that decides where a link goes in the app view is here, so it can be reviewed in one place.
 */

export const APP_VIEW_PREFIX = '/app-view'

/** Website pages that have an app-view copy, and its address. Links between them stay inside the app view. */
export const APP_VIEW_PAGES = {
  '/terms': '/app-view/terms',
  '/privacy': '/app-view/privacy',
  '/copyright': '/app-view/copyright',
  '/help': '/app-view/help',
  '/contact': '/app-view/contact',
} as const

export type AppViewSourcePath = keyof typeof APP_VIEW_PAGES

/**
 * Pages that sell, or lead straight to paying: the address itself or anything below it. In the app view a link to one
 * of these becomes plain text.
 */
export const SALES_PATH_PREFIXES = ['/pricing', '/checkout', '/plans', '/payments', '/settings/billing', '/billing', '/upgrade'] as const

function pathOf(href: string) {
  return href.split(/[?#]/, 1)[0] ?? ''
}

function sameSitePath(href: string): string | null {
  if (!href.startsWith('/') || href.startsWith('//')) return null
  return pathOf(href).replace(/\/+$/, '') || '/'
}

/** True for a same-site link to a page that sells (see SALES_PATH_PREFIXES). */
export function isSalesHref(href: string) {
  const path = sameSitePath(href)
  if (!path) return false
  const lower = path.toLowerCase()
  return SALES_PATH_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}/`))
}

export type AppViewLinkTarget = { kind: 'link'; href: string } | { kind: 'text' }

/** An email address or phone number to contact us, or a place on the same page: never a page. */
function staysALink(href: string) {
  return href.startsWith('#') || /^(mailto|tel):/i.test(href)
}

/**
 * Where a link goes in the app view (owner, 15 Dec): only to the other app-view pages. A link to a page with an
 * app-view copy goes to that copy (query string and fragment kept); email, phone and same-page links stay links; every
 * other link (a page that sells, any other website page, another site) becomes its words as plain text, so nothing in
 * the app view leads to the website's header and its Pricing link.
 */
export function appViewLinkTarget(href: string): AppViewLinkTarget {
  if (staysALink(href)) return { kind: 'link', href }
  if (isSalesHref(href)) return { kind: 'text' }
  const path = sameSitePath(href)
  if (path && path in APP_VIEW_PAGES) {
    return { kind: 'link', href: `${APP_VIEW_PAGES[path as AppViewSourcePath]}${href.slice(pathOf(href).length)}` }
  }
  if (path && (Object.values(APP_VIEW_PAGES) as string[]).includes(path)) {
    return { kind: 'link', href }
  }
  return { kind: 'text' }
}
