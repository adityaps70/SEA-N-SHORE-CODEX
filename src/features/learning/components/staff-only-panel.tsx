'use client'

import { useState, useTransition } from 'react'
import { Clock3, Loader2, LockKeyhole } from 'lucide-react'
import { cancelCoursePublicReview, setCourseAudience } from '../company-training/private-training-actions'
import {
  PUBLIC_REVIEW_WAITING,
  STAFF_ONLY_HELP,
  STAFF_ONLY_LABEL,
  type CourseAudience,
} from '../company-training/private-training-rules'
import { CourseAudienceQuestion } from './course-audience-question'

/**
 * Private training (29 Dec 2026): the "Staff only" setting on an organization course, asked as "Who is this course
 * for?" (3c). Shown only to the organization's training managers when private training is on (or the course is
 * already staff only). A published staff-only course goes public only after Sea N Shore's review; meanwhile the panel
 * shows the request and lets them cancel it.
 */
export function StaffOnlyPanel({
  courseId,
  initialAudience,
  privateTrainingOn,
  everPublished = false,
  initialPublicReviewRequested = false,
}: {
  courseId: string
  initialAudience: CourseAudience | null
  privateTrainingOn: boolean
  everPublished?: boolean
  initialPublicReviewRequested?: boolean
}) {
  const [audience, setAudience] = useState<CourseAudience | null>(initialAudience)
  const [reviewRequested, setReviewRequested] = useState(initialPublicReviewRequested)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  function change(next: CourseAudience) {
    if (next === audience) return
    if (next === 'everyone' && audience === 'staff') {
      const question = everPublished
        ? 'Ask Sea N Shore to make this course public? It stays staff only until Sea N Shore approves it. Then anyone can find and join it.'
        : 'Make this course public? Once published, anyone can find and join it.'
      if (!window.confirm(question)) return
    }
    setMessage(null)
    startTransition(async () => {
      const result = await setCourseAudience(courseId, next)
      if (result.ok) {
        setAudience(result.audience)
        setReviewRequested(result.publicReviewRequested)
        setMessage({ tone: 'ok', text: result.message })
      } else {
        setMessage({ tone: 'error', text: result.error })
      }
    })
  }

  function cancelRequest() {
    setMessage(null)
    startTransition(async () => {
      const result = await cancelCoursePublicReview(courseId)
      if (result.ok) {
        setReviewRequested(false)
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
          <div className="mt-4">
            <CourseAudienceQuestion
              value={audience}
              onChange={change}
              disabled={pending || reviewRequested}
              staffDisabled={!privateTrainingOn}
            />
          </div>
          {pending ? <Loader2 aria-label="Saving" className="mt-2 size-4 animate-spin text-muted" /> : null}
          {audience === null && privateTrainingOn ? (
            <p className="mt-2 text-sm font-semibold text-amber-800">Answer this before you send the course for review.</p>
          ) : null}
          {reviewRequested ? (
            <div className="mt-3 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950">
              <p className="flex items-center gap-2 font-bold">
                <Clock3 aria-hidden="true" className="size-4 shrink-0" /> {PUBLIC_REVIEW_WAITING}
              </p>
              <p className="mt-1 leading-6">Until Sea N Shore approves it, only your staff can find and open this course.</p>
              <button
                type="button"
                onClick={cancelRequest}
                disabled={pending}
                className="mt-2 inline-flex min-h-11 items-center rounded-xl border border-sky-300 bg-white px-4 py-2 text-sm font-bold text-navy-950 transition hover:border-teal-400 disabled:opacity-60"
              >
                Cancel the request
              </button>
            </div>
          ) : null}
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
