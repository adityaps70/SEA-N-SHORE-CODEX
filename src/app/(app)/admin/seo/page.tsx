import type { Metadata } from 'next'
import { AdminFilterBar, AdminPageHeader, AdminPanel } from '@/features/admin/components/admin-ui'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { DailyColumns } from '@/features/seo-dashboard/components/daily-columns'
import { changeFrom, countryName, MeterList, NUMBER, pathOf, SeoSection, StatTile } from '@/features/seo-dashboard/components/seo-ui'
import { GoogleConnectionPanel } from '@/features/seo-dashboard/components/google-connection-panel'
import { RefreshStatusPanel } from '@/features/seo-dashboard/components/refresh-status-panel'
import { loadGoogleConnectionStatus, loadSeoDashboard, parseRange, refreshRows, SEO_RANGES } from '@/features/seo-dashboard/dashboard'

export const metadata: Metadata = { title: 'SEO · Admin' }
export const dynamic = 'force-dynamic'

const APPEARANCE_LABELS: Record<string, string> = { JOB_LISTING: 'Google Jobs list', JOB_DETAILS: 'Google Jobs job page' }
const JOB_VERDICTS: Record<string, string> = { PASS: 'Accepted', PARTIAL: 'Accepted with warnings', FAIL: 'Not accepted' }
const DEVICE_LABELS: Record<string, string> = { mobile: 'Phone', desktop: 'Computer', tablet: 'Tablet' }
const WHEN = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

function percent(value: number) {
  return `${(value * 100).toFixed(1)}%`
}

function seconds(ms: number | null) {
  return ms === null ? '–' : `${(ms / 1000).toFixed(1)} s`
}

/**
 * SEO round 1 (10): Admin › SEO. How people find Sea N Shore: our own anonymous visit counts, Google search numbers,
 * Google's index status for our pages (with Google Jobs checks) and page speed. Google data is refreshed daily by the
 * worker; until Google is connected (and migration 0120 applied) the sections show sample data, marked as such.
 */
export default async function AdminSeoPage({ searchParams }: { searchParams: Promise<{ range?: string; visitors?: string; google?: string }> }) {
  await requireAdminAccess('platform')
  const params = await searchParams
  const range = parseRange(params.range)
  const signedOutOnly = params.visitors === 'signed-out'
  const [dashboard, google] = await Promise.all([loadSeoDashboard({ range, signedOutOnly }), loadGoogleConnectionStatus()])
  const { visits, search, indexing, pageSpeed } = dashboard
  const href = (next: { range?: number; visitors?: string }) => {
    const query = new URLSearchParams()
    const nextRange = next.range ?? range
    const nextVisitors = next.visitors ?? (signedOutOnly ? 'signed-out' : 'all')
    if (nextRange !== 28) query.set('range', String(nextRange))
    if (nextVisitors === 'signed-out') query.set('visitors', 'signed-out')
    const text = query.toString()
    return text ? `/admin/seo?${text}` : '/admin/seo'
  }
  const jobs = search.data.appearances.filter((row) => row.key.startsWith('JOB_'))
  const jobImpressions = jobs.reduce((sum, row) => sum + row.impressions, 0)
  const jobClicks = jobs.reduce((sum, row) => sum + row.clicks, 0)
  const lastSearchRefresh = dashboard.sync.find((state) => state.kind === 'search')?.lastOkAt
  const refreshes = refreshRows(dashboard.sync)
  const ranYet = (kind: 'search' | 'inspection' | 'pagespeed') => Boolean(refreshes.find((row) => row.kind === kind)?.lastRunAt)

  return (
    <div className="w-full max-w-5xl space-y-8">
      <AdminPageHeader
        title="SEO"
        description="How people find Sea N Shore: visits we count ourselves (no cookies), Google search numbers, Google’s index status for our pages, and page speed."
        meta={lastSearchRefresh ? `Google data refreshed ${WHEN.format(new Date(lastSearchRefresh))}` : undefined}
      />

      <div className="flex flex-wrap items-center gap-3">
        <AdminFilterBar label="Period" options={SEO_RANGES.map((days) => ({ href: href({ range: days }), label: `Last ${days} days`, active: days === range }))} />
        <AdminFilterBar label="Visitors" options={[
          { href: href({ visitors: 'all' }), label: 'All visitors', active: !signedOutOnly },
          { href: href({ visitors: 'signed-out' }), label: 'Signed-out only', active: signedOutOnly },
        ]} />
      </div>

      {!dashboard.tablesReady ? (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          The database update for this page (migration 0120) is not applied yet, so the sections below {search.sample ? 'show sample data' : 'have no data yet'}.
        </p>
      ) : null}
      {dashboard.notices.map((notice) => (
        <p key={notice} role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{notice}</p>
      ))}

      {/* SEO round 1 (10, fallback): the service account, or a connected Google account when Search Console refuses it. */}
      <GoogleConnectionPanel status={google} outcome={typeof params.google === 'string' ? params.google : undefined} />
      <RefreshStatusPanel rows={refreshes} properties={dashboard.searchProperties} />

      <SeoSection id="seo-visits" title="Visits" sample={visits.sample} empty={visits.empty ? 'No visits counted in this period yet.' : null}
        description={`Counted on our own server: no cookies, no IP addresses kept. A visitor is counted once a day. ${signedOutOnly ? 'Showing signed-out visitors only (new people, often from search).' : 'Includes signed-in members.'}`}>
        <div className="grid gap-3 sm:grid-cols-3">
          <StatTile label="Visitors" value={NUMBER.format(visits.data.totals.visitors)} hint={`Last ${range} days`} />
          <StatTile label="Page views" value={NUMBER.format(visits.data.totals.views)} />
          <StatTile label="Signed-out visitors" value={NUMBER.format(visits.data.totals.signedOutVisitors)}
            hint={visits.data.totals.visitors ? `${percent(visits.data.totals.signedOutVisitors / visits.data.totals.visitors)} of visitors` : undefined} />
        </div>
        <AdminPanel className="p-4">
          <h4 className="mb-3 text-sm font-semibold text-navy-950">Visitors per day</h4>
          <DailyColumns label="Visitors" unit="visitors" points={visits.data.days.map((day) => ({ day: day.day, value: day.visitors }))} />
        </AdminPanel>
        <div className="grid gap-3 lg:grid-cols-2">
          <MeterList title="Top pages" unit="visitors" rows={visits.data.pages.map((row) => ({ label: row.label, value: row.visitors, detail: `${NUMBER.format(row.views)} views` }))} />
          <MeterList title="Where visitors came from" unit="visitors" empty="No visits from other sites yet." rows={visits.data.sources.map((row) => ({ label: row.label === 'direct' ? 'Direct (typed, bookmark or app)' : row.label, value: row.visitors }))} />
          <MeterList title="Countries" unit="visitors" rows={visits.data.countries.map((row) => ({ label: countryName(row.label), value: row.visitors }))} />
          <MeterList title="Devices" unit="visitors" rows={visits.data.devices.map((row) => ({ label: DEVICE_LABELS[row.label] ?? row.label, value: row.visitors }))} />
        </div>
      </SeoSection>

      <SeoSection id="seo-search" title="Google search" sample={search.sample}
        empty={search.empty ? (ranYet('search')
          ? 'Google has no search numbers for these days yet.'
          : 'No Google search numbers yet. They appear after the first refresh, within about 10 minutes once Google is connected (or use Refresh now).') : null}
        description={`From Google Search Console, ${search.data.days[0]?.day ?? ''} to ${search.data.days.at(-1)?.day ?? ''} (Google’s numbers are about two days behind).`}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Clicks from Google" value={NUMBER.format(search.data.totals.clicks)} change={changeFrom(search.data.totals.clicks, search.data.previous.clicks)} />
          <StatTile label="Times shown in Google" value={NUMBER.format(search.data.totals.impressions)} change={changeFrom(search.data.totals.impressions, search.data.previous.impressions)} />
          <StatTile label="Click rate" value={percent(search.data.totals.ctr)} change={changeFrom(search.data.totals.ctr, search.data.previous.ctr)} />
          <StatTile label="Average position" value={search.data.totals.position === null ? '–' : String(search.data.totals.position)}
            change={changeFrom(search.data.totals.position, search.data.previous.position, false)} hint="1 is the top result" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <StatTile label="Shown in Google Jobs" value={NUMBER.format(jobImpressions)} hint="Job listings and job pages in Google’s job search" />
          <StatTile label="Clicks from Google Jobs" value={NUMBER.format(jobClicks)} />
        </div>
        <AdminPanel className="p-4">
          <h4 className="mb-3 text-sm font-semibold text-navy-950">Clicks from Google per day</h4>
          <DailyColumns label="Clicks" unit="clicks" points={search.data.days.map((day) => ({ day: day.day, value: day.clicks }))} />
        </AdminPanel>
        <div className="grid gap-3 lg:grid-cols-2">
          <MeterList title="What people searched for" unit="clicks" rows={search.data.queries.map((row) => ({ label: row.key, value: row.clicks, detail: `shown ${NUMBER.format(row.impressions)}, position ${row.position ?? '–'}` }))} />
          <MeterList title="Pages people clicked" unit="clicks" rows={search.data.pages.map((row) => ({ label: pathOf(row.key), value: row.clicks, detail: `shown ${NUMBER.format(row.impressions)}` }))} />
          <MeterList title="Search features" unit="shown" rows={search.data.appearances.map((row) => ({ label: APPEARANCE_LABELS[row.key] ?? row.key, value: row.impressions, detail: `${NUMBER.format(row.clicks)} clicks` }))} empty="No rich results yet." />
          <MeterList title="Searchers’ countries" unit="clicks" rows={search.data.countries.map((row) => ({ label: countryName(row.key), value: row.clicks }))} />
        </div>
      </SeoSection>

      <SeoSection id="seo-indexing" title="Google index" sample={indexing.sample}
        empty={indexing.empty ? (ranYet('inspection') ? 'No pages were checked in the last 30 days.' : 'No index checks yet. They start with the first refresh, about 300 pages a day.') : null}
        description="Google’s own answer for each public page (URL Inspection), checked about 300 pages a day, oldest check first. Job pages also show whether Google Jobs accepts their job data.">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile label="Pages checked (30 days)" value={NUMBER.format(indexing.data.checked)} />
          <StatTile label="In Google’s index" value={NUMBER.format(indexing.data.indexed)} hint={indexing.data.checked ? `${percent(indexing.data.indexed / indexing.data.checked)} of checked` : undefined} />
          <StatTile label="Job pages accepted by Google Jobs" value={NUMBER.format(indexing.data.jobPostingsValid)} />
          <StatTile label="Job pages with job-data problems" value={NUMBER.format(indexing.data.jobPostingsWithIssues)} />
        </div>
        <AdminPanel>
          <h4 className="px-4 pt-4 text-sm font-semibold text-navy-950">Pages to look at</h4>
          {indexing.data.problems.length === 0 ? <p className="p-4 text-sm text-muted">Every checked page is indexed with no problems.</p> : (
            <div className="overflow-x-auto">
              <table className="mt-2 w-full min-w-[36rem] text-left text-sm">
                <thead><tr className="border-b border-mist-100 text-xs text-muted"><th className="px-4 py-2 font-medium">Page</th><th className="px-4 py-2 font-medium">Google says</th><th className="px-4 py-2 font-medium">Google Jobs</th></tr></thead>
                <tbody>
                  {indexing.data.problems.map((problem) => (
                    <tr key={problem.url} className="border-b border-mist-100 last:border-0">
                      <td className="max-w-xs truncate px-4 py-2" title={problem.url}>{pathOf(problem.url)}</td>
                      <td className="px-4 py-2">{problem.error ? `Check failed (${problem.error})` : problem.coverageState ?? problem.verdict ?? '–'}</td>
                      <td className="px-4 py-2">{problem.jobPostingVerdict ? `${JOB_VERDICTS[problem.jobPostingVerdict] ?? problem.jobPostingVerdict}${problem.jobPostingIssues ? `, ${problem.jobPostingIssues} problem${problem.jobPostingIssues === 1 ? '' : 's'}` : ''}` : '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AdminPanel>
      </SeoSection>

      <SeoSection id="seo-speed" title="Page speed" sample={pageSpeed.sample}
        empty={pageSpeed.empty ? (ranYet('pagespeed') ? 'Google returned no page speed results yet. They are checked weekly.' : 'No page speed checks yet. They run with the first refresh, then weekly.') : null}
        description="Google PageSpeed Insights, checked weekly for the main page types. Score out of 100 (90+ is good); LCP is how long the main content takes to show (under 2.5 s is good).">
        <AdminPanel>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead><tr className="border-b border-mist-100 text-xs text-muted"><th className="px-4 py-2 font-medium">Page</th><th className="px-4 py-2 font-medium">Device</th><th className="px-4 py-2 text-right font-medium">Score</th><th className="px-4 py-2 text-right font-medium">LCP</th><th className="px-4 py-2 text-right font-medium">Layout shift</th><th className="px-4 py-2 text-right font-medium">Checked</th></tr></thead>
              <tbody>
                {pageSpeed.data.map((row) => (
                  <tr key={`${row.url}-${row.strategy}`} className="border-b border-mist-100 last:border-0">
                    <td className="px-4 py-2">{pathOf(row.url)}</td>
                    <td className="px-4 py-2">{row.strategy === 'mobile' ? 'Phone' : 'Computer'}</td>
                    <td className="px-4 py-2 text-right tabular-nums">
                      <span className="font-semibold">{row.performance ?? '–'}</span>
                      {row.performance !== null && row.previousPerformance !== null && row.performance !== row.previousPerformance
                        ? <span className="ml-1 text-xs text-muted">(was {row.previousPerformance})</span> : null}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">{seconds(row.lcpMs)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{row.cls ?? '–'}</td>
                    <td className="px-4 py-2 text-right">{row.checkedOn}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </AdminPanel>
      </SeoSection>
    </div>
  )
}
