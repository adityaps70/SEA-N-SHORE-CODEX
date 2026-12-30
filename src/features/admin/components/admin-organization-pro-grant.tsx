'use client'

import { useState, useTransition } from 'react'
import { giveOrganizationProUntil } from '../private-training-admin-actions'
import { primaryButtonClass, secondaryButtonClass } from '@/components/ui/interactive-styles'

/**
 * "Give Organization Pro until <date>" (owner, 29 Dec 2026): every Organization Pro capability until the chosen day,
 * with a reason. Never a payment or auto-pay; an organization that pays, or has a trial with auto-pay, is left
 * unchanged, with a warning. A free plan the Sea N Shore team gave, or a free trial with no auto-pay, is replaced only
 * after a confirm step that shows what is there now and warns when the new end is sooner (the server refuses to replace
 * without the confirm too).
 */
export function AdminOrganizationProGrant({ companyId }: { companyId: string }) {
  const [until, setUntil] = useState('')
  const [reason, setReason] = useState('')
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'warning' | 'error'; text: string } | null>(null)
  const [confirm, setConfirm] = useState<{ what: string; current: string; question: string; warning: string | null } | null>(null)
  const [pending, startTransition] = useTransition()

  function send(replaceFreePlan: boolean) {
    setFeedback(null)
    startTransition(async () => {
      const result = await giveOrganizationProUntil(replaceFreePlan ? { companyId, until, reason, replaceFreePlan: true } : { companyId, until, reason })
      setConfirm(null)
      if (!result.ok) {
        if ('confirmReplace' in result) {
          setConfirm(result.confirmReplace)
          return
        }
        setFeedback({ tone: result.warning ? 'warning' : 'error', text: result.error })
        return
      }
      setFeedback({ tone: 'ok', text: result.message })
      setReason('')
    })
  }

  function submit(event: React.FormEvent) {
    event.preventDefault()
    send(false)
  }

  // A changed date or reason needs a fresh check, so the confirm always matches what is sent.
  function edited(update: () => void) {
    update()
    setConfirm(null)
  }

  return (
    <section aria-labelledby="organization-pro-grant-heading" className="rounded-xl border border-mist-100 bg-white p-5">
      <h2 id="organization-pro-grant-heading" className="text-lg font-bold text-navy-950">Give Organization Pro until a date</h2>
      <p className="mt-1 text-sm leading-6 text-muted">
        Gives every Organization Pro ability until the end of the chosen day (India time), then it ends by itself. No payment, checkout or auto-pay is set up. If the organization pays for a plan or has a trial with auto-pay, nothing is changed. A free plan given by the Sea N Shore team, or a free trial with no auto-pay, can be replaced after you confirm.
      </p>
      <form onSubmit={submit} noValidate className="mt-4 grid gap-4 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.4fr)_auto] sm:items-end">
        <label className="grid gap-1.5 text-sm font-semibold text-navy-900">
          Until
          <input
            type="date"
            required
            value={until}
            onChange={(event) => edited(() => setUntil(event.target.value))}
            className="min-h-11 rounded-xl border border-mist-100 bg-white px-3 text-sm font-normal"
          />
        </label>
        <label className="grid gap-1.5 text-sm font-semibold text-navy-900">
          Reason
          <input
            required
            value={reason}
            maxLength={1000}
            onChange={(event) => edited(() => setReason(event.target.value))}
            placeholder="Required, for the audit trail"
            className="min-h-11 rounded-xl border border-mist-100 bg-white px-3 text-sm font-normal"
          />
        </label>
        <button type="submit" disabled={pending || confirm !== null} className={primaryButtonClass}>
          Give Organization Pro
        </button>
      </form>
      {confirm ? (
        <div role="group" aria-label={`Confirm replacing the ${confirm.what}`} className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <p className="text-sm leading-6 text-amber-900">{confirm.current}</p>
          {confirm.warning ? (
            <p role="alert" className="mt-2 rounded-lg bg-red-50 p-2 text-sm font-semibold leading-6 text-red-800">{confirm.warning}</p>
          ) : null}
          <p className="mt-1 text-sm font-semibold leading-6 text-amber-900">{confirm.question}</p>
          <p className="mt-1 text-sm leading-6 text-amber-900">After that date the organization’s Organization Pro ends. No payment or auto-pay is set up.</p>
          <div className="mt-3 flex flex-wrap gap-3">
            <button type="button" onClick={() => send(true)} disabled={pending} className={primaryButtonClass}>
              Yes, replace the {confirm.what}
            </button>
            <button type="button" onClick={() => setConfirm(null)} disabled={pending} className={secondaryButtonClass}>
              Keep the {confirm.what}
            </button>
          </div>
        </div>
      ) : null}
      {feedback ? (
        <p
          role={feedback.tone === 'ok' ? 'status' : 'alert'}
          className={`mt-3 text-sm ${feedback.tone === 'ok' ? 'text-emerald-800' : feedback.tone === 'warning' ? 'rounded-xl bg-amber-50 p-3 font-semibold text-amber-900' : 'text-red-700'}`}
        >
          {feedback.text}
        </p>
      ) : null}
    </section>
  )
}
