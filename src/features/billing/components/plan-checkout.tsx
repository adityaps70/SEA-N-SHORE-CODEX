'use client'

import { useRouter } from 'next/navigation'
import { CheckCircle2, Clock3, ExternalLink, Info, Lock, RefreshCw, Smartphone, XCircle } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from 'react'
import { checkPlanCheckoutAction, previewPlanCouponAction, startPlanCheckoutAction } from '../actions'
import {
  BILLING_NOT_CONFIGURED_MESSAGE,
  BILLING_NOT_CONFIGURED_TITLE,
  setupFor,
  type CheckPlanCheckoutResult,
  type FirstChargeNotice,
  type PlanCheckoutTarget,
  type TrialCheckoutDates,
} from '../checkout-messages'
import { BILLING_INTERVALS, INTERVAL_LABELS, intervalSaving, type BillingInterval } from '../plans'
import type { PlanPriceSummary } from './plan-cards'
import { openSubscriptionCheckout, type SubscriptionRedirectTarget } from './subscription-sdk'
import { AutoPaySetupBox, AutoPaySetupList } from './auto-pay-setup'
import { mandateTrialCheckoutLine } from '../trial-copy'
import { buttonClass } from '@/components/ui/interactive-styles'
import { formatMoney } from '@/features/payments/currency'

/**
 * Choose monthly, half-yearly or yearly, then approve an auto-pay mandate in Cashfree's window.
 * start (server action creates the Cashfree subscription) → optional mobile / email step
 * → Cashfree approval (new tab) → this page asks the server every few seconds until the
 * mandate is approved, waiting for the bank, or failed. The browser never decides.
 */

export type PlanCheckoutProps = {
  target: PlanCheckoutTarget
  planLabel: string
  /** The active price of each interval; intervals without one are not offered. */
  prices: PlanPriceSummary
  yearlySavingLabel: string | null
  defaultInterval?: BillingInterval
  /** Only this interval can be chosen (e.g. "Switch to yearly"). */
  onlyInterval?: BillingInterval
  configured: boolean
  /**
   * While the account's free trial runs, the date it ends (already formatted). When auto-pay
   * is not available yet, the panel then says paid plans open before that date instead of
   * showing a disabled button.
   */
  trialEndsOn?: string | null
  /** Why buying is not possible for this account right now (shown instead of the button). */
  blockedMessage?: string | null
  /** The new plan starts when the current one ends, on this date. */
  startsOn?: string | null
  /**
   * Owner (31 Dec): with no current plan, the earliest day the first payment is taken if bought now (formatted), shown
   * as "on or after" with the ₹1 check. Not for a trial, a coupon or a plan starting later.
   */
  plainFirstChargeOn?: string | null
  submitLabel?: string
  /** Owner (31 Dec): "Use a different payment method": the same plan on a new mandate. */
  paymentMethodChange?: boolean
  /** Called when the person closes the panel (e.g. the "Switch to yearly" drawer). */
  onCancel?: () => void
  /** How often to ask the server while the customer approves (tests shorten it). */
  pollIntervalMs?: number
  /** Plan coupons (owner 30 Nov): offer a coupon code field (the main plan chooser only). */
  allowCoupon?: boolean
  /**
   * Auto-pay free trials (PR 4): this checkout starts the subject's free trial. freeUntil / cancelBy: the dates it
   * would fix if started now (the server fixes them again on the click and the confirmation shows those);
   * buttonLabel: "Start your 1-month free trial". The plan after the trial uses the interval chosen here.
   */
  trial?: { freeUntil: string; cancelBy: string; buttonLabel: string } | null
}

/** confirm: the first charge is scheduled for later, so the ₹1 check is explained before Cashfree opens. */
type Phase = 'choose' | 'starting' | 'contact' | 'confirm' | 'opening' | 'approving' | 'done'

const POLL_MS = 5_000
const POLL_LIMIT = 120

const inputClass = 'min-h-11 w-full rounded-xl border border-mist-200 bg-white px-4 text-[15px] text-navy-950 outline-none transition placeholder:text-muted focus:border-teal-500 aria-[invalid=true]:border-rose-400'
const primaryButton = `${buttonClass({ variant: 'primary' })} w-full`
const secondaryButton = buttonClass({ variant: 'secondary' })

const SCRIPT_BLOCKED = 'The secure Cashfree window could not load. Check your connection or turn off content blockers for this site, then try again. No money was taken.'

export function PlanCheckout(props: PlanCheckoutProps) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const fieldId = useId()
  const available: BillingInterval[] = props.onlyInterval
    ? [props.onlyInterval]
    : BILLING_INTERVALS.filter((interval) => props.prices[interval] !== null)
  const [interval, setChosenInterval] = useState<BillingInterval>(
    props.onlyInterval ?? (props.defaultInterval && props.prices[props.defaultInterval] !== null ? props.defaultInterval : available[0] ?? 'month'),
  )
  const [phase, setPhase] = useState<Phase>('choose')
  const [error, setError] = useState<string | null>(null)
  const [needs, setNeeds] = useState<{ phone: boolean; email: boolean }>({ phone: false, email: false })
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [checkout, setCheckout] = useState<{ id: string; session: string; mode: 'sandbox' | 'production'; firstCharge: FirstChargeNotice | null; trial: TrialCheckoutDates | null } | null>(null)
  const [status, setStatus] = useState<CheckPlanCheckoutResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [windowProblem, setWindowProblem] = useState<string | null>(null)
  const [autoPayUnavailable, setAutoPayUnavailable] = useState(false)
  const [couponOpen, setCouponOpen] = useState(false)
  const [couponInput, setCouponInput] = useState('')
  // discount: Plan coupons Part B (a percentage off the first payments), not free time. firstCharge: the code's first
  // payment for the chosen interval, from the server, for "What you'll see when you set up auto-pay".
  const [coupon, setCoupon] = useState<{ code: string; label: string; line: string; discount: boolean; firstCharge: FirstChargeNotice | null; trial: TrialCheckoutDates | null } | null>(null)
  const [couponError, setCouponError] = useState<string | null>(null)
  const [couponChecking, setCouponChecking] = useState(false)
  const firstFieldRef = useRef<HTMLInputElement>(null)
  const pollCount = useRef(0)

  // Layout effect: focus lands in the same commit that shows the contact form.
  useLayoutEffect(() => {
    if (phase === 'contact') firstFieldRef.current?.focus()
  }, [phase])

  const check = useCallback(async (checkoutId: string) => {
    setChecking(true)
    try {
      const result = await checkPlanCheckoutAction(checkoutId)
      setStatus(result)
      if (result.state !== 'waiting' && result.state !== 'unknown') {
        setPhase('done')
        startTransition(() => router.refresh())
      }
      return result
    } catch {
      const fallback: CheckPlanCheckoutResult = {
        state: 'unknown',
        title: 'We couldn’t check the status yet',
        message: 'Check your connection and select “Check status”. If you approved the mandate, your plan switches on automatically within a few minutes.',
      }
      setStatus(fallback)
      return fallback
    } finally {
      setChecking(false)
    }
  }, [router])

  const pollMs = props.pollIntervalMs ?? POLL_MS

  // While the customer approves in Cashfree's tab, ask the server every few seconds.
  useEffect(() => {
    if (phase !== 'approving' || !checkout) return
    pollCount.current = 0
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      pollCount.current += 1
      if (pollCount.current > POLL_LIMIT) {
        window.clearInterval(timer)
        return
      }
      void check(checkout.id)
    }, pollMs)
    return () => window.clearInterval(timer)
  }, [phase, checkout, check, pollMs])

  if (!props.configured) {
    if (props.trialEndsOn) return <PaidPlansOpenSoon trialEndsOn={props.trialEndsOn} />
    const priceLines = BILLING_INTERVALS.filter((option) => props.prices[option] !== null)
      .map((option) => `${formatMoney(props.prices[option] as number, 'INR')} ${INTERVAL_LABELS[option].per}`)
    return (
      <div className="space-y-2 rounded-2xl border border-mist-200 bg-mist-50/60 p-4">
        <p className="text-sm font-bold text-navy-950">{BILLING_NOT_CONFIGURED_TITLE}</p>
        <p className="text-sm leading-6 text-navy-700">{BILLING_NOT_CONFIGURED_MESSAGE}</p>
        {priceLines.length ? (
          <p className="text-sm font-semibold text-navy-900">
            {props.planLabel}: {listWithOr(priceLines)}
          </p>
        ) : null}
        <button type="button" disabled className="mt-1 min-h-11 w-full cursor-not-allowed rounded-xl border border-mist-200 bg-mist-100 px-5 text-sm font-bold text-navy-700">
          Auto-pay not available yet
        </button>
      </div>
    )
  }

  async function open(target: SubscriptionRedirectTarget, current = checkout) {
    if (!current) return
    setPhase('opening')
    setWindowProblem(null)
    const opened = await openSubscriptionCheckout({ subscriptionSessionId: current.session, mode: current.mode, target })
    if (opened.outcome === 'unavailable') {
      setPhase('choose')
      setError(SCRIPT_BLOCKED)
      return
    }
    if (opened.outcome === 'error') {
      setWindowProblem(`The Cashfree window didn’t open${opened.message ? ` (${opened.message.replace(/\.$/, '')})` : ''}. Allow pop-ups for this site, or open it in this tab instead. No money was taken.`)
    }
    // This tab is on its way to Cashfree: asked for, or because the browser blocked the new tab (same-tab fallback).
    if (opened.outcome === 'opened' && opened.target === '_self') return
    setStatus({ state: 'waiting', title: 'Finish approving auto-pay', message: 'Complete the approval in the Cashfree tab. This page updates on its own once you’re done.' })
    setPhase('approving')
  }

  async function begin(contact?: { phone?: string; email?: string }) {
    setError(null)
    setPhase('starting')
    let result: Awaited<ReturnType<typeof startPlanCheckoutAction>>
    try {
      result = await startPlanCheckoutAction({ target: props.target, interval, ...(contact ?? {}), ...(coupon ? { couponCode: coupon.code } : {}), ...(props.trial ? { trial: true } : {}), ...(props.paymentMethodChange ? { paymentMethodChange: true } : {}) })
    } catch {
      result = { ok: false, error: 'We couldn’t reach Sea N Shore. Check your connection and try again. No money was taken.' }
    }
    if (!result.ok) {
      if (result.couponRefused) {
        setPhase('choose')
        setCoupon(null)
        setCouponError(result.error)
        return
      }
      if (result.needsContact && (result.needsContact.phone || result.needsContact.email)) {
        setNeeds(result.needsContact)
        setPhase('contact')
        if (contact) setError(result.error)
        return
      }
      if (result.trialRefused) {
        // The offer changed (already used, outside India, not open yet): show the message and the current offer.
        setPhase('choose')
        setError(result.error)
        startTransition(() => router.refresh())
        return
      }
      if (result.reason === 'subscriptions_unavailable' && props.trialEndsOn) {
        setPhase('choose')
        setError(null)
        setAutoPayUnavailable(true)
        return
      }
      setPhase(needs.phone || needs.email ? 'contact' : 'choose')
      setError(result.error)
      return
    }
    const next = { id: result.checkoutId, session: result.subscriptionSessionId, mode: result.mode, firstCharge: result.firstCharge ?? null, trial: result.trial ?? null }
    setCheckout(next)
    // Owner (30 Nov): with a scheduled first charge Cashfree shows ₹1. Say so first; the member then opens Cashfree
    // with their own click (which also keeps the new tab from being blocked as a pop-up).
    if (next.firstCharge) {
      setPhase('confirm')
      return
    }
    await open('_blank', next)
  }

  /** Asks the server what the code gives for this interval (the same calculation the checkout uses). */
  async function applyCoupon(code: string, forInterval: BillingInterval) {
    const trimmed = code.trim()
    if (!trimmed) {
      setCouponError('Enter a code, then select Apply.')
      return
    }
    setCouponChecking(true)
    setCouponError(null)
    try {
      const result = await previewPlanCouponAction({ target: props.target, interval: forInterval, code: trimmed, ...(props.trial ? { trial: true } : {}) })
      if (result.ok) {
        setCoupon({ code: result.code, label: result.label, line: result.line, discount: Boolean(result.discount), firstCharge: result.firstCharge, trial: result.trial ?? null })
      } else {
        setCoupon(null)
        setCouponError(result.error)
      }
    } catch {
      setCoupon(null)
      setCouponError('We couldn’t check the code just now. Please try again.')
    } finally {
      setCouponChecking(false)
    }
  }

  function chooseInterval(option: BillingInterval) {
    setChosenInterval(option)
    // The free time depends on the interval: check the applied code again for the new one.
    if (coupon) void applyCoupon(coupon.code, option)
  }

  function submitContact(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (needs.phone && !phone.trim()) {
      setError('Enter your mobile number to continue.')
      firstFieldRef.current?.focus()
      return
    }
    if (needs.email && !email.trim()) {
      setError('Enter your email address to continue.')
      return
    }
    void begin({ ...(needs.phone ? { phone: phone.trim() } : {}), ...(needs.email ? { email: email.trim() } : {}) })
  }

  const amount = props.prices[interval] ?? null
  const priceText = amount !== null ? `${formatMoney(amount, 'INR')} ${INTERVAL_LABELS[interval].per}` : null
  const setup = setupFor({
    amount, interval, startsOn: props.trial?.freeUntil ?? props.startsOn ?? null, couponFirstCharge: coupon ? coupon.firstCharge : undefined,
    plainFirstChargeOn: props.trial ? null : props.plainFirstChargeOn ?? null,
  })
  // Auto-pay free trials: the price taken after the free time (a Part B coupon's discounted first payments first).
  const afterTrialPrice = coupon?.discount && coupon.firstCharge?.discounted && priceText
    ? `${coupon.firstCharge.amountLabel} ${INTERVAL_LABELS[interval].per}${coupon.firstCharge.discountPayments ? ` for ${coupon.firstCharge.discountPayments === 1 ? 'the first payment' : `the first ${coupon.firstCharge.discountPayments} payments`}` : ''}, then ${priceText}`
    : priceText
  const trialDatesNow: TrialCheckoutDates | null = props.trial
    ? { trialEndsOn: props.trial.freeUntil, firstChargeOn: coupon?.trial?.firstChargeOn ?? props.trial.freeUntil, cancelBy: coupon?.trial?.cancelBy ?? props.trial.cancelBy }
    : null

  if (phase === 'done' && status) {
    const tone = status.state === 'active'
      ? { icon: CheckCircle2, box: 'border-emerald-200 bg-emerald-50', title: 'text-emerald-900', text: 'text-emerald-900' }
      : status.state === 'pending_approval'
        ? { icon: Clock3, box: 'border-ocean-200 bg-ocean-50', title: 'text-navy-950', text: 'text-navy-800' }
        : { icon: XCircle, box: 'border-rose-200 bg-rose-50', title: 'text-rose-900', text: 'text-rose-900' }
    const Icon = tone.icon
    return (
      <div className={`rounded-2xl border p-4 ${tone.box}`} role="status">
        <div className="flex items-start gap-3">
          <Icon aria-hidden="true" className={`mt-0.5 size-5 shrink-0 ${tone.title}`} />
          <div className="min-w-0 space-y-1">
            <p className={`text-sm font-bold ${tone.title}`}>{status.title}</p>
            <p className={`text-sm leading-6 ${tone.text}`}>{status.message}</p>
            {status.state === 'failed' || status.state === 'closed' ? (
              <button type="button" onClick={() => { setStatus(null); setCheckout(null); setPhase('choose') }} className={`${secondaryButton} mt-2`}>
                Try again
              </button>
            ) : null}
          </div>
        </div>
      </div>
    )
  }

  if (phase === 'confirm' && checkout?.firstCharge) {
    return (
      <div className="space-y-3" role="status">
        {checkout.trial && afterTrialPrice ? <TrialTerms dates={checkout.trial} price={afterTrialPrice} /> : null}
        <AutoPaySetupBox notice={checkout.firstCharge} authorization testId="authorization-notice" />
        <div className="flex flex-col gap-2">
          <button type="button" onClick={() => { void open('_blank') }} className={primaryButton}>
            <Lock aria-hidden="true" className="size-4" />
            Continue to Cashfree
          </button>
          <button type="button" onClick={() => { setCheckout(null); setPhase('choose') }} className={`${secondaryButton} w-full`}>
            Back
          </button>
        </div>
      </div>
    )
  }

  if (phase === 'approving' || (phase === 'opening' && checkout)) {
    return (
      <div className="space-y-3 rounded-2xl border border-ocean-200 bg-ocean-50/60 p-4" aria-live="polite">
        <div className="flex items-start gap-3">
          <Clock3 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ocean-700" />
          <div className="min-w-0">
            <p className="text-sm font-bold text-navy-950">{status?.title ?? 'Opening Cashfree…'}</p>
            <p className="mt-1 text-sm leading-6 text-navy-800">{status?.message ?? 'Approve the auto-pay mandate in the Cashfree window.'}</p>
            {checkout?.firstCharge ? <AutoPaySetupList notice={checkout.firstCharge} authorization className="mt-2" /> : null}
          </div>
        </div>
        {windowProblem ? <p className="text-sm font-medium text-rose-700">{windowProblem}</p> : null}
        <div className="flex flex-col gap-2 sm:flex-row">
          <button type="button" onClick={() => { if (checkout) void check(checkout.id) }} disabled={checking || !checkout} aria-busy={checking || undefined} className={secondaryButton}>
            <RefreshCw aria-hidden="true" className={`size-4 ${checking ? 'animate-spin' : ''}`} />
            {checking ? 'Checking…' : 'Check status'}
          </button>
          <button type="button" onClick={() => { void open('_blank') }} disabled={phase === 'opening'} className={secondaryButton}>
            <ExternalLink aria-hidden="true" className="size-4" />
            Reopen Cashfree window
          </button>
          {windowProblem ? (
            <button type="button" onClick={() => { void open('_self') }} className={secondaryButton}>
              Open in this tab
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  if (phase === 'contact' || (phase === 'starting' && (needs.phone || needs.email))) {
    const submitting = phase === 'starting'
    return (
      <form
        onSubmit={submitContact}
        onKeyDown={(event) => { if (event.key === 'Escape' && !submitting) { setPhase('choose'); setError(null) } }}
        className="space-y-3 rounded-2xl border border-mist-200 bg-white p-4"
        aria-labelledby={`${fieldId}-contact-title`}
        noValidate
      >
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-teal-50 text-teal-700">
            <Smartphone aria-hidden="true" className="size-4" />
          </span>
          <div className="min-w-0">
            <p id={`${fieldId}-contact-title`} className="text-sm font-bold text-navy-950">Add your contact details</p>
            <p className="text-xs leading-5 text-muted">Our payment partner, Cashfree, sends the auto-pay approval and a notice before each payment to these. We save your mobile number for next time.</p>
          </div>
        </div>
        {needs.phone ? (
          <div className="space-y-1.5">
            <label htmlFor={`${fieldId}-phone`} className="text-sm font-semibold text-navy-900">Mobile number</label>
            <input
              ref={firstFieldRef}
              id={`${fieldId}-phone`}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              onChange={(event) => { setPhone(event.target.value); setError(null) }}
              placeholder="98765 43210"
              className={inputClass}
            />
            <p className="text-xs leading-5 text-muted">Indian numbers: 10 digits. Other countries: start with + and the country code.</p>
          </div>
        ) : null}
        {needs.email ? (
          <div className="space-y-1.5">
            <label htmlFor={`${fieldId}-email`} className="text-sm font-semibold text-navy-900">Email address</label>
            <input
              ref={needs.phone ? undefined : firstFieldRef}
              id={`${fieldId}-email`}
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => { setEmail(event.target.value); setError(null) }}
              placeholder="name@example.com"
              className={inputClass}
            />
          </div>
        ) : null}
        {error ? <p className="text-sm font-medium text-rose-700" role="alert">{error}</p> : null}
        <div className="flex flex-col gap-2">
          <button type="submit" disabled={submitting} aria-busy={submitting || undefined} className={primaryButton}>
            <Lock aria-hidden="true" className="size-4" />
            {submitting ? 'Setting up auto-pay…' : 'Continue to Cashfree'}
          </button>
          <button type="button" onClick={() => { setPhase('choose'); setError(null) }} disabled={submitting} className={`${secondaryButton} w-full`}>
            Back
          </button>
        </div>
      </form>
    )
  }

  if (autoPayUnavailable && props.trialEndsOn) return <PaidPlansOpenSoon trialEndsOn={props.trialEndsOn} />

  const busy = phase === 'starting' || phase === 'opening'
  return (
    <div className="space-y-4">
      {available.length > 1 ? (
        <fieldset>
          <legend className="text-sm font-bold text-navy-950">How often do you want to pay?</legend>
          <div className={`mt-2 grid gap-2 ${available.length > 2 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
            {available.map((option) => {
              const optionAmount = props.prices[option]!
              return (
                <label
                  key={option}
                  className="relative flex min-h-20 cursor-pointer flex-col justify-center rounded-2xl border border-mist-200 bg-white p-4 transition hover:border-teal-300 hover:bg-teal-50/40 has-[:checked]:border-teal-600 has-[:checked]:bg-teal-50 has-[:checked]:ring-1 has-[:checked]:ring-teal-600 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-teal-600"
                >
                  <input
                    type="radio"
                    name={`${fieldId}-interval`}
                    value={option}
                    checked={interval === option}
                    onChange={() => chooseInterval(option)}
                    className="sr-only"
                  />
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-navy-950">{INTERVAL_LABELS[option].adjective}</span>
                    {option === 'year' && props.yearlySavingLabel ? (
                      <span className="rounded-full bg-teal-600 px-2 py-0.5 text-xs font-bold text-white">Best value</span>
                    ) : null}
                  </span>
                  <span className="mt-1 text-lg font-bold text-navy-950">
                    {formatMoney(optionAmount, 'INR')} <span className="text-sm font-semibold text-muted">{INTERVAL_LABELS[option].per}</span>
                  </span>
                  {option === 'year' && props.yearlySavingLabel ? (
                    <span className="mt-0.5 text-xs font-semibold text-teal-800">{props.yearlySavingLabel}</span>
                  ) : option !== 'month' && option !== 'year' && savingLabel(props.prices, option) ? (
                    <span className="mt-0.5 text-xs font-semibold text-teal-800">{savingLabel(props.prices, option)}</span>
                  ) : null}
                </label>
              )
            })}
          </div>
        </fieldset>
      ) : null}

      {props.allowCoupon && !props.blockedMessage ? (
        <div className="space-y-2" data-testid="coupon-field">
          {coupon ? (
            <div className="flex items-start justify-between gap-3 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3" role="status">
              <p className="min-w-0 text-sm leading-6 text-teal-950"><span className="font-bold">{coupon.code}</span> · {coupon.line}</p>
              <button type="button" onClick={() => { setCoupon(null); setCouponInput(''); setCouponError(null) }} className="shrink-0 text-sm font-semibold text-teal-800 underline underline-offset-2">
                Remove
              </button>
            </div>
          ) : couponOpen ? (
            <form
              onSubmit={(event) => { event.preventDefault(); void applyCoupon(couponInput, interval) }}
              className="flex flex-col gap-2 sm:flex-row"
              noValidate
            >
              <label htmlFor={`${fieldId}-coupon`} className="sr-only">Coupon code</label>
              <input
                id={`${fieldId}-coupon`}
                value={couponInput}
                onChange={(event) => { setCouponInput(event.target.value.toUpperCase()); setCouponError(null) }}
                placeholder="Coupon code"
                autoComplete="off"
                autoCapitalize="characters"
                aria-invalid={couponError ? true : undefined}
                className={inputClass}
              />
              <button type="submit" disabled={couponChecking} aria-busy={couponChecking || undefined} className={`${secondaryButton} sm:w-auto`}>
                {couponChecking ? 'Checking…' : 'Apply'}
              </button>
            </form>
          ) : (
            <button type="button" onClick={() => setCouponOpen(true)} className="text-sm font-semibold text-teal-800 underline underline-offset-2">
              Have a coupon code?
            </button>
          )}
          {couponError ? <p className="text-sm font-medium text-rose-700" role="alert">{couponError}</p> : null}
        </div>
      ) : null}

      {props.blockedMessage ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">{props.blockedMessage}</p>
      ) : (
        <div className="space-y-2">
          {trialDatesNow && afterTrialPrice ? <TrialTerms dates={trialDatesNow} price={afterTrialPrice} /> : null}
          {setup ? <AutoPaySetupBox notice={setup.notice} authorization={setup.authorization} testId="auto-pay-setup" /> : null}
          <button type="button" onClick={() => { void begin() }} disabled={busy || amount === null} aria-busy={busy || undefined} className={primaryButton}>
            <Lock aria-hidden="true" className="size-4" />
            {phase === 'starting'
              ? 'Setting up auto-pay…'
              : phase === 'opening'
                ? 'Opening Cashfree…'
                : props.submitLabel ?? props.trial?.buttonLabel ?? `Set up auto-pay${coupon ? ` · ${coupon.label}` : priceText ? ` · ${priceText}` : ''}`}
          </button>
          <p className="text-xs leading-5 text-muted">
            {/* The ₹1 check, the limit and the first payment are in the box above (owner 7 Dec). */}
            {trialDatesNow
              ? `You approve a secure auto-pay mandate with UPI AutoPay, a card or your bank account through our payment partner, Cashfree. Nothing is taken before ${trialDatesNow.firstChargeOn} except the refundable check described above. One free trial per ${props.target.kind === 'organization' ? 'organization' : 'member'}.`
              : coupon?.discount
              ? 'Each payment is then taken automatically at the price above. Cancel auto-renew any time; your plan stays active until the end of the period you paid for.'
              : coupon
              ? 'Nothing more is taken before your free time ends, and you can cancel auto-renew any time before then.'
              : props.startsOn
              ? `Your ${INTERVAL_LABELS[interval].adjective.toLowerCase()} plan starts on ${props.startsOn}, when your current period ends, and renews automatically. Nothing is charged before then except the refundable ₹1 check.`
              : `You approve a secure auto-pay mandate with UPI AutoPay, a card or your bank account through our payment partner, Cashfree.${amount !== null ? ` ${formatMoney(amount, 'INR')} is charged every ${INTERVAL_LABELS[interval].noun} until you cancel.` : ''} Cancel auto-renew any time; your plan stays active until the end of the period you paid for.`}
          </p>
          {amount !== null && amount > 1500000 ? (
            <p className="flex items-start gap-2 text-xs leading-5 text-navy-700">
              <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
              Payments above ₹15,000 may need your approval in your UPI app each time. A card or bank account mandate renews without that step.
            </p>
          ) : null}
        </div>
      )}
      {props.onCancel ? (
        <button type="button" onClick={props.onCancel} disabled={busy} className={`${secondaryButton} w-full`}>
          Not now
        </button>
      ) : null}
      <div aria-live="polite">{error ? <p className="text-sm font-medium text-rose-700">{error}</p> : null}</div>
    </div>
  )
}

/** "Save ₹1,994 every 6 months" for a longer interval, compared with paying monthly; null when it saves nothing. */
export function savingLabel(prices: PlanPriceSummary, interval: BillingInterval) {
  const amount = prices[interval] ?? null
  if (prices.month === null || amount === null) return null
  const saving = intervalSaving(prices.month, amount, interval)
  return saving ? `Save ${formatMoney(saving.savingMinor, 'INR')} every ${INTERVAL_LABELS[interval].noun}` : null
}

/** "₹99 per month, ₹999 per year or …": a short list joined with "or". */
export function listWithOr(items: string[]) {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`
}

/**
 * Auto-pay free trials (PR 4), before approval: "Free until 9 Feb 2027. Then ₹99 per month, taken automatically. Turn
 * off auto-renew by 7 Feb 2027 and you pay nothing." With a free-time coupon the first payment is later: the trial's own
 * end is named too.
 */
function TrialTerms({ dates, price }: { dates: TrialCheckoutDates; price: string }) {
  return (
    <div className="rounded-2xl border border-teal-200 bg-teal-50/70 p-4" data-testid="trial-terms">
      <p className="text-sm font-semibold leading-6 text-navy-950">
        {mandateTrialCheckoutLine({ freeUntil: dates.firstChargeOn, price, cancelBy: dates.cancelBy })}
      </p>
      {dates.trialEndsOn && dates.trialEndsOn !== dates.firstChargeOn ? (
        <p className="mt-1 text-sm leading-6 text-navy-800">
          Your free trial ends on {dates.trialEndsOn} and your coupon’s free time follows it, so the first payment is on {dates.firstChargeOn}.
        </p>
      ) : null}
    </div>
  )
}

/** Auto-pay is not available yet, but the free trial carries on: a calm note, no button. */
export function PaidPlansOpenSoon({ trialEndsOn }: { trialEndsOn: string }) {
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-ocean-200 bg-ocean-50/60 p-4" role="status">
      <Info aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ocean-700" />
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-bold text-navy-950">Paid plans open soon</p>
        <p className="text-sm leading-6 text-navy-800">
          Your free trial continues until {trialEndsOn}. You’ll be able to choose a paid plan here before it ends; nothing is charged until then.
        </p>
      </div>
    </div>
  )
}
