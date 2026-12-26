'use client'

import { Loader2, Play } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { startIncidentQuiz } from '../incident-actions'

/** Incidents (26 Dec): "Take the quiz" for a signed-in member who has not started it. No separate step. */
export function IncidentQuizStart({ slug }: { slug: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  function start() {
    setError(null)
    startTransition(async () => {
      const result = await startIncidentQuiz(slug)
      if (!result.ok) {
        setError(result.error)
        return
      }
      router.refresh()
    })
  }

  return (
    <div>
      <button
        type="button"
        onClick={start}
        disabled={pending}
        className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-navy-950 px-5 text-sm font-bold text-white transition hover:bg-navy-900 disabled:cursor-wait disabled:opacity-70"
      >
        {pending ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Play aria-hidden="true" className="size-4" />}
        Take the quiz
      </button>
      {error ? <p role="status" className="mt-3 text-sm text-rose-800">{error}</p> : null}
    </div>
  )
}
