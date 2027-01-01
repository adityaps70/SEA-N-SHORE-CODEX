'use client'

import { useCallback, useState, useTransition } from 'react'
import { Flag } from 'lucide-react'
import { BottomSheet } from '@/components/ui/mobile-sheet'
import { buttonClass, reportButtonClass } from '@/components/ui/interactive-styles'
import { reportOpportunityAction } from '../member-actions'
import { LIMITS, REPORT_REASONS } from '../options'
import { REPORT_COPY } from '../wording'
import { fieldClass, textareaClass } from './styles'

export function ReportOpportunityButton({ opportunityId, reported }: { opportunityId: string; reported: boolean }) {
  const [open, setOpen] = useState(false)
  const [sent, setSent] = useState(reported)
  const [error, setError] = useState('')
  const [pending, startTransition] = useTransition()
  const close = useCallback(() => setOpen(false), [])

  if (sent) return <p role="status" className="text-sm text-muted">{REPORT_COPY.sent}</p>

  function send(form: HTMLFormElement) {
    const data = new FormData(form)
    setError('')
    startTransition(async () => {
      const result = await reportOpportunityAction({ opportunityId, reason: data.get('reason'), details: String(data.get('details') ?? '') })
      if (result.ok) {
        setOpen(false)
        setSent(true)
      } else setError(result.error)
    })
  }

  return (
    <>
      <button type="button" onClick={() => { setError(''); setOpen(true) }} className={reportButtonClass}><Flag aria-hidden="true" className="size-4" /> Report</button>
      <BottomSheet open={open} onClose={close} title={REPORT_COPY.title}>
        <form className="grid gap-4 p-1" onSubmit={(event) => { event.preventDefault(); send(event.currentTarget) }}>
          <p className="text-sm leading-6 text-muted">{REPORT_COPY.intro}</p>
          <div className="grid gap-1.5">
            <label htmlFor="report-reason" className="text-sm font-semibold text-navy-950">Reason</label>
            <select id="report-reason" name="reason" className={fieldClass}>
              {REPORT_REASONS.map((reason) => <option key={reason} value={reason}>{REPORT_COPY.reasons[reason]}</option>)}
            </select>
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="report-details" className="text-sm font-semibold text-navy-950">Details <span className="font-normal text-muted">(optional)</span></label>
            <textarea id="report-details" name="details" rows={3} maxLength={LIMITS.reportDetails} className={textareaClass} />
          </div>
          {error ? <p role="alert" className="text-sm font-semibold text-red-700">{error}</p> : null}
          <button type="submit" disabled={pending} className={buttonClass({ size: 'md' })}>{pending ? 'Sending…' : 'Send report'}</button>
        </form>
      </BottomSheet>
    </>
  )
}
