'use client'

import { useRouter } from 'next/navigation'
import { ExternalLink, RefreshCw, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, useTransition } from 'react'
import { checkPlanCheckoutAction, reopenPlanCheckoutAction, restartPlanCheckoutAction } from '../actions'
import type { CheckPlanCheckoutResult } from '../checkout-messages'
import { PlanCheckout, type PlanCheckoutProps } from './plan-checkout'
import { openSubscriptionCheckout } from './subscription-sdk'

const secondaryButton = 'inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-mist-200 bg-white px-4 text-sm font-bold text-navy-900 transition hover:border-teal-300 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto'

/**
 * A button that opens the checkout in place, for changes to an existing plan:
 * "Switch to yearly", "Turn auto-renew back on", "Use a different payment method".
 */
export function PlanChangeButton({ label, intro, ...checkout }: PlanCheckoutProps & { label: string; intro: string }) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)

  useEffect(() => {
    if (!open && restoreFocus.current) {
      restoreFocus.current = false
      triggerRef.current?.focus()
    }
  }, [open])

  if (!open) {
    return (
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)} aria-expanded={false} className={secondaryButton}>
        {label}
      </button>
    )
  }
  return (
    <section
      aria-label={label}
      onKeyDown={(event) => { if (event.key === 'Escape') { restoreFocus.current = true; setOpen(false) } }}
      className="w-full space-y-3 rounded-2xl border border-teal-200 bg-teal-50/40 p-4"
    >
      <p className="text-sm leading-6 text-navy-800">{intro}</p>
      <PlanCheckout {...checkout} onCancel={() => { restoreFocus.current = true; setOpen(false) }} />
    </section>
  )
}

/** "Check status" for a mandate that is waiting for the customer or their bank. */
export function CheckoutStatusButton({ checkoutId }: { checkoutId: string }) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<CheckPlanCheckoutResult | null>(null)

  async function check() {
    setPending(true)
    try {
      const next = await checkPlanCheckoutAction(checkoutId)
      setResult(next)
      if (next.state !== 'waiting' && next.state !== 'unknown') startTransition(() => router.refresh())
    } catch {
      setResult({ state: 'unknown', title: 'We couldn’t check the status yet', message: 'Check your connection and try again in a moment.' })
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="space-y-2">
      <button type="button" onClick={() => { void check() }} disabled={pending} aria-busy={pending || undefined} className={secondaryButton}>
        <RefreshCw aria-hidden="true" className={`size-4 ${pending ? 'animate-spin' : ''}`} />
        {pending ? 'Checking…' : 'Check status'}
      </button>
      <div aria-live="polite">
        {result ? (
          <p className="text-sm leading-6 text-navy-800"><span className="font-bold">{result.title}.</span> {result.message}</p>
        ) : null}
      </div>
    </div>
  )
}

type Reopened = { session: string; mode: 'sandbox' | 'production' }

/**
 * Owner (30 Nov): the saved "Auto-pay setup not finished" state. "Check status" as before, plus
 * "Reopen Cashfree window" (the same setup, also after a reload) and "Start again", which cancels the
 * unfinished setup on the server (only if it was not approved after all) so a new checkout can begin.
 */
export function UnfinishedCheckoutActions({ checkoutId }: { checkoutId: string }) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [busy, setBusy] = useState<'reopen' | 'restart' | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [note, setNote] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)
  const [blocked, setBlocked] = useState<Reopened | null>(null)

  async function reopen() {
    setBusy('reopen')
    setNote(null)
    setBlocked(null)
    try {
      const result = await reopenPlanCheckoutAction(checkoutId)
      if (!result.ok) {
        setNote({ tone: 'error', text: result.error })
        return
      }
      const reopened = { session: result.subscriptionSessionId, mode: result.mode }
      const opened = await openSubscriptionCheckout({ subscriptionSessionId: reopened.session, mode: reopened.mode, target: '_blank' })
      if (opened.outcome === 'unavailable') {
        setNote({ tone: 'error', text: 'The secure Cashfree window could not load. Check your connection or turn off content blockers for this site, then try again. No money was taken.' })
      } else if (opened.outcome === 'error') {
        setBlocked(reopened)
        setNote({ tone: 'error', text: 'The Cashfree window didn’t open. Allow pop-ups for this site, or open it in this tab instead. No money was taken.' })
      } else if (opened.target === '_blank') {
        // ('_self': the new tab was blocked and this tab is on its way to Cashfree.)
        setNote({ tone: 'info', text: 'Complete the approval in the Cashfree window, then select “Check status”.' })
      }
    } catch {
      setNote({ tone: 'error', text: 'We couldn’t reach Sea N Shore. Check your connection and try again.' })
    } finally {
      setBusy(null)
    }
  }

  async function restart() {
    setBusy('restart')
    setNote(null)
    try {
      const result = await restartPlanCheckoutAction(checkoutId)
      if (!result.ok) {
        setNote({ tone: 'error', text: result.error })
        return
      }
      setConfirming(false)
      setNote({ tone: 'info', text: `${result.title}. ${result.message}` })
      startTransition(() => router.refresh())
    } catch {
      setNote({ tone: 'error', text: 'We couldn’t reach Sea N Shore. Check your connection and try again. Nothing was changed.' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start">
        <CheckoutStatusButton checkoutId={checkoutId} />
        <button type="button" onClick={() => { void reopen() }} disabled={busy !== null} aria-busy={busy === 'reopen' || undefined} className={secondaryButton}>
          <ExternalLink aria-hidden="true" className="size-4" />
          {busy === 'reopen' ? 'Opening Cashfree…' : 'Reopen Cashfree window'}
        </button>
        {blocked ? (
          <button type="button" onClick={() => { void openSubscriptionCheckout({ subscriptionSessionId: blocked.session, mode: blocked.mode, target: '_self' }) }} className={secondaryButton}>
            Open in this tab
          </button>
        ) : null}
        {!confirming ? (
          <button type="button" onClick={() => { setConfirming(true); setNote(null) }} disabled={busy !== null} className={secondaryButton}>
            <RotateCcw aria-hidden="true" className="size-4" />
            Start again
          </button>
        ) : null}
      </div>
      {confirming ? (
        <div className="space-y-2 rounded-xl border border-mist-200 bg-white p-3" role="group" aria-label="Start again">
          <p className="text-sm leading-6 text-navy-800">This cancels the unfinished setup (no money was taken for it), then you can set up auto-pay again. If you already approved it, nothing is cancelled.</p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button type="button" onClick={() => { void restart() }} disabled={busy !== null} aria-busy={busy === 'restart' || undefined} className={secondaryButton}>
              {busy === 'restart' ? 'Cancelling the old setup…' : 'Yes, start again'}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={busy !== null} className={secondaryButton}>
              Keep this setup
            </button>
          </div>
        </div>
      ) : null}
      <div aria-live="polite">
        {note ? <p className={`text-sm leading-6 ${note.tone === 'error' ? 'font-medium text-rose-700' : 'text-navy-800'}`}>{note.text}</p> : null}
      </div>
    </div>
  )
}
