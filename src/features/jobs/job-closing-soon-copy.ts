import { closingDateName, formatLifecycleDate, jobDateFieldAnchor, type JobClosedReason } from './job-lifecycle'

/**
 * Owner, 29 Dec 2026: the in-app notice to the employer 2 days before a live job closes to applications because of its
 * joining date or its last date to apply (job-closing-reminders.ts writes it). Its words and link live here, away
 * from the database code, so the notifications page can render them.
 */
export const JOB_CLOSING_SOON_TYPE = 'job_closing_soon' as const

/** What the notification row's `details` hold. */
export type JobClosingSoonDetails = {
  jobId: string
  jobTitle: string
  reason: JobClosedReason
  /** YYYY-MM-DD: the last day the job takes applications. */
  lastDay: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function readDetails(details: unknown): JobClosingSoonDetails | null {
  if (!details || typeof details !== 'object') return null
  const value = details as Record<string, unknown>
  if (typeof value.jobId !== 'string' || !UUID.test(value.jobId)) return null
  if (value.reason !== 'joining_passed' && value.reason !== 'apply_by_passed') return null
  if (typeof value.lastDay !== 'string' || !ISO_DATE.test(value.lastDay)) return null
  const jobTitle = typeof value.jobTitle === 'string' ? value.jobTitle.trim() : ''
  return { jobId: value.jobId, jobTitle, reason: value.reason, lastDay: value.lastDay }
}

export const JOB_CLOSING_SOON_FALLBACK = 'One of your live jobs closes to applications soon. Check its dates.'

/** "Your job “Second Officer” closes to applications after 28 Dec 2026 (the joining date). Change the date to keep it open." */
export function jobClosingSoonMessage(details: unknown) {
  const value = readDetails(details)
  if (!value) return JOB_CLOSING_SOON_FALLBACK
  const job = value.jobTitle ? `Your job “${value.jobTitle}”` : 'One of your live jobs'
  return `${job} closes to applications after ${formatLifecycleDate(value.lastDay)} (${closingDateName(value.reason)}). Change the date to keep it open.`
}

/** The job's edit page, opened at the date that closes it; Your jobs when the details are unreadable. */
export function jobClosingSoonPath(details: unknown) {
  const value = readDetails(details)
  if (!value) return '/hiring/jobs'
  return `/hiring/jobs/${value.jobId}/edit#${jobDateFieldAnchor(value.reason === 'joining_passed' ? 'joiningFrom' : 'applyUntil')}`
}

/** One notice per job, reason and last day: a re-run never repeats it; a new date gets its own notice. */
export function jobClosingSoonDedupeKey(jobId: string, reason: JobClosedReason, lastDay: string) {
  return `job_closing_soon:${jobId}:${reason}:${lastDay}`
}
