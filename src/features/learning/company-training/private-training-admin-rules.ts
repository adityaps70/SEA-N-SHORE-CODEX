import { PRIVATE_TRAINING_DEFAULTS, PRIVATE_TRAINING_MAX_DAILY_INVITES } from './private-training-rules'

/**
 * Company private training, part 5 (owner, 29 Dec 2026): the site admin's switch, its limits and end date, and the
 * usage warnings. Pure (no database), shared by the admin form and the server.
 *
 * Owner: "when an admin switches private training on, they must enter the staff limit, video hours and end date.
 * Don't fill these in silently." The active course limit (40) and the daily invitation limit (300, up to 500) have
 * defaults and are filled in, editable.
 */

/** The database's own ranges (migration 0134 check constraints). */
export const PRIVATE_TRAINING_RANGES = {
  staffLimit: { min: 1, max: 10_000 },
  videoHoursLimit: { min: 1, max: 1_000 },
  activeCourseLimit: { min: 1, max: 1_000 },
  dailyInviteLimit: { min: 1, max: PRIVATE_TRAINING_MAX_DAILY_INVITES },
} as const

export type PrivateTrainingLimitField = keyof typeof PRIVATE_TRAINING_RANGES

export type PrivateTrainingForm = {
  staffLimit: string
  videoHoursLimit: string
  activeCourseLimit: string
  dailyInviteLimit: string
  /** The last day private training is open (YYYY-MM-DD, India time). */
  endsOn: string
}

export type PrivateTrainingLimits = {
  staffLimit: number
  videoHoursLimit: number
  activeCourseLimit: number
  dailyInviteLimit: number
  endsOn: string
}

export type PrivateTrainingFormField = keyof PrivateTrainingForm

export const PRIVATE_TRAINING_FIELD_LABELS: Record<PrivateTrainingFormField, string> = {
  staffLimit: 'Staff limit',
  videoHoursLimit: 'Video hours limit',
  activeCourseLimit: 'Active course limit',
  dailyInviteLimit: 'Daily invitation limit',
  endsOn: 'End date',
}

/**
 * The switch-on form's starting values: the staff limit, video hours and end date are empty (never filled in, even
 * when an earlier switch-on had values); the two limits with defaults show them, or the organization's earlier ones.
 */
export function switchOnFormDefaults(previous: { activeCourseLimit: number; dailyInviteLimit: number } | null = null): PrivateTrainingForm {
  return {
    staffLimit: '',
    videoHoursLimit: '',
    activeCourseLimit: String(previous?.activeCourseLimit ?? PRIVATE_TRAINING_DEFAULTS.activeCourseLimit),
    dailyInviteLimit: String(previous?.dailyInviteLimit ?? PRIVATE_TRAINING_DEFAULTS.dailyInviteLimit),
    endsOn: '',
  }
}

/** Today's date in India (YYYY-MM-DD): end dates are whole days, India time. */
export function indiaToday(now: Date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** A stored end (the instant after the last open day) as that last day, India time. */
export function indiaEndsOn(endsAt: string) {
  return indiaToday(new Date(Date.parse(endsAt) - 1))
}

function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** A date the admin picked: a real calendar date, after today (India time). Null when it is fine. */
export function futureDateProblem(value: string, label: string, now: Date = new Date()) {
  const trimmed = value.trim()
  if (!trimmed) return `Enter the ${label.toLowerCase()}.`
  if (!isCalendarDate(trimmed)) return `Enter the ${label.toLowerCase()} as a date.`
  if (trimmed <= indiaToday(now)) return `The ${label.toLowerCase()} must be after today.`
  if (trimmed > '2100-12-31') return `Choose an ${label.toLowerCase()} before 2101.`
  return null
}

/**
 * Checks the form on the server (and in the browser, for the same messages). Every field is required; numbers are
 * whole numbers within the database's ranges; the end date is after today.
 */
export function parsePrivateTrainingForm(form: Partial<Record<PrivateTrainingFormField, unknown>>, now: Date = new Date()):
  | { ok: true; limits: PrivateTrainingLimits }
  | { ok: false; errors: Partial<Record<PrivateTrainingFormField, string>> } {
  const errors: Partial<Record<PrivateTrainingFormField, string>> = {}
  const numbers: Partial<Record<PrivateTrainingLimitField, number>> = {}
  for (const field of Object.keys(PRIVATE_TRAINING_RANGES) as PrivateTrainingLimitField[]) {
    const raw = form[field]
    const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : ''
    const label = PRIVATE_TRAINING_FIELD_LABELS[field]
    const { min, max } = PRIVATE_TRAINING_RANGES[field]
    if (!text) {
      errors[field] = `Enter the ${label.toLowerCase()}.`
      continue
    }
    if (!/^\d+$/.test(text)) {
      errors[field] = `The ${label.toLowerCase()} must be a whole number.`
      continue
    }
    const value = Number(text)
    if (value < min || value > max) {
      errors[field] = `The ${label.toLowerCase()} must be between ${min.toLocaleString('en-IN')} and ${max.toLocaleString('en-IN')}.`
      continue
    }
    numbers[field] = value
  }
  const endsOn = typeof form.endsOn === 'string' ? form.endsOn.trim() : ''
  const dateProblem = futureDateProblem(endsOn, PRIVATE_TRAINING_FIELD_LABELS.endsOn, now)
  if (dateProblem) errors.endsOn = dateProblem
  if (Object.keys(errors).length) return { ok: false, errors }
  return {
    ok: true,
    limits: {
      staffLimit: numbers.staffLimit!,
      videoHoursLimit: numbers.videoHoursLimit!,
      activeCourseLimit: numbers.activeCourseLimit!,
      dailyInviteLimit: numbers.dailyInviteLimit!,
      endsOn,
    },
  }
}

export type UsageLevel = 'ok' | 'near' | 'full'

/** Plain warnings at 80% and at 100% of a limit (owner, 29 Dec). */
export function usageLevel(used: number, limit: number | null): UsageLevel {
  if (limit === null || limit <= 0) return 'ok'
  if (used >= limit) return 'full'
  if (used >= limit * 0.8) return 'near'
  return 'ok'
}

export function usageWarning(level: UsageLevel) {
  if (level === 'full') return 'At the limit. New ones are refused until something is removed or the limit is raised.'
  if (level === 'near') return 'Over 80% of the limit.'
  return null
}

/** Refusal when a new publish would pass the organization's active course limit (part 5). */
export function activeCourseLimitMessage(activeCourses: number) {
  return `Your organization has ${activeCourses} published courses, its limit. Archive a course or ask Sea N Shore to raise the limit.`
}

export class ActiveCourseLimitError extends Error {
  readonly userMessage: string
  constructor(readonly activeCourses: number, readonly limit: number) {
    super('private_training_active_course_limit')
    this.name = 'ActiveCourseLimitError'
    this.userMessage = activeCourseLimitMessage(activeCourses)
  }
}
