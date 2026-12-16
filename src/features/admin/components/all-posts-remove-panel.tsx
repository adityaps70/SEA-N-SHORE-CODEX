'use client'

import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'
import { ShieldX } from 'lucide-react'
import { removePostFromAllPosts } from '../all-posts-actions'

/**
 * Admin › All posts › Remove: the Moderation note is the reason, required as in Moderation. Collapsed until opened, so
 * a long list stays readable and a post is never removed by one stray click.
 */
export function AllPostsRemovePanel({ postId }: { postId: string }) {
  const router = useRouter()
  const noteId = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [message, setMessage] = useState('')
  const [isError, setIsError] = useState(false)
  const [pending, startTransition] = useTransition()

  function remove() {
    setMessage('')
    setIsError(false)
    if (!reason.trim()) {
      setIsError(true)
      setMessage('Add a moderation note before removing this post.')
      return
    }
    startTransition(async () => {
      try {
        const result = await removePostFromAllPosts({ postId, reason })
        if (!result.ok) {
          setIsError(true)
          setMessage(result.error)
          return
        }
        setMessage('Post removed. It is in Deleted content for 30 days.')
        setReason('')
        setOpen(false)
        router.refresh()
      } catch {
        setIsError(true)
        setMessage('The post could not be removed. Refresh this page and try again.')
      }
    })
  }

  return (
    <div className="space-y-2">
      {open ? (
        <div className="space-y-2 rounded-xl border border-mist-100 bg-mist-50/70 p-3">
          <label htmlFor={noteId} className="block text-xs font-bold uppercase tracking-[0.08em] text-muted">
            Reason for removal (moderator note)
          </label>
          <textarea
            id={noteId}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={3}
            maxLength={4000}
            placeholder="Record why this post is removed."
            className="w-full resize-y rounded-lg border border-mist-200 bg-white px-3 py-2 text-sm text-ink outline-none focus:border-ocean-500"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={remove}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-red-700 px-3 text-xs font-bold text-white hover:bg-red-800 disabled:cursor-wait disabled:opacity-60"
            >
              <ShieldX aria-hidden="true" className="size-3.5" /> {pending ? 'Removing…' : 'Remove post'}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setOpen(false)
                setMessage('')
              }}
              className="inline-flex min-h-9 items-center rounded-xl border border-mist-200 bg-white px-3 text-xs font-bold text-navy-950 hover:bg-mist-50 disabled:opacity-60"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3 text-xs font-bold text-red-800 hover:bg-red-50"
        >
          <ShieldX aria-hidden="true" className="size-3.5" /> Remove…
        </button>
      )}
      {message ? (
        <p
          role="status"
          aria-live="polite"
          className={`rounded-lg px-3 py-2 text-xs font-semibold ${isError ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-800'}`}
        >
          {message}
        </p>
      ) : null}
    </div>
  )
}
