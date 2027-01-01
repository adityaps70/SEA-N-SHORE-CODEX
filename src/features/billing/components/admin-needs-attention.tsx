import Link from 'next/link'
import { AdminChip, AdminEmptyState, formatAdminDate } from '@/features/admin/components/admin-ui'
import { formatMoney } from '@/features/payments/currency'
import { NEEDS_ATTENTION_KIND_LABELS, type NeedsAttentionItem, type NeedsAttentionKind } from '../needs-attention'
import { INTERVAL_LABELS, PLAN_LABELS } from '../plans'
import { MarkNeedsAttentionChecked } from './admin-needs-attention-button'

const KIND_TONES: Record<NeedsAttentionKind, 'danger' | 'warning'> = {
  mandate_not_cancelled: 'danger',
  refund_review: 'warning',
  payment_late: 'warning',
  first_charge_moved: 'warning',
  short_payment: 'danger',
  lifetime_mandate: 'danger',
  founding_order_waiting: 'danger',
}

/** How many checked items are shown under "Checked" (the newest marks first). */
const CHECKED_SHOWN = 25

function ItemRow({ item }: { item: NeedsAttentionItem }) {
  const label = `${NEEDS_ATTENTION_KIND_LABELS[item.kind]} · ${item.subjectName}`
  return (
    <li className="grid gap-3 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-start" data-testid="needs-attention-item" data-key={item.key}>
      <div className="min-w-0">
        <Link href={item.subjectHref} className="font-semibold text-ocean-700 hover:underline">{item.subjectName}</Link>
        <p className="text-sm text-navy-800">{PLAN_LABELS[item.planCode]} {item.interval ? INTERVAL_LABELS[item.interval].adjective.toLowerCase() : 'Founding Member (lifetime)'}</p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          <AdminChip tone={KIND_TONES[item.kind]}>{NEEDS_ATTENTION_KIND_LABELS[item.kind]}</AdminChip>
          {item.environment === 'sandbox' ? <AdminChip tone="neutral">Sandbox</AdminChip> : null}
        </div>
        <p className="mt-1 text-sm text-navy-900">{item.reason}</p>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">Amount</dt>
        <dd className="font-medium text-navy-950">{formatMoney(item.amountMinor, 'INR')}</dd>
        <dt className="text-muted">Date</dt>
        <dd className="font-medium text-navy-950">{formatAdminDate(item.at)}</dd>
        <dt className="text-muted">{item.kind === 'founding_order_waiting' ? 'Cashfree order' : 'Cashfree id'}</dt>
        <dd className="break-all font-mono text-xs text-navy-900">{item.providerSubscriptionId}</dd>
        {item.checked ? (
          <>
            <dt className="text-muted">Checked</dt>
            <dd className="font-medium text-navy-950">{formatAdminDate(item.checked.at, true)} by {item.checked.byName}</dd>
          </>
        ) : null}
      </dl>
      <div className="lg:w-44">
        {item.checked ? null : <MarkNeedsAttentionChecked itemKey={item.key} label={label} />}
      </div>
    </li>
  )
}

/**
 * Admin › Billing › "Needs attention" (owner, 31 Dec): the open items, newest first, each with "Mark as checked", and
 * the items already checked (still true, but looked at). Read-only apart from the checked mark.
 */
export function AdminNeedsAttention({ list }: { list: { open: NeedsAttentionItem[]; checked: NeedsAttentionItem[] } | null }) {
  if (!list) {
    return <AdminEmptyState title="The list could not be loaded" description="Refresh the page to try again. Nothing was changed." />
  }
  const checked = [...list.checked].sort((a, b) => (b.checked?.at ?? '').localeCompare(a.checked?.at ?? '')).slice(0, CHECKED_SHOWN)
  return (
    <>
      {list.open.length ? (
        <ul className="divide-y divide-mist-100" aria-label="Billing items that need attention">
          {list.open.map((item) => <ItemRow key={item.key} item={item} />)}
        </ul>
      ) : (
        <AdminEmptyState title="Nothing needs attention" description="New cases appear here as soon as they happen." />
      )}
      {list.checked.length ? (
        <details className="border-t border-mist-100 px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold text-ocean-700 hover:underline">Checked ({list.checked.length})</summary>
          <ul className="mt-2 divide-y divide-mist-100" aria-label="Billing items marked as checked">
            {checked.map((item) => <ItemRow key={item.key} item={item} />)}
          </ul>
        </details>
      ) : null}
    </>
  )
}
