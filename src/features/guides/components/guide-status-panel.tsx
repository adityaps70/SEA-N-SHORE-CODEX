'use client'

import { useActionState, useState } from 'react'
import { supportInputClass, supportPrimaryButtonClass, supportSecondaryButtonClass } from '@/features/support/components/form-styles'
import { deleteGuideAction, setGuideStatusAction, type GuideFormState } from '../admin-actions'
import type { GuideStatus } from '../guide-policy'

/** SEO round 1 (8): publish, unpublish or delete one guide. */
export function GuideStatusPanel({ guideId, status, publicPath }: { guideId: string; status: GuideStatus; publicPath: string }) {
  const [statusState, statusAction, statusPending] = useActionState<GuideFormState, FormData>(setGuideStatusAction, { status: 'idle' })
  const [deleteState, deleteAction, deletePending] = useActionState<GuideFormState, FormData>(deleteGuideAction, { status: 'idle' })
  const [confirm, setConfirm] = useState('')
  const published = status === 'published'

  return (
    <section aria-labelledby="guide-status-heading" className="grid gap-4 rounded-2xl border border-mist-100 bg-white p-4">
      <div>
        <h2 id="guide-status-heading" className="text-base font-semibold text-navy-950">{published ? 'Published' : 'Draft'}</h2>
        <p className="mt-0.5 text-sm text-muted">
          {published
            ? <>Public at <a href={publicPath} className="font-semibold text-ocean-700 underline" target="_blank" rel="noreferrer">{publicPath}</a>, listed on the guides page and in the sitemap.</>
            : 'Only administrators can see drafts. Publish to put it on the guides page and in Google’s sitemap.'}
        </p>
      </div>
      <form action={statusAction} className="grid gap-2">
        <input type="hidden" name="guideId" value={guideId} />
        <input type="hidden" name="status" value={published ? 'draft' : 'published'} />
        <div>
          <button type="submit" disabled={statusPending} className={published ? supportSecondaryButtonClass : supportPrimaryButtonClass}>
            {statusPending ? 'Saving…' : published ? 'Unpublish' : 'Publish'}
          </button>
        </div>
        {!published ? <p className="text-xs text-muted">Save your changes first: publishing uses the last saved version.</p> : null}
        {statusState.status !== 'idle' ? (
          <p role={statusState.status === 'error' ? 'alert' : 'status'} className={statusState.status === 'error' ? 'text-sm text-red-700' : 'text-sm text-teal-800'}>{statusState.message}</p>
        ) : null}
      </form>
      <details className="rounded-xl border border-rose-100 p-3">
        <summary className="cursor-pointer text-sm font-semibold text-rose-700">Delete this guide</summary>
        <form action={deleteAction} className="mt-3 grid gap-2">
          <input type="hidden" name="guideId" value={guideId} />
          <label htmlFor="guide-delete-confirm" className="text-sm text-navy-900">Type <strong>delete</strong> to confirm. This cannot be undone.</label>
          <input id="guide-delete-confirm" name="confirm" value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="off" className={supportInputClass} />
          <div>
            <button type="submit" disabled={deletePending || confirm !== 'delete'} className="inline-flex min-h-11 items-center rounded-lg border border-rose-300 bg-white px-4 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50">
              {deletePending ? 'Deleting…' : 'Delete guide'}
            </button>
          </div>
          {deleteState.status === 'error' ? <p role="alert" className="text-sm text-red-700">{deleteState.message}</p> : null}
        </form>
      </details>
    </section>
  )
}
