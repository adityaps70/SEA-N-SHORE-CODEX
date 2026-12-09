import sanitizeHtml from 'sanitize-html'

/**
 * SEO round 1 (8): guide bodies are HTML from the admin editor. Sanitized with an allow-list before saving and again
 * before rendering: headings h2–h3 (the page title is the only h1), paragraphs, lists, quotes, tables, bold and
 * italics, and links to http(s) and mailto. No images inside the body (the guide has a cover), no scripts, styles,
 * classes, iframes or event handlers. Outside links open in a new tab with rel="noopener noreferrer nofollow", except
 * links to Sea N Shore itself, which stay followed.
 */
const ALLOWED_TAGS = [
  'p', 'br', 'h2', 'h3', 'strong', 'b', 'em', 'i', 'u', 's', 'a', 'ul', 'ol', 'li', 'blockquote', 'hr',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
]

function isOwnSite(href: string, siteHost: string | null) {
  if (href.startsWith('/') && !href.startsWith('//')) return true
  try {
    const url = new URL(href)
    return Boolean(siteHost) && url.host === siteHost
  } catch {
    return false
  }
}

export function sanitizeGuideHtml(html: string, siteHost: string | null = null) {
  return sanitizeHtml(html, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { a: ['href', 'target', 'rel'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'] },
    allowedSchemes: ['https', 'http', 'mailto'],
    allowProtocolRelative: false,
    nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'iframe', 'object', 'embed'],
    transformTags: {
      h1: 'h2',
      h4: 'h3',
      h5: 'h3',
      h6: 'h3',
      a: (tagName, attributes) => {
        const href = (attributes.href ?? '').trim()
        // A link with a refused scheme (javascript:, data:, …) loses its address below, so it keeps nothing.
        const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]?.toLowerCase()
        if (!href || (scheme && !['http', 'https', 'mailto'].includes(scheme))) return { tagName, attribs: {} }
        const attribs: Record<string, string> = isOwnSite(href, siteHost)
          ? { href }
          : { href, target: '_blank', rel: 'noopener noreferrer nofollow' }
        return { tagName, attribs }
      },
    },
  }).trim()
}

/** Plain text of a guide body, for word counts and descriptions. */
export function guidePlainText(html: string) {
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).replace(/\s+/g, ' ').trim()
}

/** Reading time in whole minutes (about 220 words a minute), at least 1. */
export function guideReadingMinutes(html: string) {
  const words = guidePlainText(html).split(' ').filter(Boolean).length
  return Math.max(1, Math.round(words / 220))
}
