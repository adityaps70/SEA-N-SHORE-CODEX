import { AdminChip, AdminPanel } from '@/features/admin/components/admin-ui'
import { buttonClass } from '@/components/ui/interactive-styles'
import type { refreshRows } from '../dashboard'
import { refreshGoogleDataNowAction } from '../google-actions'

const WHEN = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

/**
 * SEO round 1 (10): when each Google refresh last ran and whether it worked, with "Refresh now". The worker checks
 * every 10 minutes; search numbers and index checks run daily, page speed weekly.
 */
export function RefreshStatusPanel({ rows, properties }: {
  rows: ReturnType<typeof refreshRows>
  properties: { main: string; previous: string[] } | null
}) {
  return (
    <AdminPanel className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-navy-950">Google refreshes</h3>
        <form action={refreshGoogleDataNowAction}>
          <button type="submit" className={buttonClass({ variant: 'secondary', size: 'sm' })}>Refresh now</button>
        </form>
      </div>
      <ul className="divide-y divide-mist-100 text-sm">
        {rows.map((row) => (
          <li key={row.kind} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="font-medium text-navy-950">{row.label} <span className="font-normal text-muted">({row.every})</span></span>
            <span className="flex items-center gap-2 text-muted">
              {row.requested ? <AdminChip tone="info">Requested, runs within 10 minutes</AdminChip>
                : !row.lastRunAt ? <AdminChip tone="neutral">Not run yet</AdminChip>
                : row.failed ? <AdminChip tone="warning">Last run failed</AdminChip>
                : row.partial ? <AdminChip tone="warning">Partly worked</AdminChip>
                : <AdminChip tone="success">Worked</AdminChip>}
              {row.lastRunAt ? <span>Last run {WHEN.format(new Date(row.lastRunAt))}</span> : null}
              {row.lastOkAt && row.lastOkAt !== row.lastRunAt ? <span>· last worked {WHEN.format(new Date(row.lastOkAt))}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      {properties ? (
        <p className="text-xs text-muted">
          Search numbers come from the Search Console property <code>{properties.main}</code>
          {properties.previous.length ? <>, plus <code>{properties.previous.join(', ')}</code> (the old address, added together until the move settles)</> : null}.
        </p>
      ) : null}
    </AdminPanel>
  )
}
