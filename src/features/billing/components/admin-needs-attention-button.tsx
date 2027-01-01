'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { buttonClass } from '@/components/ui/interactive-styles'
import { markNeedsAttentionCheckedAction } from '../needs-attention-actions'

/** "Mark as checked" on one Needs attention item: records who checked it and when; nothing else changes. */
export function MarkNeedsAttentionChecked({ itemKey, label }: { itemKey: string; label: string }) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function markChecked() {
    setPending(true)
    setError(null)
    try {
      const result = await markNeedsAttentionCheckedAction({ key: itemKey })
      if (result.ok) startTransition(() => router.refresh())
      else setError(result.error)
    } catch {
      setError('It could not be marked as checked. Check your connection and try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="space-y-1">
      <button type="button" onClick={() => { void markChecked() }} disabled={pending} aria-busy={pending || undefined} className={buttonClass({ variant: 'secondary' })} aria-label={`Mark as checked: ${label}`}>
        {pending ? 'Saving…' : 'Mark as checked'}
      </button>
      {error ? <p className="text-xs font-medium text-rose-700" role="alert">{error}</p> : null}
    </div>
  )
}
