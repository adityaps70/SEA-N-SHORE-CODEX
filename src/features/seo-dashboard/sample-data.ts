import type { SiteVisitReport } from '@/features/site-visits/repository'
import type { IndexingReport, PageSpeedResult, SearchReport } from './repository'

/**
 * SEO round 1 (10): made-up numbers so the dashboard can be seen before Google is connected and before the visits
 * table exists. Every section showing these is marked "Sample data" on the page. Fixed (seeded), so the page does not
 * change between loads.
 */
function seeded(seed: number) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

function daysBetween(from: string, to: string) {
  const days: string[] = []
  for (let time = Date.parse(`${from}T00:00:00Z`); time <= Date.parse(`${to}T00:00:00Z`); time += 86_400_000) {
    days.push(new Date(time).toISOString().slice(0, 10))
  }
  return days
}

const SAMPLE_PAGES = ['/', '/jobs', '/learn', '/guides', '/learn/courses/sample-course', '/jobs/(a job)', '/organizations/sample-company', '/pricing']
const SAMPLE_QUERIES = ['sea n shore', 'sea and shore jobs', 'maritime jobs india', 'seanshore', 'merchant navy jobs', 'sea shore careers', 'chief officer vacancy', 'shipping company jobs mumbai']

export function sampleVisitReport(from: string, to: string): SiteVisitReport {
  const random = seeded(7)
  const days = daysBetween(from, to).map((day, index) => {
    const visitors = Math.round(120 + index * 1.5 + random() * 60 + (new Date(day).getUTCDay() % 6 === 0 ? -30 : 0))
    return { day, visitors, views: Math.round(visitors * (2.1 + random() * 0.6)) }
  })
  const visitors = days.reduce((sum, day) => sum + day.visitors, 0)
  const views = days.reduce((sum, day) => sum + day.views, 0)
  const share = (weights: number[], labels: string[]) => labels.map((label, index) => ({
    label,
    visitors: Math.round(visitors * weights[index]!),
    views: Math.round(views * weights[index]!),
  }))
  return {
    from,
    to,
    totals: { visitors, views, signedOutVisitors: Math.round(visitors * 0.68) },
    days,
    pages: share([0.31, 0.22, 0.12, 0.08, 0.07, 0.06, 0.05, 0.03], SAMPLE_PAGES),
    sources: share([0.41, 0.12, 0.07, 0.04, 0.03], ['google.com', 'linkedin.com', 'bing.com', 'facebook.com', 'instagram.com']),
    countries: share([0.71, 0.07, 0.05, 0.04, 0.03], ['IN', 'AE', 'SG', 'PH', 'GB']),
    devices: share([0.74, 0.23, 0.03], ['mobile', 'desktop', 'tablet']),
  }
}

export function sampleSearchReport(from: string, to: string): SearchReport {
  const random = seeded(11)
  const days = daysBetween(from, to).map((day, index) => {
    const impressions = Math.round(900 + index * 12 + random() * 300)
    return { day, impressions, clicks: Math.round(impressions * (0.035 + random() * 0.01)) }
  })
  const clicks = days.reduce((sum, day) => sum + day.clicks, 0)
  const impressions = days.reduce((sum, day) => sum + day.impressions, 0)
  const rows = (keys: string[], weights: number[], positionFrom: number) => keys.map((key, index) => ({
    key,
    clicks: Math.round(clicks * weights[index]!),
    impressions: Math.round(impressions * weights[index]! * (1.2 + index * 0.3)),
    position: Number((positionFrom + index * 1.7).toFixed(1)),
  }))
  return {
    totals: { clicks, impressions, ctr: clicks / impressions, position: 14.2 },
    previous: { clicks: Math.round(clicks * 0.86), impressions: Math.round(impressions * 0.9), ctr: (clicks * 0.86) / (impressions * 0.9), position: 15.8 },
    days,
    queries: rows(SAMPLE_QUERIES, [0.24, 0.13, 0.09, 0.08, 0.06, 0.04, 0.03, 0.02], 1.3),
    pages: rows(SAMPLE_PAGES, [0.3, 0.25, 0.1, 0.08, 0.07, 0.06, 0.04, 0.02], 2.1),
    appearances: rows(['JOB_LISTING', 'JOB_DETAILS'], [0.18, 0.06], 6.4),
    countries: rows(['IND', 'ARE', 'SGP', 'PHL', 'GBR'], [0.72, 0.07, 0.05, 0.04, 0.03], 9.5),
  }
}

export function sampleIndexingReport(): IndexingReport {
  const now = new Date('2026-12-09T06:00:00.000Z').toISOString()
  return {
    checked: 412,
    indexed: 351,
    notIndexed: 61,
    jobPostingsValid: 198,
    jobPostingsWithIssues: 4,
    problems: [
      { url: '/jobs/(sample job)', verdict: 'NEUTRAL', coverageState: 'Discovered - currently not indexed', indexingState: 'INDEXING_ALLOWED', googleCanonical: null, lastCrawlAt: null, jobPostingVerdict: null, jobPostingIssues: 0, error: null, inspectedAt: now },
      { url: '/learn/courses/(sample course)', verdict: 'NEUTRAL', coverageState: 'Crawled - currently not indexed', indexingState: 'INDEXING_ALLOWED', googleCanonical: null, lastCrawlAt: now, jobPostingVerdict: null, jobPostingIssues: 0, error: null, inspectedAt: now },
      { url: '/jobs/(another sample job)', verdict: 'PASS', coverageState: 'Submitted and indexed', indexingState: 'INDEXING_ALLOWED', googleCanonical: null, lastCrawlAt: now, jobPostingVerdict: 'PARTIAL', jobPostingIssues: 1, error: null, inspectedAt: now },
    ],
  }
}

export function samplePageSpeed(): Array<PageSpeedResult & { previousPerformance: number | null }> {
  const row = (url: string, strategy: 'mobile' | 'desktop', performance: number, previous: number, lcpMs: number) => ({
    url, strategy, checkedOn: '2026-12-07', performance, lcpMs, cls: 0.02, inpMs: strategy === 'mobile' ? 180 : 90, tbtMs: strategy === 'mobile' ? 260 : 40, previousPerformance: previous,
  })
  return [
    row('/', 'mobile', 71, 64, 3100), row('/', 'desktop', 94, 92, 1200),
    row('/jobs', 'mobile', 78, 77, 2600), row('/jobs', 'desktop', 96, 96, 900),
    row('/learn', 'mobile', 74, 70, 2900), row('/learn', 'desktop', 93, 93, 1100),
  ]
}

/**
 * Empty reports: what a section shows on the live site when there are no numbers yet. Sample data is only ever shown
 * outside production and before the tables exist; production shows these (with a "no data yet" note) instead.
 */
export function emptyVisitReport(from: string, to: string): SiteVisitReport {
  return {
    from,
    to,
    totals: { visitors: 0, views: 0, signedOutVisitors: 0 },
    days: daysBetween(from, to).map((day) => ({ day, visitors: 0, views: 0 })),
    pages: [],
    sources: [],
    countries: [],
    devices: [],
  }
}

export function emptySearchReport(from: string, to: string): SearchReport {
  const none = { clicks: 0, impressions: 0, ctr: 0, position: null }
  return {
    totals: none,
    previous: none,
    days: daysBetween(from, to).map((day) => ({ day, clicks: 0, impressions: 0 })),
    queries: [],
    pages: [],
    appearances: [],
    countries: [],
  }
}

export function emptyIndexingReport(): IndexingReport {
  return { checked: 0, indexed: 0, notIndexed: 0, jobPostingsValid: 0, jobPostingsWithIssues: 0, problems: [] }
}
