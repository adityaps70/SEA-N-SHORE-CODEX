import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AdminChip, AdminEmptyState, AdminPageHeader, AdminPanel, formatAdminDate, type AdminChipTone } from '@/features/admin/components/admin-ui'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { PlanCouponForm, PlanCouponToggle } from '@/features/billing/components/admin-coupon-controls'
import { planCouponRepository, type AdminCouponRow } from '@/features/billing/plan-coupon-repository'
import { couponLabel, couponPlanLabels, couponUseTermsLine } from '@/features/billing/plan-coupons'
import { INTERVAL_LABELS, PLAN_LABELS } from '@/features/billing/plans'

export const metadata: Metadata = { title: 'Coupons · Billing · Admin' }
export const dynamic = 'force-dynamic'

function couponState(coupon: AdminCouponRow, now: Date): { label: string; tone: AdminChipTone } {
  if (coupon.disabledAt) return { label: 'Off', tone: 'neutral' }
  if (coupon.validFrom && Date.parse(coupon.validFrom) > now.getTime()) return { label: 'Not started', tone: 'info' }
  if (coupon.validUntil && Date.parse(coupon.validUntil) <= now.getTime()) return { label: 'Ended', tone: 'neutral' }
  if (coupon.usageLimit !== null && coupon.uses >= coupon.usageLimit) return { label: 'Used up', tone: 'warning' }
  return { label: 'On', tone: 'success' }
}

const useStatus: Record<string, { label: string; tone: AdminChipTone }> = {
  created: { label: 'Setting up', tone: 'info' },
  pending_approval: { label: 'Bank approving', tone: 'info' },
  active: { label: 'Approved', tone: 'success' },
  on_hold: { label: 'Approved (payment failed)', tone: 'warning' },
  failed: { label: 'Not approved', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  ended: { label: 'Ended', tone: 'neutral' },
  replaced: { label: 'Replaced', tone: 'neutral' },
  paused: { label: 'Paused', tone: 'warning' },
}

/**
 * Admin › Billing › Coupons (owner, 30 Nov): create codes for Creator Pro and Organization Pro, switch them on or off,
 * and see every use. A coupon gives free time before the first payment (Part A) or a percentage off the first N
 * payments, charged by Sea N Shore (Part B, with discounted payments left per use); paying members' prices never change.
 */
export default async function AdminCouponsPage() {
  try {
    await requireAdminAccess('platform')
  } catch (error) {
    if (error instanceof Error && error.message === 'admin_forbidden') notFound()
    throw error
  }
  const [coupons, uses] = await Promise.all([planCouponRepository.list(), planCouponRepository.listUses(200)])
  const now = new Date()

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Coupons"
        description="Codes members enter before setting up auto-pay for Creator Pro or Organization Pro. A coupon gives free time first, or a percentage off the first payments; the plan price is charged after it. Paying members' prices never change."
        meta={`${coupons.length} coupon${coupons.length === 1 ? '' : 's'}`}
      />
      <p className="text-sm"><Link href="/admin/billing" className="font-semibold text-ocean-700 hover:underline">← Billing</Link></p>

      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">New coupon</h3>
          <p className="text-sm text-muted">One coupon per subscription. A use counts while the member is setting up auto-pay and for good once it is approved.</p>
        </div>
        <PlanCouponForm />
      </AdminPanel>

      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">Coupons</h3>
        </div>
        {coupons.length ? (
          <ul className="divide-y divide-mist-100">
            {coupons.map((coupon) => {
              const state = couponState(coupon, now)
              return (
                <li key={coupon.id} className="grid gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                  <div className="min-w-0 space-y-1">
                    <p className="flex flex-wrap items-center gap-2 font-semibold text-navy-950">
                      {coupon.code} <AdminChip tone={state.tone}>{state.label}</AdminChip>
                      {coupon.newSubscribersOnly ? <AdminChip tone="info">New subscribers only</AdminChip> : null}
                    </p>
                    <p className="text-sm text-navy-800">
                      {couponLabel(coupon)} · {couponPlanLabels(coupon)} · {coupon.intervals.map((interval) => INTERVAL_LABELS[interval].adjective.toLowerCase()).join(', ')}
                    </p>
                    <p className="text-xs text-muted">
                      Uses: {coupon.uses}{coupon.usageLimit !== null ? ` of ${coupon.usageLimit}` : ''} ({coupon.activeUses} approved)
                      {coupon.perSubjectLimit !== null ? ` · ${coupon.perSubjectLimit} per member or organization` : ' · no limit per member'}
                      {coupon.validFrom ? ` · from ${formatAdminDate(coupon.validFrom)}` : ''}
                      {coupon.validUntil ? ` · until ${formatAdminDate(coupon.validUntil)}` : ''}
                      {coupon.note ? ` · ${coupon.note}` : ''}
                    </p>
                  </div>
                  <PlanCouponToggle id={coupon.id} code={coupon.code} disabled={Boolean(coupon.disabledAt)} />
                </li>
              )
            })}
          </ul>
        ) : (
          <AdminEmptyState title="No coupons yet" description="Create one above." />
        )}
      </AdminPanel>

      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">Uses</h3>
          <p className="text-sm text-muted">Newest first. An unfinished setup frees its use after a day (a week while a bank is approving).</p>
        </div>
        {uses.length ? (
          <ul className="divide-y divide-mist-100">
            {uses.map((use) => {
              const status = useStatus[use.checkoutStatus] ?? { label: use.checkoutStatus, tone: 'neutral' as AdminChipTone }
              return (
                <li key={use.id} className="grid gap-1 px-4 py-3 sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:items-center sm:gap-4">
                  <span className="text-sm font-semibold text-navy-950">{use.code}</span>
                  <span className="min-w-0 text-sm text-navy-800">
                    {use.subjectName} ({use.subjectKind}) · {PLAN_LABELS[use.planCode]} {INTERVAL_LABELS[use.interval].adjective.toLowerCase()} · used {formatAdminDate(use.usedAt)} · {couponUseTermsLine(use, formatAdminDate)}
                  </span>
                  <AdminChip tone={status.tone}>{status.label}</AdminChip>
                </li>
              )
            })}
          </ul>
        ) : (
          <AdminEmptyState title="No uses yet" />
        )}
      </AdminPanel>
    </div>
  )
}
