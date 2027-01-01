'use client'

import { useState, useTransition } from 'react'
import { Loader2, LockKeyhole } from 'lucide-react'
import { setCourseStaffOnly } from '../company-training/private-training-actions'
import { STAFF_ONLY_HELP, STAFF_ONLY_LABEL } from '../company-training/private-training-rules'

/**
 * Private training (29 Dec 2026): the "Staff only" switch on an organization course. Shown only to the organization's
 * training managers when private training is on (or the course is already staff only).
 */
export function StaffOnlyPanel({ courseId, initialStaffOnly, privateTrainingOn }: { courseId: string; initialStaffOnly: boolean; privateTrainingOn: boolean }) {
  const [staffOnly, setStaffOnly] = useState(initialStaffOnly)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  function change(next: boolean) {
    if (!next && !window.confirm('Make this course public? Once published, anyone can find and join it.')) return
    setMessage(null)
    startTransition(async () => {
      const result = await setCourseStaffOnly(courseId, next)
      if (result.ok) {
        setStaffOnly(result.staffOnly)
        setMessage({ tone: 'ok', text: result.message })
      } else {
        setMessage({ tone: 'error', text: result.error })
      }
    })
  }

  return (
    <section aria-labelledby="staff-only-heading" className="rounded-[1.75rem] border border-mist-100 bg-white p-6 shadow-[var(--shadow-card)]">
      <div className="flex items-start gap-3">
        <LockKeyhole aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-teal-800" />
        <div className="min-w-0 flex-1">
          <h2 id="staff-only-heading" className="text-lg font-bold text-navy-950">{STAFF_ONLY_LABEL}</h2>
          <p className="mt-1 text-sm leading-6 text-muted">{STAFF_ONLY_HELP}</p>
          <label className="mt-4 inline-flex min-h-11 items-center gap-3 text-sm font-semibold text-navy-950">
            <input
              type="checkbox"
              className="size-5 rounded border-mist-300 text-teal-700 focus:ring-teal-500"
              checked={staffOnly}
              disabled={pending || (!staffOnly && !privateTrainingOn)}
              onChange={(event) => change(event.target.checked)}
            />
            Only my staff can see and open this course
            {pending ? <Loader2 aria-hidden="true" className="size-4 animate-spin text-muted" /> : null}
          </label>
          {!privateTrainingOn ? (
            <p className="mt-2 text-sm text-amber-800">Private training is switched off for your organization, so staff can’t open this course right now.</p>
          ) : null}
          {message ? (
            <p role={message.tone === 'error' ? 'alert' : 'status'} className={`mt-3 text-sm ${message.tone === 'error' ? 'text-red-700' : 'text-teal-800'}`}>{message.text}</p>
          ) : null}
        </div>
      </div>
    </section>
  )
}
