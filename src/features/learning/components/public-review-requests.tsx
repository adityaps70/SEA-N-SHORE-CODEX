'use client'

import { useState, useTransition } from 'react'
import { Globe2, Loader2 } from 'lucide-react'
import { primaryButtonClass, secondaryButtonClass } from '@/components/ui/interactive-styles'
import { decideCoursePublicReview } from '../company-training/public-review-actions'
import type { PublicReviewRequest } from '../company-training/public-review-repository'

/**
 * Private training 3c: requests to make a published staff-only course public, on Sea N Shore's course review page.
 * Each course stays staff only until a platform administrator approves it.
 */

function requestedOn(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(date)
}

function RequestRow({ request, canDecide }: { request: PublicReviewRequest; canDecide: boolean }) {
  const [reason, setReason] = useState('')
  const [result, setResult] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [pending, startTransition] = useTransition()
  const decided = result?.tone === 'ok'
  const on = requestedOn(request.requestedAt)

  function decide(decision: 'approve' | 'decline') {
    setResult(null)
    startTransition(async () => {
      const outcome = await decideCoursePublicReview(request.courseId, decision, decision === 'decline' ? reason : null)
      setResult(outcome.ok ? { tone: 'ok', text: outcome.message } : { tone: 'error', text: outcome.error })
    })
  }

  return (
    <li className="rounded-2xl border border-mist-100 bg-white p-4">
      <p className="font-bold text-navy-950">{request.title}</p>
      <p className="mt-1 text-sm text-muted">
        {request.organizationName} · now for its staff only · asked to be for everyone on Sea N Shore
        {on ? ` on ${on}` : ''}{request.requestedByName ? ` by ${request.requestedByName}` : ''}
      </p>
      {canDecide && !decided ? (
        <div className="mt-3 space-y-2">
          <label className="block text-sm font-semibold text-navy-950">
            Reason if you decline <span className="font-normal text-muted">(optional, sent to the organization)</span>
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={2000}
              className="mt-1 min-h-16 w-full rounded-xl border border-mist-200 px-3 py-2 text-sm"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={pending} onClick={() => decide('approve')} className={primaryButtonClass}>
              {pending ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null} Approve: make it public
            </button>
            <button type="button" disabled={pending} onClick={() => decide('decline')} className={secondaryButtonClass}>
              Decline: keep it staff only
            </button>
          </div>
        </div>
      ) : null}
      {!canDecide ? <p className="mt-2 text-xs font-semibold text-muted">View only: a Sea N Shore platform administrator decides this.</p> : null}
      {result ? (
        <p role={result.tone === 'error' ? 'alert' : 'status'} className={`mt-2 text-sm ${result.tone === 'error' ? 'text-red-700' : 'text-teal-800'}`}>{result.text}</p>
      ) : null}
    </li>
  )
}

export function PublicReviewRequests({ requests, canDecide }: { requests: PublicReviewRequest[]; canDecide: boolean }) {
  if (!requests.length) return null
  return (
    <section aria-labelledby="public-review-heading" className="rounded-[1.5rem] border border-amber-200 bg-amber-50/60 p-5 sm:p-6">
      <h2 id="public-review-heading" className="inline-flex items-center gap-2 text-lg font-bold text-navy-950">
        <Globe2 aria-hidden="true" className="size-5 text-amber-800" /> Staff-only courses asking to become public
      </h2>
      <p className="mt-1 text-sm leading-6 text-navy-900">
        These published courses are for the organization’s staff only. Each stays staff only until you approve it.
      </p>
      <ul className="mt-4 space-y-3">
        {requests.map((request) => <RequestRow key={request.courseId} request={request} canDecide={canDecide} />)}
      </ul>
    </section>
  )
}
