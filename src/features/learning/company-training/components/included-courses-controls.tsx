'use client'

import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'
import { giveIncludedCourseAction, removeIncludedCourseAction, type IncludedActionResult } from '../included-courses-actions'
import { INCLUDED_NOBODY_ELIGIBLE, INCLUDED_NOTHING_TO_GIVE, includedRemoveQuestion } from '../included-courses-rules'

/**
 * Private training, our own public courses free for staff (owner, 30 Dec 2026): the training manager's controls on the
 * Crew view. Giving a course shows the server's plain-words answer and refreshes the page; taking one back is
 * confirmed first. Free seats only: nothing here starts a payment.
 */

const fieldClass = 'mt-1.5 min-h-11 w-full rounded-xl border border-mist-200 bg-white px-3 text-sm text-navy-950 outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-100'
const primaryButton = 'inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl bg-navy-950 px-4 text-sm font-bold text-white transition hover:bg-navy-900 disabled:cursor-not-allowed disabled:opacity-60'
const quietDanger = 'inline-flex min-h-10 cursor-pointer items-center justify-center rounded-xl px-3 text-sm font-bold text-red-700 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60'

function useAction() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [result, setResult] = useState<IncludedActionResult | null>(null)
  function run(work: () => Promise<IncludedActionResult>, after?: (result: IncludedActionResult) => void) {
    startTransition(async () => {
      const outcome = await work().catch(() => ({ ok: false as const, error: 'Something went wrong. Please try again.' }))
      setResult(outcome)
      after?.(outcome)
      if (outcome.ok) router.refresh()
    })
  }
  return { pending, result, run }
}

function Message({ result }: { result: IncludedActionResult | null }) {
  if (!result) return null
  return result.ok
    ? <p role="status" className="text-sm font-medium text-emerald-800">{result.message}</p>
    : <p role="alert" className="text-sm font-medium text-red-700">{result.error}</p>
}

export type IncludedCourseChoice = {
  courseId: string
  title: string
  paid: boolean
  batches: Array<{ id: string; label: string }> | null
  givenTo: string[]
}

export type IncludedStaffChoice = { profileId: string; name: string; detail: string | null }

export function GiveIncludedCourseForm({ companyId, courses, staff, disabled }: { companyId: string; courses: IncludedCourseChoice[]; staff: IncludedStaffChoice[]; disabled?: boolean }) {
  const id = useId()
  const { pending, result, run } = useAction()
  const [courseId, setCourseId] = useState(courses[0]?.courseId ?? '')
  const [chosen, setChosen] = useState<string[]>([])
  const [batchId, setBatchId] = useState('')
  const course = courses.find((option) => option.courseId === courseId) ?? null
  if (!courses.length) return <p className="text-sm leading-6 text-muted">{INCLUDED_NOTHING_TO_GIVE}</p>
  const eligible = course ? staff.filter((person) => !course.givenTo.includes(person.profileId)) : []
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        run(() => giveIncludedCourseAction(companyId, { courseId, profileIds: chosen, batchId: batchId || null }), (outcome) => {
          if (outcome.ok) setChosen([])
        })
      }}
    >
      <div className={`grid gap-3 ${course?.batches ? 'sm:grid-cols-2' : ''}`}>
        <label className="block text-sm font-semibold text-navy-950" htmlFor={`${id}-course`}>
          Course
          <select id={`${id}-course`} className={fieldClass} value={courseId} onChange={(event) => { setCourseId(event.target.value); setChosen([]); setBatchId('') }}>
            {courses.map((option) => <option key={option.courseId} value={option.courseId}>{option.title}{option.paid ? ' · paid course, free for your staff' : ' · free course'}</option>)}
          </select>
        </label>
        {course?.batches ? (
          <label className="block text-sm font-semibold text-navy-950" htmlFor={`${id}-batch`}>
            Class
            <select id={`${id}-batch`} className={fieldClass} value={batchId} onChange={(event) => setBatchId(event.target.value)} required>
              <option value="">Choose a class</option>
              {course.batches.map((batch) => <option key={batch.id} value={batch.id}>{batch.label}</option>)}
            </select>
          </label>
        ) : null}
      </div>
      <fieldset className="rounded-xl border border-mist-200 p-3">
        <legend className="px-1 text-sm font-bold text-navy-950">Staff</legend>
        {eligible.length ? (
          <ul className="grid max-h-72 gap-1 overflow-y-auto sm:grid-cols-2">
            {eligible.map((person) => (
              <li key={person.profileId}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-mist-50">
                  <input
                    type="checkbox"
                    className="size-4 accent-ocean-700"
                    checked={chosen.includes(person.profileId)}
                    onChange={(event) => setChosen((current) => event.target.checked ? [...current, person.profileId] : current.filter((value) => value !== person.profileId))}
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-navy-950">{person.name}</span>
                    {person.detail ? <span className="block truncate text-xs text-muted">{person.detail}</span> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{INCLUDED_NOBODY_ELIGIBLE}</p>
        )}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={primaryButton} disabled={pending || disabled || !chosen.length}>
          {pending ? 'Giving…' : chosen.length ? `Give to ${chosen.length} staff` : 'Give course'}
        </button>
        <Message result={result} />
      </div>
    </form>
  )
}

export function RemoveIncludedCourseButton({ companyId, seatId, courseTitle, learnerName }: { companyId: string; seatId: string; courseTitle: string; learnerName: string }) {
  const { pending, result, run } = useAction()
  return (
    <span className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={quietDanger}
        disabled={pending}
        onClick={() => {
          if (window.confirm(includedRemoveQuestion(courseTitle, learnerName))) run(() => removeIncludedCourseAction(companyId, seatId))
        }}
      >
        {pending ? 'Removing…' : 'Remove'}
      </button>
      <Message result={result} />
    </span>
  )
}
