import type { ReactNode } from 'react'
import { AdminChip, AdminPanel } from '@/features/admin/components/admin-ui'

/** SEO round 1 (10): small display pieces for Admin › SEO (server-rendered). */
export const NUMBER = new Intl.NumberFormat('en-IN')
const REGION = new Intl.DisplayNames(['en'], { type: 'region' })

/** Search Console gives countries as three-letter codes; these are the ones seafarers and employers most often come from. */
const ALPHA3: Record<string, string> = {
  IND: 'IN', ARE: 'AE', SGP: 'SG', PHL: 'PH', GBR: 'GB', USA: 'US', SAU: 'SA', QAT: 'QA', OMN: 'OM', KWT: 'KW', BHR: 'BH',
  LKA: 'LK', BGD: 'BD', PAK: 'PK', NPL: 'NP', MYS: 'MY', IDN: 'ID', CHN: 'CN', HKG: 'HK', JPN: 'JP', KOR: 'KR', AUS: 'AU',
  NZL: 'NZ', CAN: 'CA', DEU: 'DE', NLD: 'NL', NOR: 'NO', GRC: 'GR', CYP: 'CY', MLT: 'MT', UKR: 'UA', RUS: 'RU', TUR: 'TR',
  EGY: 'EG', NGA: 'NG', ZAF: 'ZA', MMR: 'MM', VNM: 'VN', THA: 'TH',
}

export function countryName(code: string) {
  if (!code) return 'Unknown'
  if (code.length === 3) code = ALPHA3[code.toUpperCase()] ?? code
  if (code.length !== 2) return code
  try {
    return REGION.of(code) ?? code
  } catch {
    return code
  }
}

export function pathOf(url: string) {
  try {
    return /^https?:\/\//.test(url) ? new URL(url).pathname : url
  } catch {
    return url
  }
}

/** `empty`: a note shown instead of the section's charts when there are no real numbers yet (never sample data on the live site). */
export function SeoSection({ id, title, description, sample, empty, children }: { id: string; title: string; description: string; sample: boolean; empty?: string | null; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`${id}-heading`} className="text-lg font-bold text-navy-950">{title}</h3>
        {sample ? <AdminChip tone="warning">Sample data</AdminChip> : null}
      </div>
      <p className="-mt-2 max-w-3xl text-sm text-muted">{description}</p>
      {empty ? <p role="status" className="rounded-xl border border-mist-100 bg-white p-4 text-sm text-muted">{empty}</p> : children}
    </section>
  )
}

/** A KPI tile: the value leads, the label follows; an optional change against the previous period. */
export function StatTile({ label, value, change, hint }: { label: string; value: string; change?: { text: string; good: boolean | null } | null; hint?: string }) {
  return (
    <div className="rounded-xl border border-mist-100 bg-white p-4">
      <p className="text-sm text-muted">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-navy-950">{value}</p>
      {change ? (
        <p className={`mt-0.5 text-xs font-semibold ${change.good === null ? 'text-muted' : change.good ? 'text-emerald-800' : 'text-red-800'}`}>
          {change.good === null ? '' : change.good ? '▲ ' : '▼ '}{change.text}
        </p>
      ) : null}
      {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
    </div>
  )
}

/** Change from the previous period, as a percentage. `higherIsBetter` false for average position. */
export function changeFrom(current: number | null, previous: number | null, higherIsBetter = true) {
  if (current === null || previous === null || previous === 0) return null
  const delta = (current - previous) / previous
  if (Math.abs(delta) < 0.005) return { text: 'Same as the period before', good: null }
  const better = higherIsBetter ? delta > 0 : delta < 0
  return { text: `${Math.abs(delta * 100).toFixed(0)}% ${delta > 0 ? 'higher' : 'lower'} than the period before`, good: better }
}

/** Ranked rows: name, a bar in one hue (largest first) and the figure. The figures are text, so no hover is needed. */
export function MeterList({ title, rows, unit, empty = 'Nothing yet.' }: { title: string; rows: Array<{ label: string; value: number; detail?: string }>; unit: string; empty?: string }) {
  const max = Math.max(1, ...rows.map((row) => row.value))
  return (
    <AdminPanel className="p-4">
      <h4 className="text-sm font-semibold text-navy-950">{title}</h4>
      {rows.length === 0 ? <p className="mt-2 text-sm text-muted">{empty}</p> : (
        <ol className="mt-3 space-y-2.5">
          {rows.map((row) => (
            <li key={row.label} className="grid gap-1">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-navy-900" title={row.label}>{row.label}</span>
                <span className="shrink-0 tabular-nums text-navy-950"><span className="font-semibold">{NUMBER.format(row.value)}</span> <span className="text-xs text-muted">{unit}{row.detail ? ` · ${row.detail}` : ''}</span></span>
              </div>
              <div className="h-1.5 rounded-full bg-mist-100" aria-hidden="true">
                <div className="h-1.5 rounded-full bg-navy-900" style={{ width: `${Math.max(1, (row.value / max) * 100)}%` }} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </AdminPanel>
  )
}
