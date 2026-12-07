import { Info } from 'lucide-react'
import { AUTO_PAY_SETUP_TITLE, autoPaySetupLines, type FirstChargeNotice } from '../checkout-messages'

type SetupProps = {
  notice: FirstChargeNotice
  authorization: boolean
  /** On the list of lines (the end-to-end checks read it). */
  testId?: string
}

/**
 * Owner (7 Dec): "What you'll see when you set up auto-pay": the ₹1 check, the limit the UPI app shows, and when the
 * first real payment is taken, worked out for the exact plan, interval, trial and coupon (autoPaySetupLines). Shown
 * right above the "Set up auto-pay" button and before Cashfree opens.
 */
export function AutoPaySetupBox(props: SetupProps) {
  return (
    <div className="rounded-2xl border border-ocean-200 bg-ocean-50/60 p-4">
      <div className="flex items-start gap-3">
        <Info aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ocean-700" />
        <div className="min-w-0">
          <p className="text-sm font-bold text-navy-950">{AUTO_PAY_SETUP_TITLE}</p>
          <AutoPaySetupList {...props} className="mt-1" />
        </div>
      </div>
    </div>
  )
}

/** The same lines without the box, inside a notice that already has one (the "Auto-pay setup not finished" panel). */
export function AutoPaySetupList({ notice, authorization, testId, className = '' }: SetupProps & { className?: string }) {
  return (
    <ol className={`list-decimal space-y-1 pl-5 text-sm leading-6 text-navy-900 ${className}`} data-testid={testId}>
      {autoPaySetupLines(notice, authorization).map((line) => <li key={line}>{line}</li>)}
    </ol>
  )
}
