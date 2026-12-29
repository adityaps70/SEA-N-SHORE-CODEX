'use client'

import { useRouter } from 'next/navigation'
import { useMemo, useState, useTransition } from 'react'
import { Loader2, Search, UserPlus, Users } from 'lucide-react'
import { addStaffToCourse } from '../course-roster-actions'
import type { StaffAddOutcome, StaffCandidate } from '../course-roster-repository'
import { STAFF_PICKER_MAX } from '../company-training/private-training-rules'

export type StaffPickerBatch = { id: string; title: string; closedLabel: string | null; seatsLeft: number | null }

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`
}

export function staffAddedText(outcome: StaffAddOutcome) {
  const parts = [`Added ${plural(outcome.added, 'person', 'people')}.`]
  if (outcome.alreadyEnrolled) parts.push(`${plural(outcome.alreadyEnrolled, 'person was', 'people were')} already on the course.`)
  if (outcome.notStaff) parts.push(`${plural(outcome.notStaff, 'person', 'people')} could not be added: only people on your staff list who accepted the sharing terms can join.`)
  return parts.join(' ')
}

/**
 * Private training (owner, 29 Dec 2026): "Add from staff list" on a staff-only course. Lists the organization's staff
 * who can join and are not on the course yet (searched on the server by name, vessel or rank), lets a training manager
 * select several and adds them in one go, into a batch on a batch course. The server checks everything again.
 *
 * `batches` offers a choice of batch (the Learners page); `batch` fixes it (the batch's own page); neither means a
 * self-paced course.
 */
export function CourseStaffPicker({
  courseId,
  candidates,
  more,
  waitingForConsent,
  search,
  searchPath,
  keepParams = {},
  batches,
  batch,
  defaultBatchId = null,
}: {
  courseId: string
  candidates: readonly StaffCandidate[]
  more: boolean
  waitingForConsent: number
  search: string
  /** The page the search form reloads (GET, `staff=` holds the search). */
  searchPath: string
  /** Query parameters the search keeps (for example the batch filter). */
  keepParams?: Record<string, string>
  batches?: readonly StaffPickerBatch[]
  batch?: StaffPickerBatch
  defaultBatchId?: string | null
}) {
  const router = useRouter()
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [batchId, setBatchId] = useState(batch?.id ?? defaultBatchId ?? batches?.find((option) => !option.closedLabel)?.id ?? '')
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  const batchCourse = Boolean(batch || batches)
  const chosenBatch = batch ?? batches?.find((option) => option.id === batchId) ?? null
  const seatsLeft = chosenBatch?.seatsLeft ?? null
  const shownIds = useMemo(() => candidates.map((candidate) => candidate.profileId), [candidates])
  const allShownSelected = shownIds.length > 0 && shownIds.every((id) => selected.has(id))
  const overSeats = seatsLeft !== null && selected.size > seatsLeft
  const overMax = selected.size > STAFF_PICKER_MAX
  const blockedReason = batchCourse && !chosenBatch
    ? 'Choose a batch first.'
    : chosenBatch?.closedLabel
      ? `This batch is not taking learners (${chosenBatch.closedLabel}).`
      : overSeats
        ? `This batch has ${plural(seatsLeft ?? 0, 'seat')} left. Select fewer people or raise the seat limit.`
        : overMax
          ? `Select up to ${STAFF_PICKER_MAX} people at a time.`
          : null

  function toggle(profileId: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(profileId)) next.delete(profileId)
      else next.add(profileId)
      return next
    })
  }

  function toggleAll() {
    setSelected((current) => {
      const next = new Set(current)
      if (allShownSelected) shownIds.forEach((id) => next.delete(id))
      else shownIds.forEach((id) => next.add(id))
      return next
    })
  }

  function add() {
    setMessage(null)
    startTransition(async () => {
      const result = await addStaffToCourse(courseId, batchCourse ? batchId || null : null, [...selected]).catch(() => ({ ok: false as const, error: 'We could not add these people. Please try again.' }))
      if (!result.ok) {
        setMessage({ tone: 'error', text: result.error })
        return
      }
      setSelected(new Set())
      setMessage({ tone: 'success', text: staffAddedText(result.outcome) })
      router.refresh()
    })
  }

  return (
    <section aria-labelledby="staff-picker-heading" className="rounded-[1.4rem] border border-mist-100 bg-white p-5 shadow-[var(--shadow-card)]">
      <h2 id="staff-picker-heading" className="flex items-center gap-2 text-base font-bold text-navy-950">
        <Users aria-hidden="true" className="size-4 text-teal-700" /> Add from staff list
      </h2>
      <p className="mt-1 text-sm leading-6 text-muted">
        People on your staff list who accepted the sharing terms and are not on this course yet. Select several and add them in one go; each one is notified.
      </p>
      {waitingForConsent ? (
        <p className="mt-2 rounded-xl bg-mist-50 px-3 py-2 text-sm text-navy-900">
          {plural(waitingForConsent, 'person on your staff list has', 'people on your staff list have')} not accepted the sharing terms yet. They appear here once they do.
        </p>
      ) : null}

      <form method="get" action={searchPath} role="search" className="mt-3 flex gap-2">
        {Object.entries(keepParams).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
        <label className="min-w-0 flex-1">
          <span className="sr-only">Search the staff list</span>
          <input
            type="search"
            name="staff"
            defaultValue={search}
            maxLength={80}
            placeholder="Search by name, vessel or rank"
            className="min-h-11 w-full rounded-xl border border-mist-200 bg-white px-3.5 py-2.5 text-sm text-navy-950 outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-100"
          />
        </label>
        <button type="submit" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-mist-200 bg-white px-4 text-sm font-bold text-navy-950 hover:border-teal-400">
          <Search aria-hidden="true" className="size-4" /> Search
        </button>
      </form>

      {batches ? (
        <label className="mt-3 block text-sm font-semibold text-navy-950">
          Batch
          <select
            value={batchId}
            onChange={(event) => setBatchId(event.target.value)}
            className="mt-1 min-h-11 w-full rounded-xl border border-mist-200 bg-white px-3 text-sm text-navy-950 outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-100"
          >
            <option value="">Choose a batch</option>
            {batches.map((option) => (
              <option key={option.id} value={option.id} disabled={Boolean(option.closedLabel)}>
                {option.title}{option.closedLabel ? ` (${option.closedLabel})` : option.seatsLeft !== null ? ` (${plural(option.seatsLeft, 'seat')} left)` : ''}
              </option>
            ))}
          </select>
        </label>
      ) : batch ? (
        <p className="mt-3 text-sm text-navy-900">
          Adding to <span className="font-bold">{batch.title}</span>{batch.seatsLeft !== null ? ` · ${plural(batch.seatsLeft, 'seat')} left` : ' · no seat limit'}
        </p>
      ) : null}

      {candidates.length === 0 ? (
        <p className="mt-3 text-sm text-muted">{search ? 'No one on your staff list matches this search.' : 'Everyone on your staff list who can join is already on this course.'}</p>
      ) : (
        <fieldset className="mt-3">
          <legend className="sr-only">Staff to add</legend>
          <label className="flex min-h-10 items-center gap-3 border-b border-mist-100 pb-2 text-sm font-bold text-navy-950">
            <input type="checkbox" checked={allShownSelected} onChange={toggleAll} className="size-4 accent-teal-700" />
            Select all shown ({candidates.length})
          </label>
          <ul className="max-h-80 divide-y divide-mist-100 overflow-y-auto">
            {candidates.map((candidate) => {
              const tags = [candidate.vessel, candidate.rank].filter(Boolean).join(' · ')
              return (
                <li key={candidate.profileId}>
                  <label className="flex min-h-11 items-center gap-3 py-2 text-sm">
                    <input type="checkbox" checked={selected.has(candidate.profileId)} onChange={() => toggle(candidate.profileId)} className="size-4 accent-teal-700" />
                    <span className="min-w-0">
                      <span className="block font-semibold text-navy-950">{candidate.name}</span>
                      {tags || candidate.sharing === 'withdrawn' ? (
                        <span className="block text-xs text-muted">
                          {tags}{tags && candidate.sharing === 'withdrawn' ? ' · ' : ''}{candidate.sharing === 'withdrawn' ? 'Not sharing' : ''}
                        </span>
                      ) : null}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          {more ? <p className="mt-2 text-xs text-muted">Showing the first {candidates.length}. Search to find others.</p> : null}
        </fieldset>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={add}
          disabled={pending || selected.size === 0 || Boolean(blockedReason)}
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-navy-950 px-5 text-sm font-bold text-white hover:bg-navy-900 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <UserPlus aria-hidden="true" className="size-4" />}
          {selected.size ? `Add ${plural(selected.size, 'person', 'people')}` : 'Add selected'}
        </button>
        {blockedReason && selected.size ? <p className="text-sm text-amber-900">{blockedReason}</p> : null}
      </div>
      {message ? (
        <p role={message.tone === 'error' ? 'alert' : 'status'} className={`mt-3 text-sm ${message.tone === 'error' ? 'text-rose-700' : 'text-emerald-800'}`}>
          {message.text}
        </p>
      ) : null}
    </section>
  )
}
