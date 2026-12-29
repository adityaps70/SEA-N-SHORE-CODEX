'use client'

import { useState, useTransition } from 'react'
import { giveOrganizationProUntil } from '../private-training-admin-actions'

/**
 * "Give Organization Pro until <date>" (owner, 29 Dec 2026): every Organization Pro capability until the chosen day,
 * with a reason. Never a payment or auto-pay; an organization that already has a plan is left unchanged, with a warning.
 */
export function AdminOrganizationProGrant({ companyId }: { companyId: string }) {
  const [until, setUntil] = useState('')
  const [reason, setReason] = useState('')
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'warning' | 'error'; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  function submit(event: React.FormEvent) {
    event.preventDefault()
    setFeedback(null)
    startTransition(async () => {
      const result = await giveOrganizationProUntil({ companyId, until, reason })
      if (!result.ok) {
        setFeedback({ tone: result.warning ? 'warning' : 'error', text: result.error })
        return
      }
      setFeedback({ tone: 'ok', text: result.message })
      setReason('')
    })
  }

  return (
    <section aria-labelledby="organization-pro-grant-heading" className="rounded-xl border border-mist-100 bg-white p-5">
      <h2 id="organization-pro-grant-heading" className="text-lg font-bold text-navy-950">Give Organization Pro until a date</h2>
      <p className="mt-1 text-sm leading-6 text-muted">
        Gives every Organization Pro ability until the end of the chosen day (India time), then it ends by itself. No payment, checkout or auto-pay is set up. If the organization already pays for a plan, nothing is changed.
      </p>
      <form onSubmit={submit} noValidate className="mt-4 grid gap-4 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.4fr)_auto] sm:items-end">
        <label className="grid gap-1.5 text-sm font-semibold text-navy-900">
          Until
          <input
            type="date"
            required
            value={until}
            onChange={(event) => setUntil(event.target.value)}
            className="min-h-11 rounded-xl border border-mist-100 bg-white px-3 text-sm font-normal"
          />
        </label>
        <label className="grid gap-1.5 text-sm font-semibold text-navy-900">
          Reason
          <input
            required
            value={reason}
            maxLength={1000}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Required, for the audit trail"
            className="min-h-11 rounded-xl border border-mist-100 bg-white px-3 text-sm font-normal"
          />
        </label>
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 rounded-xl bg-navy-950 px-4 text-sm font-bold text-white transition-colors enabled:hover:bg-navy-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Give Organization Pro
        </button>
      </form>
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
