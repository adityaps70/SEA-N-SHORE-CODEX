'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Loader2 } from 'lucide-react'
import { enrolWithFreeCodeAction } from '../course-payment-actions'

type Props = {
  courseId: string
  courseSlug: string
  planId: string | null
  promoCode: string
  batchId?: string | null
  /** Why the member cannot enrol yet (e.g. no batch chosen). */
  blockedMessage?: string
}

/**
 * Free codes (owner, 28 Dec): a code that covers the whole price. No payment and no billing details: the member is
 * enrolled and goes straight to the course. The button stays disabled while the request runs, and the server turns a
 * second press into "already enrolled", so a double press gives one enrolment and one use.
 */
export function FreeCodeEnrolButton({ courseId, courseSlug, planId, promoCode, batchId = null, blockedMessage }: Props) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  return (
    <div className="space-y-2">
      <button
        type="button"
        disabled={pending || Boolean(blockedMessage)}
        onClick={() => startTransition(async () => {
          setError(null)
          const result = await enrolWithFreeCodeAction(courseId, {
            ...(planId ? { planId } : {}),
            promoCode,
            ...(batchId ? { batchId } : {}),
          })
          if (!result.ok) {
            setError(result.error)
            router.refresh()
            return
          }
          router.push(`/learn/courses/${result.courseSlug ?? courseSlug}/learn`)
        })}
        className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-navy-950 px-5 text-sm font-bold text-white transition hover:bg-navy-900 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {pending ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
        Enrol free with this code
      </button>
      {blockedMessage ? <p className="text-xs text-muted">{blockedMessage}</p> : <p className="text-xs text-muted">No payment needed. The course opens as soon as you are enrolled.</p>}
      {error ? <p role="alert" className="text-sm font-medium text-red-700">{error}</p> : null}
    </div>
  )
}
