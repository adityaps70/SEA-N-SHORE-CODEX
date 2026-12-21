/**
 * Admin › All posts: the web links written in a post, so a moderator sees where they go. Posts have no stored link
 * previews (the website only turns links in the text into links), and the page fetches nothing from other sites.
 * Only addresses starting http://, https:// or www. are listed; trailing punctuation is left off.
 */
export type AllPostsLink = { href: string; host: string; text: string }

const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi
const TRAILING = /[.,;:!?)\]}'"]+$/

/** At most this many links per post (the text itself still shows them all). */
export const ALL_POSTS_MAX_LINKS = 10

export function linksInPost(body: string): AllPostsLink[] {
  const links: AllPostsLink[] = []
  const seen = new Set<string>()
  for (const match of body.matchAll(LINK)) {
    const text = match[0].replace(TRAILING, '')
    const href = /^www\./i.test(text) ? `https://${text}` : text
    let host: string
    try {
      const url = new URL(href)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
      host = url.hostname.replace(/^www\./i, '').toLowerCase()
    } catch {
      continue
    }
    if (!host || seen.has(href)) continue
    seen.add(href)
    links.push({ href, host, text })
    if (links.length >= ALL_POSTS_MAX_LINKS) break
  }
  return links
}
