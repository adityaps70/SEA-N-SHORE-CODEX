'use client'

import { useCallback, useState, useTransition } from 'react'
import { BottomSheet } from '@/components/ui/mobile-sheet'
import { buttonClass } from '@/components/ui/interactive-styles'
import { sendInterestAction } from '../member-actions'
import { LIMITS } from '../options'
import { INTEREST_COPY, OPPORTUNITY_NOTICE, OPPORTUNITY_NOTICE_VERSION } from '../wording'
import { textareaClass } from './styles'

/** "I'm interested": an optional note, and the notice to accept before the request goes out. */
export function InterestButton({ opportunityId }: { opportunityId: string }) {
  const [open, setOpen] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [error, setError] = useState('')
  const [pending, startTransition] = useTransition()
  // Stable: the sheet moves the focus whenever this changes.
  const close = useCallback(() => setOpen(false), [])

  function send(form: HTMLFormElement) {
    const note = String(new FormData(form).get('note') ?? '')
    setError('')
    startTransition(async () => {
      const result = await sendInterestAction({ opportunityId, note, noticeAccepted: accepted, noticeVersion: OPPORTUNITY_NOTICE_VERSION })
      if (result.ok) setOpen(false)
      else setError(result.fieldErrors?.note?.[0] ?? result.error)
    })
  }

  return (
    <>
      <button type="button" onClick={() => { setError(''); setOpen(true) }} className={`${buttonClass({ size: 'md' })} w-full`}>{INTEREST_COPY.button}</button>
      <BottomSheet open={open} onClose={close} title={INTEREST_COPY.title}>
        <form className="grid gap-4 p-1" onSubmit={(event) => { event.preventDefault(); send(event.currentTarget) }}>
          <p className="text-sm leading-6 text-muted">{INTEREST_COPY.intro}</p>
          <div className="grid gap-1.5">
            <label htmlFor="interest-note" className="text-sm font-semibold text-navy-950">{INTEREST_COPY.noteLabel} <span className="font-normal text-muted">(optional, up to {LIMITS.interestNote} characters)</span></label>
            <textarea id="interest-note" name="note" rows={3} maxLength={LIMITS.interestNote} placeholder={INTEREST_COPY.notePlaceholder} className={textareaClass} />
          </div>
          <div className="rounded-xl bg-mist-50 px-4 py-3">
            <p className="text-sm leading-6 text-ink">{OPPORTUNITY_NOTICE}</p>
            <label className="mt-2 flex min-h-10 cursor-pointer items-center gap-2.5 text-sm font-semibold text-navy-950">
              <input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} className="size-4 shrink-0 accent-ocean-700" />
              {INTEREST_COPY.acceptNotice}
            </label>
          </div>
          {error ? <p role="alert" className="text-sm font-semibold text-red-700">{error}</p> : null}
          <button type="submit" disabled={pending || !accepted} className={buttonClass({ size: 'md' })}>{pending ? 'Sending…' : INTEREST_COPY.send}</button>
        </form>
      </BottomSheet>
    </>
  )
}
