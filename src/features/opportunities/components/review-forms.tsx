'use client'

import { useActionState, useState, useTransition } from 'react'
import { buttonClass, reportButtonClass, secondaryButtonClass } from '@/components/ui/interactive-styles'
import { submitWithoutReset } from '@/lib/forms/submit-without-reset'
import { decideListingAction, resolveListingReportsAction, setListingFeaturedAction, takeDownListingAction, type ReviewActionState } from '../admin-actions'
import { LIMITS, LISTING_TERMS, REVIEW_CHECKS } from '../options'
import { REVIEW_COPY } from '../wording'
import { textareaClass } from './styles'

const IDLE: ReviewActionState = { status: 'idle' }

function Outcome({ state }: { state: ReviewActionState }) {
  if (state.status === 'idle') return null
  return <p role={state.status === 'error' ? 'alert' : 'status'} className={`text-sm font-semibold ${state.status === 'error' ? 'text-red-700' : 'text-emerald-800'}`}>{state.message}</p>
}

type Decision = 'approve' | 'changes' | 'reject'
const DECISIONS: Array<{ value: Decision; label: string }> = [
  { value: 'approve', label: 'Approve' },
  { value: 'changes', label: 'Ask for changes' },
  { value: 'reject', label: 'Reject' },
]

/** The reviewer's decision about the version on screen. */
export function ReviewDecisionForm({ opportunityId, versionId, submittedAt, termMonths, featured, keptEndDate }: {
  opportunityId: string
  versionId: string
  submittedAt: string
  termMonths: number
  featured: boolean
  /** Set while the listing is still running: approving an edit keeps this date, so there is no length to choose. */
  keptEndDate: string | null
}) {
  const [state, action, pending] = useActionState(decideListingAction.bind(null, opportunityId), IDLE)
  const [decision, setDecision] = useState<Decision>('approve')
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const allChecked = REVIEW_CHECKS.every((check) => checked.has(check))

  return (
    <form action={action} onSubmit={(event) => submitWithoutReset(event, action)} className="grid gap-4">
      <input type="hidden" name="versionId" value={versionId} />
      <input type="hidden" name="submittedAt" value={submittedAt} />
      <fieldset>
        <legend className="text-sm font-semibold text-navy-950">Decision</legend>
        <div className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1">
          {DECISIONS.map((option) => (
            <label key={option.value} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-navy-950">
              <input type="radio" name="decision" value={option.value} checked={decision === option.value} onChange={() => setDecision(option.value)} className="size-4 accent-ocean-700" />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>

      {decision === 'approve' ? (
        <>
          <fieldset>
            <legend className="text-sm font-semibold text-navy-950">Checklist</legend>
            <div className="mt-1.5 grid gap-1">
              {REVIEW_CHECKS.map((check) => (
                <label key={check} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-navy-950">
                  <input
                    type="checkbox"
                    name={`check_${check}`}
                    checked={checked.has(check)}
                    onChange={(event) => {
                      const next = new Set(checked)
                      if (event.target.checked) next.add(check)
                      else next.delete(check)
                      setChecked(next)
                    }}
                    className="size-4 shrink-0 accent-ocean-700"
                  />
                  {REVIEW_COPY.checklist[check]}
                </label>
              ))}
            </div>
          </fieldset>
          <p className="text-sm leading-5 text-muted">{REVIEW_COPY.needMore}</p>
          {keptEndDate ? (
            <div>
              <p className="text-sm font-semibold text-navy-950">Runs until {keptEndDate}</p>
              <p className="mt-1 text-sm leading-5 text-muted">{REVIEW_COPY.endDateKept}</p>
            </div>
          ) : (
            <fieldset>
              <legend className="text-sm font-semibold text-navy-950">Runs for</legend>
              <div className="mt-1.5 flex gap-5">
                {LISTING_TERMS.map((term) => (
                  <label key={term} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-navy-950">
                    <input type="radio" name="termMonths" value={term} defaultChecked={term === termMonths} className="size-4 accent-ocean-700" />
                    {term} months
                  </label>
                ))}
              </div>
              <p className="text-sm leading-5 text-muted">{REVIEW_COPY.newPeriod}</p>
            </fieldset>
          )}
          <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm text-navy-950">
            <input type="checkbox" name="featured" defaultChecked={featured} className="size-4 accent-ocean-700" />
            Featured: show it before the other listings
          </label>
        </>
      ) : (
        <div className="grid gap-1.5">
          <label htmlFor="review-reason" className="text-sm font-semibold text-navy-950">Reason, for the business to read</label>
          <textarea key={decision} id="review-reason" name="reason" rows={4} required maxLength={LIMITS.reason} className={textareaClass} />
        </div>
      )}

      <Outcome state={state} />
      <button type="submit" disabled={pending || (decision === 'approve' && !allChecked)} className={`${buttonClass({ size: 'md' })} justify-self-start`}>
        {pending ? 'Saving…' : decision === 'approve' ? 'Approve listing' : decision === 'changes' ? 'Send back' : 'Reject listing'}
      </button>
    </form>
  )
}

export function TakeDownForm({ opportunityId }: { opportunityId: string }) {
  const [state, action, pending] = useActionState(takeDownListingAction.bind(null, opportunityId), IDLE)
  return (
    <form action={action} onSubmit={(event) => submitWithoutReset(event, action)} className="grid gap-3">
      <div className="grid gap-1.5">
        <label htmlFor="take-down-reason" className="text-sm font-semibold text-navy-950">Reason, for the business to read</label>
        <textarea id="take-down-reason" name="reason" rows={3} required maxLength={LIMITS.reason} className={textareaClass} />
      </div>
      <Outcome state={state} />
      <button type="submit" disabled={pending} className={`${reportButtonClass} justify-self-start`}>{pending ? 'Saving…' : 'Take down for good'}</button>
    </form>
  )
}

/** One press, one change: Featured on or off, or the open reports handled. */
export function ReviewQuickButton({ opportunityId, kind }: { opportunityId: string; kind: 'feature' | 'unfeature' | 'resolve_reports' }) {
  const [state, setState] = useState<ReviewActionState>(IDLE)
  const [pending, startTransition] = useTransition()
  const label = { feature: 'Make featured', unfeature: 'Stop featuring', resolve_reports: 'Mark reports as handled' }[kind]
  return (
    <div className="grid justify-items-start gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() => startTransition(async () => {
          setState(kind === 'resolve_reports' ? await resolveListingReportsAction(opportunityId) : await setListingFeaturedAction(opportunityId, kind === 'feature'))
        })}
        className={secondaryButtonClass}
      >
        {label}
      </button>
      <Outcome state={state} />
    </div>
  )
}
