'use client'

import { useId, useState } from 'react'
import { useRouter } from 'next/navigation'
import { GatewayCheckoutButton } from '@/features/payments/components/gateway-checkout-button'
import { CheckoutBillingFields } from '@/features/tax/components/checkout-billing-fields'
import { billingRefusalMessage, resolveOrderBilling, type BillingInput } from '@/features/tax/billing'
import { confirmFoundingMemberPaymentAction, startFoundingMemberCheckoutAction } from '../founding-member-actions'
import { FOUNDING_CURRENT_PLAN_NOTE, foundingCurrentPlanLine, type FoundingCurrentPlan } from '../founding-member-current-plan'
import {
  FOUNDING_MEMBER_TERMS,
  FOUNDING_MEMBER_TERMS_ACCEPT_LABEL,
  FOUNDING_MEMBER_TERMS_DRAFT,
  FOUNDING_MEMBER_TERMS_TITLE,
  FOUNDING_MEMBER_TERMS_VERSION,
} from '../founding-member-terms'

/**
 * Buying the Founding Member plan in Plan & billing: billing details for the GST invoice, the terms (what lifetime
 * means and the refund rule) with a box to tick, then Cashfree's checkout. Pay stays disabled until the box is ticked;
 * the server checks the box and the terms version again.
 */
export function FoundingMemberCheckout({
  paymentsConfigured,
  blockedMessage = null,
  currentPlan = null,
}: {
  paymentsConfigured: boolean
  blockedMessage?: string | null
  /** The member's Creator Pro plan now, if any: named above Pay (owner, 29 Dec 2026). None for members without a plan. */
  currentPlan?: FoundingCurrentPlan | null
}) {
  const router = useRouter()
  const id = useId()
  const [billing, setBilling] = useState<BillingInput>({})
  const [billingError, setBillingError] = useState<string | null>(null)
  const [accepted, setAccepted] = useState(false)

  return (
    <div className="space-y-4">
      <CheckoutBillingFields
        currency="INR"
        value={billing}
        onChange={(next) => {
          setBilling(next)
          setBillingError(null)
        }}
        error={billingError}
      />

      <section aria-labelledby={`${id}-terms`} className="rounded-xl border border-mist-200 bg-white p-4">
        <h3 id={`${id}-terms`} className="text-sm font-bold text-navy-950">{FOUNDING_MEMBER_TERMS_TITLE}</h3>
        {FOUNDING_MEMBER_TERMS_DRAFT ? (
          <p className="mt-1 text-xs font-semibold text-amber-800">Draft wording: the final terms will replace this before the plan goes on sale.</p>
        ) : null}
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm leading-6 text-muted">
          {FOUNDING_MEMBER_TERMS.map((point) => <li key={point}>{point}</li>)}
        </ol>
        <label className="mt-3 flex cursor-pointer items-start gap-3 text-sm font-semibold leading-6 text-navy-950">
          <input
            type="checkbox"
            className="mt-1 size-4 shrink-0 accent-navy-950"
            checked={accepted}
            onChange={(event) => setAccepted(event.target.checked)}
          />
          {FOUNDING_MEMBER_TERMS_ACCEPT_LABEL}
        </label>
      </section>

      {currentPlan ? (
        <div role="note" aria-label="Your current plan" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm leading-6 text-amber-950">
          <p className="font-bold">{FOUNDING_CURRENT_PLAN_NOTE}</p>
          <p className="mt-1">{foundingCurrentPlanLine(currentPlan)}</p>
        </div>
      ) : null}

      <GatewayCheckoutButton
        actionLabel="Pay ₹50,000 and become a Founding Member"
        description="Sea N Shore Founding Member"
        hint="One payment, GST included. Your place is held for 30 minutes while you pay."
        configured={paymentsConfigured}
        notConfiguredLabel="Payments are not set up yet"
        disabled={!accepted || Boolean(blockedMessage)}
        unavailableLabel={blockedMessage ? 'Not available' : 'Accept the terms to continue'}
        unavailableHelp={blockedMessage ?? 'Tick the box above to accept the Founding Member terms.'}
        start={async ({ phone }) => {
          const check = resolveOrderBilling(billing, 'INR')
          if (!check.ok) {
            const message = billingRefusalMessage(check.reason)
            setBillingError(message)
            return { ok: false, error: message }
          }
          return startFoundingMemberCheckoutAction({ phone, billing, termsVersion: FOUNDING_MEMBER_TERMS_VERSION, termsAccepted: accepted })
        }}
        confirm={confirmFoundingMemberPaymentAction}
        onSettled={() => router.refresh()}
      />
    </div>
  )
}
