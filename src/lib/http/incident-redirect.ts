import { NextResponse, type NextRequest } from 'next/server'

/**
 * Incidents (owner, 26 Dec): an incident's old course addresses move to its own page for good (308), for incidents
 * only, never for a real course:
 *
 *   /learn/courses/<slug>                       → /learn/incidents/<slug>
 *   /learn/courses/<slug>/learn[/…][?…]         → /learn/incidents/<slug>   (the player; signed-in only before)
 *   /learn/courses/<slug>/preview/<lessonId>    → /learn/incidents/<slug>
 *
 * It runs in src/proxy.ts before the sign-in check, so a signed-out visitor following an old player link lands on the
 * incident page, not on sign-in. Whether a slug is a published incident is asked of the lookup src/proxy.ts installs
 * (one indexed read), kept for a minute per slug, either answer. Without a lookup, or when it fails, nothing is
 * redirected and the request goes on as before (the pages redirect too, as a fallback). Query strings are dropped.
 */

const COURSE_PATH = /^\/learn\/courses\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/learn(?:\/.*)?|\/preview\/[0-9a-f-]{36})?\/?$/

export type IncidentSlugLookup = (slug: string) => Promise<boolean>

let lookup: IncidentSlugLookup | null = null
const CACHE_TTL_MS = 60_000
const CACHE_MAX = 500
const cache = new Map<string, { at: number; incident: boolean }>()

/** Set once by src/proxy.ts (it owns the database import). */
export function setIncidentSlugLookup(next: IncidentSlugLookup | null) {
  lookup = next
  cache.clear()
}

/** The incident slug an old course address points at, if the address has that shape (no lookup). */
export function incidentCandidateSlug(pathname: string): string | null {
  const match = COURSE_PATH.exec(pathname)
  return match && match[1]!.length <= 120 ? match[1]! : null
}

async function isIncident(slug: string, now: number) {
  const hit = cache.get(slug)
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.incident
  const incident = await lookup!(slug)
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!)
  cache.set(slug, { at: now, incident })
  return incident
}

/** A permanent redirect to the incident page, or null to let the request go on. Never throws. */
export async function incidentRedirect(request: Pick<NextRequest, 'method' | 'nextUrl' | 'url'>, now = Date.now()): Promise<NextResponse | null> {
  if (!lookup || (request.method !== 'GET' && request.method !== 'HEAD')) return null
  const slug = incidentCandidateSlug(request.nextUrl.pathname)
  if (!slug) return null
  try {
    if (!await isIncident(slug, now)) return null
  } catch {
    return null
  }
  return NextResponse.redirect(new URL(`/learn/incidents/${slug}`, request.url), 308)
}
