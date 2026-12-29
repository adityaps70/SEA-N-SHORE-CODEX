'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { acceptStaffConsentAction, startStaffCourseAction, type StaffCourseActionResult } from '../staff-course-actions'

/** Private training (29 Dec 2026): the member's buttons on My Learning. Each shows the server's answer next to it. */

const primaryButton = 'inline-flex min-h-11 items-center justify-center rounded-xl bg-navy-950 px-4 text-sm font-bold text-white transition hover:bg-navy-900 disabled:cursor-not-allowed disabled:opacity-60'
const secondaryButton = 'inline-flex min-h-10 items-center justify-center rounded-xl border border-mist-200 bg-white px-3 text-sm font-bold text-navy-950 transition hover:border-ocean-300 hover:bg-ocean-50 disabled:cursor-not-allowed disabled:opacity-60'

function Answer({ result }: { result: StaffCourseActionResult | null }) {
  if (!result) return null
  return result.ok
    ? <p role="status" className="text-sm font-medium text-emerald-800">{result.message}</p>
    : <p role="alert" className="text-sm font-medium text-red-700">{result.error}</p>
}

export function AcceptStaffConsentButton({ companyId }: { companyId: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [result, setResult] = useState<StaffCourseActionResult | null>(null)
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={primaryButton}
        disabled={pending}
        onClick={() => startTransition(async () => {
          const outcome = await acceptStaffConsentAction(companyId).catch(() => ({ ok: false as const, error: 'Something went wrong. Please try again.' }))
          setResult(outcome)
          if (outcome.ok) router.refresh()
        })}
      >
        {pending ? 'Saving…' : 'Accept and continue'}
      </button>
      <Answer result={result} />
    </span>
  )
}

export function StartStaffCourseButton({ courseId, label }: { courseId: string; label: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [result, setResult] = useState<StaffCourseActionResult | null>(null)
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={secondaryButton}
        disabled={pending}
        onClick={() => startTransition(async () => {
          const outcome = await startStaffCourseAction(courseId).catch(() => ({ ok: false as const, error: 'Something went wrong. Please try again.' }))
          if (outcome.ok && outcome.href) {
            router.push(outcome.href)
            return
          }
          setResult(outcome)
        })}
      >
        {pending ? 'Opening…' : label}
      </button>
      <Answer result={result} />
    </span>
  )
}
