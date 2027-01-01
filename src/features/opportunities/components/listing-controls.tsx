'use client'

import { useState, useTransition } from 'react'
import { primaryButtonClass, reportButtonClass, secondaryButtonClass } from '@/components/ui/interactive-styles'
import { changeListingAction, discardListingDraftAction, type ListingActionResult, type ListingChange } from '../listing-actions'

export type ListingControl = ListingChange | 'discard_edit' | 'delete_draft'

const CONTROLS: Record<ListingControl, { label: string; look: string; question?: string }> = {
  edit: { label: 'Make changes', look: primaryButtonClass },
  take_back: { label: 'Take back to change it', look: secondaryButtonClass },
  pause: { label: 'Pause', look: secondaryButtonClass },
  resume: { label: 'Show to members again', look: primaryButtonClass },
  close: { label: 'Close listing', look: reportButtonClass, question: 'Close this listing for good? Members will no longer see it. You can still answer the requests you received.' },
  discard_edit: { label: 'Delete these changes', look: reportButtonClass, question: 'Delete these changes? The approved listing stays as it is.' },
  delete_draft: { label: 'Delete draft', look: reportButtonClass, question: 'Delete this listing and its documents?' },
}

/** The buttons a manager has for a listing right now. Which ones is decided on the server. */
export function ListingControls({ opportunityId, organizationSlug, controls }: { opportunityId: string; organizationSlug: string; controls: ListingControl[] }) {
  const [result, setResult] = useState<ListingActionResult | null>(null)
  const [pending, startTransition] = useTransition()
  if (!controls.length) return null

  function press(control: ListingControl) {
    const { question } = CONTROLS[control]
    if (question && !window.confirm(question)) return
    setResult(null)
    startTransition(async () => {
      setResult(control === 'discard_edit' || control === 'delete_draft'
        ? await discardListingDraftAction(opportunityId, organizationSlug)
        : await changeListingAction(opportunityId, control))
    })
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {controls.map((control) => (
          <button key={control} type="button" disabled={pending} onClick={() => press(control)} className={CONTROLS[control].look}>{CONTROLS[control].label}</button>
        ))}
      </div>
      {result ? <p role={result.ok ? 'status' : 'alert'} className={`mt-2 text-sm font-semibold ${result.ok ? 'text-emerald-800' : 'text-red-700'}`}>{result.ok ? result.message : result.error}</p> : null}
    </div>
  )
}
