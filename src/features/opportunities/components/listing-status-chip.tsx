import type { ListingStatus } from '../options'
import { LISTING_STATUS_LABELS } from '../wording'

const TONES: Record<ListingStatus, string> = {
  draft: 'bg-mist-100 text-navy-900',
  submitted: 'bg-sky-50 text-sky-900',
  changes_requested: 'bg-amber-50 text-amber-900',
  rejected: 'bg-red-50 text-red-800',
  approved: 'bg-emerald-50 text-emerald-800',
  paused: 'bg-amber-50 text-amber-900',
  expired: 'bg-mist-100 text-navy-900',
  closed: 'bg-mist-100 text-navy-900',
  taken_down: 'bg-red-50 text-red-800',
}

export function ListingStatusChip({ status }: { status: ListingStatus }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-bold ${TONES[status]}`}>{LISTING_STATUS_LABELS[status]}</span>
}
