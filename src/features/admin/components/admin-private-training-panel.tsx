'use client'

import { useState, useTransition } from 'react'
import { savePrivateTraining, switchOffPrivateTraining } from '../private-training-admin-actions'
import {
  PRIVATE_TRAINING_FIELD_LABELS,
  PRIVATE_TRAINING_RANGES,
  indiaEndsOn,
  switchOnFormDefaults,
  usageLevel,
  usageWarning,
  type PrivateTrainingForm,
  type PrivateTrainingFormField,
} from '@/features/learning/company-training/private-training-admin-rules'
import { formatVideoHours } from '@/features/learning/company-training/private-training-rules'

/**
 * The page re-renders from the actions' revalidatePath (no router refresh needed).
 *
 * Admin › Organizations › (organization) › Private training (owner, 29 Dec 2026): switch on with the limits and end
 * date (the staff limit, video hours and end date are never filled in), edit them, switch off with a confirm step, and
 * the organization's usage against each limit with plain warnings at 80% and 100%. Platform administrators only.
 */

export type AdminPrivateTrainingSettings = {
  enabled: boolean
  open: boolean
  endsAt: string | null
  staffLimit: number | null
  videoHoursLimit: number | null
  activeCourseLimit: number
  dailyInviteLimit: number
}

export type AdminPrivateTrainingUsage = {
  staffUsed: number
  activeCourses: number
  videoSeconds: number
  viewingSeconds: { thisMonth: number; total: number }
}

/** Every field is required. Only the active course limit and the daily invitation limit start filled in. */
const FIELDS: Array<{ field: PrivateTrainingFormField; help: string }> = [
  { field: 'staffLimit', help: 'Active and invited staff.' },
  { field: 'videoHoursLimit', help: 'Converted video in its staff-only courses.' },
  { field: 'activeCourseLimit', help: 'Published courses; archived ones don’t count.' },
  { field: 'dailyInviteLimit', help: 'Normally 300; up to 500 for one organization.' },
  { field: 'endsOn', help: 'Private training stays open through this day (India time).' },
]

function LimitsForm({
  companyId,
  mode,
  initial,
  onDone,
}: {
  companyId: string
  mode: 'switch_on' | 'update'
  initial: PrivateTrainingForm
  onDone: (message: string) => void
}) {
  const [form, setForm] = useState<PrivateTrainingForm>(initial)
  const [errors, setErrors] = useState<Partial<Record<PrivateTrainingFormField, string>>>({})
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function submit(event: React.FormEvent) {
    event.preventDefault()
    setError(null)
    startTransition(async () => {
      const result = await savePrivateTraining(companyId, mode, form)
      if (!result.ok) {
        setErrors(result.fieldErrors ?? {})
        setError(result.error)
        return
      }
      setErrors({})
      onDone(result.message)
    })
  }

  return (
    <form onSubmit={submit} noValidate className="mt-4 grid gap-4 sm:grid-cols-2">
      {FIELDS.map(({ field, help }) => {
        const id = `private-training-${mode}-${field}`
        const range = field === 'endsOn' ? null : PRIVATE_TRAINING_RANGES[field]
        return (
          <div key={field} className="grid gap-1.5">
            <label htmlFor={id} className="text-sm font-semibold text-navy-900">{PRIVATE_TRAINING_FIELD_LABELS[field]}</label>
            <input
              id={id}
              name={field}
              type={field === 'endsOn' ? 'date' : 'number'}
              inputMode={field === 'endsOn' ? undefined : 'numeric'}
              min={range?.min}
              max={range?.max}
              step={range ? 1 : undefined}
              required
              aria-invalid={errors[field] ? true : undefined}
              aria-describedby={`${id}-help`}
              value={form[field]}
              onChange={(event) => setForm((current) => ({ ...current, [field]: event.target.value }))}
              className="min-h-11 rounded-xl border border-mist-100 bg-white px-3 text-sm font-normal"
            />
            <span id={`${id}-help`} className={`text-xs font-normal ${errors[field] ? 'text-red-700' : 'text-muted'}`}>
              {errors[field] ?? help}
            </span>
          </div>
        )
      })}
      <div className="sm:col-span-2">
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 rounded-xl bg-navy-950 px-4 text-sm font-bold text-white transition-colors enabled:hover:bg-navy-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {mode === 'switch_on' ? 'Switch on private training' : 'Save limits'}
        </button>
        {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
      </div>
    </form>
  )
}

function UsageRow({ label, used, limit, unit }: { label: string; used: number; limit: number | null; unit?: string }) {
  const level = usageLevel(used, limit)
  const warning = usageWarning(level)
  const usedLabel = unit === 'hours' ? formatVideoHours(used * 3600) : used.toLocaleString('en-IN')
  return (
    <div className="py-3 first:pt-0 last:pb-0">
      <dt className="text-sm font-bold text-navy-950">{label}</dt>
      <dd className="mt-1 text-sm text-navy-950">
        {usedLabel}{limit !== null ? ` of ${limit.toLocaleString('en-IN')}` : ''}{unit === 'hours' ? ' hours' : ''}
        {warning ? (
          <span className={`ml-2 rounded-full px-2 py-0.5 text-xs font-bold ${level === 'full' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-800'}`}>{warning}</span>
        ) : null}
      </dd>
    </div>
  )
}

export function AdminPrivateTrainingPanel({
  companyId,
  verified,
  closed,
  settings,
  usage,
}: {
  companyId: string
  verified: boolean
  closed: boolean
  settings: AdminPrivateTrainingSettings | null
  usage: AdminPrivateTrainingUsage
}) {
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [confirmingOff, setConfirmingOff] = useState(false)
  const [pending, startTransition] = useTransition()
  const on = settings?.enabled === true
  const endsOn = settings?.endsAt ? indiaEndsOn(settings.endsAt) : null

  function done(text: string) {
    setMessage(text)
    setEditing(false)
  }

  function switchOff() {
    setError(null)
    startTransition(async () => {
      const result = await switchOffPrivateTraining(companyId)
      setConfirmingOff(false)
      if (!result.ok) {
        setError(result.error)
        return
      }
      done(result.message)
    })
  }

  const status = !on
    ? 'Off'
    : settings?.open
      ? `On until ${endsOn}`
      : !verified
        ? 'On, but closed: the organization is not verified'
        : closed
          ? 'On, but closed: the organization is closed'
          : `Ended on ${endsOn}`

  return (
    <section aria-labelledby="private-training-heading" className="rounded-[1.5rem] border border-mist-100 bg-white p-5 shadow-[var(--shadow-card)] sm:p-6">
      <p className="text-xs font-bold uppercase tracking-[0.14em] text-teal-700">Company private training</p>
      <h2 id="private-training-heading" className="mt-1 text-xl font-bold text-navy-950">Private training</h2>
      <p className="mt-1 text-sm leading-6 text-muted">
        Courses for the organization’s own staff only. Sold separately from Organization Pro. Status: <strong className="text-navy-950">{status}</strong>
      </p>

      {message ? <p role="status" className="mt-3 text-sm text-emerald-800">{message}</p> : null}
      {error ? <p role="alert" className="mt-3 text-sm text-red-700">{error}</p> : null}

      {!on ? (
        <>
          <p className="mt-4 text-sm leading-6 text-navy-950">
            To switch it on, enter the staff limit, the video hours limit and the end date agreed with the organization. They are not filled in for you.
          </p>
          <LimitsForm
            companyId={companyId}
            mode="switch_on"
            initial={switchOnFormDefaults(settings ? { activeCourseLimit: settings.activeCourseLimit, dailyInviteLimit: settings.dailyInviteLimit } : null)}
            onDone={done}
          />
        </>
      ) : (
        <>
          <dl className="mt-5 divide-y divide-mist-100">
            <UsageRow label="Staff" used={usage.staffUsed} limit={settings?.staffLimit ?? null} />
            <UsageRow label="Active courses" used={usage.activeCourses} limit={settings?.activeCourseLimit ?? null} />
            <UsageRow label="Video" used={usage.videoSeconds / 3600} limit={settings?.videoHoursLimit ?? null} unit="hours" />
            <div className="py-3 last:pb-0">
              <dt className="text-sm font-bold text-navy-950">Viewing</dt>
              <dd className="mt-1 text-sm text-navy-950">
                {formatVideoHours(usage.viewingSeconds.thisMonth)} hours this month · {formatVideoHours(usage.viewingSeconds.total)} hours in total
                <span className="block text-xs text-muted">This month counts the whole watched time of each lesson someone watched this month.</span>
              </dd>
            </div>
            <div className="py-3 last:pb-0">
              <dt className="text-sm font-bold text-navy-950">Daily invitation limit</dt>
              <dd className="mt-1 text-sm text-navy-950">{settings?.dailyInviteLimit.toLocaleString('en-IN')} a day</dd>
            </div>
          </dl>

          <div className="mt-5 flex flex-wrap gap-3 border-t border-mist-100 pt-5">
            <button
              type="button"
              onClick={() => { setEditing((value) => !value); setConfirmingOff(false) }}
              className="min-h-11 rounded-xl border border-mist-100 px-4 text-sm font-bold text-navy-950 hover:bg-mist-50"
            >
              {editing ? 'Cancel editing' : 'Edit limits and end date'}
            </button>
            {!confirmingOff ? (
              <button
                type="button"
                onClick={() => { setConfirmingOff(true); setEditing(false) }}
                className="min-h-11 rounded-xl border border-red-200 px-4 text-sm font-bold text-red-700 hover:bg-red-50"
              >
                Switch off
              </button>
            ) : null}
          </div>

          {confirmingOff ? (
            <div role="group" aria-label="Confirm switching off" className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4">
              <p className="text-sm leading-6 text-red-900">
                Switch off private training? The organization’s staff can no longer open its staff-only courses and reminders stop. Courses, progress and certificates are kept.
              </p>
              <div className="mt-3 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={switchOff}
                  disabled={pending}
                  className="min-h-11 rounded-xl bg-red-700 px-4 text-sm font-bold text-white disabled:opacity-50"
                >
                  Yes, switch off
                </button>
                <button type="button" onClick={() => setConfirmingOff(false)} className="min-h-11 rounded-xl border border-mist-100 bg-white px-4 text-sm font-bold text-navy-950">
                  Keep it on
                </button>
              </div>
            </div>
          ) : null}

          {editing && settings ? (
            <LimitsForm
              companyId={companyId}
              mode="update"
              initial={{
                staffLimit: settings.staffLimit === null ? '' : String(settings.staffLimit),
                videoHoursLimit: settings.videoHoursLimit === null ? '' : String(settings.videoHoursLimit),
                activeCourseLimit: String(settings.activeCourseLimit),
                dailyInviteLimit: String(settings.dailyInviteLimit),
                endsOn: endsOn ?? '',
              }}
              onDone={done}
            />
          ) : null}
        </>
      )}
    </section>
  )
}
