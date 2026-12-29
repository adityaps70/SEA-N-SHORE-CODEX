import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AdminChip, AdminEmptyState, AdminPageHeader, AdminPanel, formatAdminDate, type AdminChipTone } from '@/features/admin/components/admin-ui'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { FoundingMemberAdminFinish, FoundingMemberAdminRefund, FoundingMemberSettingsForm } from '@/features/billing/components/founding-member-admin-controls'
import { FOUNDING_MEMBER_REFUND_DAYS } from '@/features/billing/founding-member'
import { createFoundingMemberRepository, type FoundingAdminOrder } from '@/features/billing/founding-member-repository'
import { siteSettingsRepository } from '@/features/site-settings/repository'
import { SITE_SETTING_DEFAULTS } from '@/features/site-settings/schemas'

export const metadata: Metadata = { title: 'Founding Members · Billing · Admin' }
export const dynamic = 'force-dynamic'

function orderState(order: FoundingAdminOrder): { label: string; tone: AdminChipTone } {
  if (order.status === 'refunded') return { label: 'Refunded', tone: 'neutral' }
  if (order.refundDueReason) return { label: order.refundStatus === 'failed' ? 'Refund failed' : 'Being returned', tone: 'warning' }
  if (order.refundStatus === 'requested' || order.refundStatus === 'pending') return { label: 'Refund pending', tone: 'warning' }
  if (order.refundStatus === 'failed') return { label: 'Refund failed', tone: 'warning' }
  if (order.accessRevokedAt) return { label: 'Access ended', tone: 'neutral' }
  if (!order.accessGrantedAt) return { label: 'Waiting to start', tone: 'warning' }
  return { label: 'Active', tone: 'success' }
}

function refundDaysLeft(order: FoundingAdminOrder, now: Date) {
  if (!order.paidAt) return null
  const left = new Date(order.paidAt).getTime() + FOUNDING_MEMBER_REFUND_DAYS * 86_400_000 - now.getTime()
  return left > 0 ? Math.ceil(left / 86_400_000) : 0
}

/**
 * Admin › Billing › Founding Members (owner, 29 Dec 2026): the switch, end date and number of places, the places left,
 * and every buyer with their invoice, refund and (for a buyer whose auto-pay could not be stopped yet) "Finish".
 */
export default async function AdminFoundingMembersPage() {
  try {
    await requireAdminAccess('platform')
  } catch (error) {
    if (error instanceof Error && error.message === 'admin_forbidden') notFound()
    throw error
  }
  const repository = createFoundingMemberRepository()
  const now = new Date()
  const [settings, orders, card] = await Promise.all([
    siteSettingsRepository.get('founding_member_plan').catch(() => SITE_SETTING_DEFAULTS.founding_member_plan),
    repository.adminOrders(200).catch((error: unknown) => {
      console.error('founding_member_admin_orders_unavailable', { code: (error as { code?: string } | null)?.code ?? null })
      return null
    }),
    repository.card(null, now),
  ])
  const kept = orders?.filter((order) => order.status === 'paid' && !order.refundDueReason) ?? []

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Founding Members"
        description="₹50,000 once, GST included: Creator Pro for life and the Founding Member badge. Sold on the website only. Members can ask for a full refund within 7 days; administrators can refund at any time."
      />

      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">Sale settings</h3>
        </div>
        <div className="p-4">
        <p className="mb-4 text-sm text-muted">
          {card.visible && card.status !== 'member'
            ? `${card.seatsLeft} of ${card.seatLimit} places left. ${card.status === 'sold_out' ? 'Shown as Sold out.' : ''}`
            : settings.enabled ? 'On, but past the end date or not yet readable: the card is hidden.' : 'Off: the card is hidden and checkout is refused.'}
        </p>
        <FoundingMemberSettingsForm initial={settings} />
        </div>
      </AdminPanel>

      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">Buyers ({kept.length} kept)</h3>
        </div>
        {orders === null ? (
          <p role="alert" className="p-4 text-sm text-red-700">The orders could not be loaded. Refresh in a minute.</p>
        ) : orders.length === 0 ? (
          <AdminEmptyState title="No buyers yet" description="Paid, returned and refunded orders show here." />
        ) : (
          <div className="overflow-x-auto px-4">
            <table className="w-full min-w-[48rem] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="py-2 pr-3">Buyer</th>
                  <th className="py-2 pr-3">Paid</th>
                  <th className="py-2 pr-3">State</th>
                  <th className="py-2 pr-3">Invoice</th>
                  <th className="py-2 pr-3">Refund window</th>
                  <th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-mist-100">
                {orders.map((order) => {
                  const state = orderState(order)
                  const daysLeft = refundDaysLeft(order, now)
                  const refundable = order.status === 'paid' && !order.refundDueReason && order.refundStatus !== 'requested' && order.refundStatus !== 'pending'
                  return (
                    <tr key={order.id} className="align-top">
                      <td className="py-3 pr-3">
                        {order.buyerSlug ? (
                          <Link href={`/profile/${order.buyerSlug}`} className="font-semibold text-ocean-700 hover:underline">{order.buyerName ?? 'Member'}</Link>
                        ) : (
                          <span className="font-semibold text-navy-950">{order.buyerName ?? 'Closed account'}</span>
                        )}
                        {order.secondPayment ? <p className="mt-1 text-xs font-semibold text-amber-800">Paid twice: return the second payment from Cashfree.</p> : null}
                      </td>
                      <td className="py-3 pr-3">{order.paidAt ? formatAdminDate(order.paidAt) : '—'}</td>
                      <td className="py-3 pr-3"><AdminChip tone={state.tone}>{state.label}</AdminChip></td>
                      <td className="py-3 pr-3">{order.invoiceNumber ?? '—'}</td>
                      <td className="py-3 pr-3">{order.status === 'paid' && daysLeft ? `${daysLeft} day${daysLeft === 1 ? '' : 's'} left` : 'Closed'}</td>
                      <td className="space-y-2 py-3">
                        {order.status === 'paid' && !order.accessGrantedAt && !order.refundDueReason ? <FoundingMemberAdminFinish orderId={order.id} /> : null}
                        {refundable ? <FoundingMemberAdminRefund orderId={order.id} /> : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </AdminPanel>
    </div>
  )
}
