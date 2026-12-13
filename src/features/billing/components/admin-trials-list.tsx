import Link from 'next/link'
import { AdminChip, AdminEmptyState, formatAdminDate } from '@/features/admin/components/admin-ui'
import { adminPaymentStatus, paymentMethodLabel } from '../billing-view'
import { PLAN_LABELS, TRIAL_MONTHS } from '../plans'
import type { AdminTrialRow } from '../subscription-repository'
import { CHARGED_AFTER_AUTO_RENEW_OFF_LABEL, formatIstTime, MANDATE_STATUS_LABELS, type AdminTrialSummary } from '../trial-admin'
import { formatMoney } from '@/features/payments/currency'
import { AdminTrialControls } from './admin-billing-controls'

/**
 * Admin › Billing › Free trials (owner, 10 Dec): one row per trial with its type. An auto-pay trial also shows its
 * mandate, payment method, free-until date, first payment and when auto-renew was turned off; with the 48-hour refund
 * on, a first payment followed by auto-renew off within 48 hours is marked for a hand refund (there is no refund
 * button). Owner (13 Dec): a first payment taken after auto-renew had been turned off is marked "Charged after
 * auto-renew was turned off" whatever that switch says (no refund button either). Extend / End are offered only on a running no-payment trial (the server refuses auto-pay trials).
 */
export function AdminTrialsList({ rows, empty }: { rows: Array<{ row: AdminTrialRow; summary: AdminTrialSummary }>; empty: { title: string; description: string } }) {
  if (!rows.length) return <AdminEmptyState title={empty.title} description={empty.description} />
  return (
    <ul className="divide-y divide-mist-100" aria-label="Free trials">
      {rows.map(({ row, summary }) => {
        const { trial, subjectName, subjectHref, checkout } = row
        const autoPay = summary.autoPay
        const charge = autoPay?.firstCharge ?? null
        const chargeStatus = charge ? adminPaymentStatus(charge) : null
        const length = trial.terms === 'mandate' ? 'auto-pay trial' : `${TRIAL_MONTHS[trial.planCode]}-month trial`
        return (
          <li key={trial.id} className="grid gap-3 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-start">
            <div className="min-w-0">
              <Link href={subjectHref} className="font-semibold text-ocean-700 hover:underline">{subjectName}</Link>
              <p className="text-sm text-navy-800">{PLAN_LABELS[trial.planCode]} · {length}</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                <AdminChip tone={trial.terms === 'mandate' ? 'info' : 'neutral'}>{summary.typeLabel}</AdminChip>
                <AdminChip tone={summary.outcome.tone}>{summary.outcome.label}</AdminChip>
                {autoPay?.refundMarker ? <AdminChip tone="warning">Within 48 h of first payment — refund by hand if asked</AdminChip> : null}
                {autoPay?.chargedAfterOff ? <AdminChip tone="warning">{CHARGED_AFTER_AUTO_RENEW_OFF_LABEL}</AdminChip> : null}
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted">Started</dt>
              <dd className="font-medium text-navy-950">{formatAdminDate(trial.startedAt)}</dd>
              {autoPay ? (
                <>
                  <dt className="text-muted">Mandate</dt>
                  <dd className="font-medium text-navy-950">{checkout ? MANDATE_STATUS_LABELS[checkout.status].label : 'Not found'}</dd>
                  <dt className="text-muted">Method</dt>
                  <dd className="font-medium text-navy-950">{checkout ? paymentMethodLabel(checkout.paymentMethod) ?? 'Not reported yet' : '—'}</dd>
                  <dt className="text-muted">Free until</dt>
                  <dd className="font-medium text-navy-950">{formatAdminDate(autoPay.freeUntil)}</dd>
                  <dt className="text-muted">First payment due</dt>
                  <dd className="font-medium text-navy-950">{formatAdminDate(autoPay.firstChargeOn)}</dd>
                  <dt className="text-muted">First payment</dt>
                  <dd className="font-medium text-navy-950">
                    {charge && chargeStatus ? (
                      <>
                        {chargeStatus.label} · {formatMoney(charge.amountMinor, 'INR')}
                        {charge.status === 'success' ? <span className="block text-xs text-muted">{formatIstTime(autoPay.firstPaidAt)}</span> : null}
                        {charge.status === 'failed' && charge.failureReason ? <span className="block text-xs text-red-700">{charge.failureReason}</span> : null}
                      </>
                    ) : 'Not taken yet'}
                  </dd>
                  <dt className="text-muted">Auto-renew</dt>
                  <dd className="font-medium text-navy-950">
                    {autoPay.autoRenewOffAt ? <>Turned off<span className="block text-xs text-muted">{formatIstTime(autoPay.autoRenewOffAt)}</span></> : checkout && checkout.status !== 'replaced' ? 'On' : '—'}
                  </dd>
                </>
              ) : (
                <>
                  <dt className="text-muted">{trial.endedAt && !summary.running ? 'Ended' : 'Ends'}</dt>
                  <dd className="font-medium text-navy-950">{formatAdminDate(trial.endedAt && !summary.running ? trial.endedAt : trial.endsAt)}</dd>
                  {trial.extendedAt ? (
                    <>
                      <dt className="text-muted">Extended</dt>
                      <dd className="font-medium text-navy-950">{formatAdminDate(trial.extendedAt)}</dd>
                    </>
                  ) : null}
                </>
              )}
            </dl>
            <div className="lg:w-64">
              {summary.canChange ? (
                <AdminTrialControls trialId={trial.id} subjectName={subjectName} planLabel={PLAN_LABELS[trial.planCode]} endsOn={formatAdminDate(trial.endsAt)} />
              ) : trial.terms === 'mandate' && summary.running ? (
                <p className="text-xs leading-5 text-muted">Auto-pay trial: it ends on the first payment date set with Cashfree, so it can’t be extended or ended here. To stop it, cancel its subscription below.</p>
              ) : null}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
