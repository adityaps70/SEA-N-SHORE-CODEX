import type { FoundingMemberOwnOrder } from '../founding-member-repository'
import { FoundingMemberRefundButton } from './founding-member-refund-button'

const DATE = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })

export function foundingDate(iso: string) {
  return DATE.format(new Date(iso))
}

/** The buyer's own Founding Member plan in Plan & billing: since when, the invoice, and the refund while it is open. */
export function FoundingMemberPlanStatus({ order }: { order: FoundingMemberOwnOrder | null }) {
  if (!order) {
    return <p className="text-sm leading-6 text-navy-950">You are a Founding Member: Creator Pro for life.</p>
  }
  return (
    <div className="space-y-3 rounded-xl border border-amber-100 bg-white/80 p-4">
      <p className="text-sm font-semibold leading-6 text-navy-950">
        {order.accessStarted
          ? `You are a Founding Member since ${foundingDate(order.paidAt)}: Creator Pro for life.`
          : 'Payment received. We are stopping your monthly or yearly auto-pay, then your Founding Member plan starts. You keep Creator Pro meanwhile.'}
      </p>
      {order.refundStatus === 'requested' || order.refundStatus === 'pending' ? (
        <p role="status" className="text-sm leading-6 text-muted">Your full refund is on its way. The plan ends once the payment partner confirms it.</p>
      ) : null}
      {order.invoiceId ? (
        <a href={`/api/learn/invoices/${order.invoiceId}`} className="inline-flex text-sm font-bold text-ocean-700 underline-offset-2 hover:underline">
          Download your GST invoice (PDF)
        </a>
      ) : null}
      {order.refundable ? <FoundingMemberRefundButton orderId={order.id} refundUntilLabel={foundingDate(order.refundUntil)} /> : null}
    </div>
  )
}
