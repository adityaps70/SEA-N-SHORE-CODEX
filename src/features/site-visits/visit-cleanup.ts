import { siteVisitsRepository } from './repository'
import { visitDay } from './visit-policy'

/** SEO round 1 (9): run hourly by the outbox worker. Day keys go after two days; visit rows after about a year. */
export const SITE_VISIT_CLEANUP_MS = 60 * 60 * 1000

export async function runSiteVisitCleanup(now = new Date(), repository = siteVisitsRepository) {
  try {
    return await repository.purge(visitDay(now))
  } catch (error) {
    // 42P01: the visits tables are not there yet (migration 0120).
    if ((error as { code?: string } | null)?.code === '42P01') return { keys: 0, visits: 0 }
    throw error
  }
}
