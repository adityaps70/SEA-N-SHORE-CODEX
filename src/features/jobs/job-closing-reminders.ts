import type { QueryResultRow } from 'pg'
import { planVisibleSql } from '@/features/billing/plan-visibility'
import { query as databaseQuery } from '@/lib/db/client'
import { HIRING_ROLES } from './hiring-repository'
import { JOB_CLOSING_SOON_TYPE, jobClosingSoonDedupeKey, type JobClosingSoonDetails } from './job-closing-soon-copy'
import { jobLastOpenDay, todayIsoDate } from './job-lifecycle'

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

/** Owner, 29 Dec 2026: the employer hears 2 days before a live job closes to applications. */
export const JOB_CLOSING_SOON_DAYS = 2
export const JOB_CLOSING_REMINDER_SWEEP_MS = 60 * 60 * 1000

/**
 * The migration the notice needs (a new value of the notifications' type; the owner approves migrations). Until it is
 * applied the sweep finds the value missing and does nothing.
 */
export const JOB_CLOSING_SOON_MIGRATION_SQL = `alter type public.network_notification_type add value if not exists '${JOB_CLOSING_SOON_TYPE}';`

type DueJobRow = QueryResultRow & {
  id: string
  title: string
  recipient_id: string
  apply_until: string | null
  joining_from: string | null
  joining_until: string | null
}

export type JobClosingReminderSweepResult =
  | { disabled: 'migration_missing'; due: 0; notified: 0 }
  | { due: number; notified: number }

async function notificationTypeReady(query: Query) {
  const rows = await query(
    `select exists (
       select 1
       from pg_catalog.pg_enum e
       join pg_catalog.pg_type t on t.oid = e.enumtypid
       join pg_catalog.pg_namespace n on n.oid = t.typnamespace
       where n.nspname = 'public' and t.typname = 'network_notification_type' and e.enumlabel = $1
     ) as ready`,
    [JOB_CLOSING_SOON_TYPE],
  )
  return rows[0]?.ready === true
}

/**
 * Hourly (the outbox worker): an in-app notice to the person who posted each live job whose last day to take
 * applications (the earlier of its last date to apply and its joining date, as job-lifecycle.ts closes it) is today or
 * within the next 2 days. A job of an organization is only announced while its poster may still manage it (an
 * approved owner, administrator or recruiter of the verified organization). Each notice is sent once (its dedupe key
 * holds the job, the reason and the date); a job whose date is changed gets a notice for the new date.
 */
export async function sweepJobClosingReminders(
  query: Query,
  input: { today?: string; limit?: number } = {},
): Promise<JobClosingReminderSweepResult> {
  if (!await notificationTypeReady(query)) return { disabled: 'migration_missing', due: 0, notified: 0 }
  const today = input.today ?? todayIsoDate()
  const rows = await query(
    `select j.id, j.title, j.created_by_user_id as recipient_id,
            to_char(j.apply_until, 'YYYY-MM-DD') as apply_until,
            to_char(j.joining_from, 'YYYY-MM-DD') as joining_from,
            to_char(j.joining_until, 'YYYY-MM-DD') as joining_until
     from public.jobs j
     left join public.companies c on c.id = j.company_id
     left join public.company_members cm on cm.company_id = j.company_id and cm.user_id = j.created_by_user_id
     where j.status = 'published'
       and j.deleted_at is null
       and j.created_by_user_id is not null
       and ${planVisibleSql('job', 'j')}
       and least(j.apply_until, coalesce(j.joining_until, j.joining_from)) between $1::date and $1::date + $2::int
       and (
         j.company_id is null
         or (cm.approved_at is not null and cm.role::text = any($3::text[]) and c.is_verified = true)
       )
     order by least(j.apply_until, coalesce(j.joining_until, j.joining_from)) asc, j.id asc
     limit $4`,
    [today, JOB_CLOSING_SOON_DAYS, [...HIRING_ROLES], input.limit ?? 500],
  ) as DueJobRow[]

  let notified = 0
  for (const row of rows) {
    const last = jobLastOpenDay({ applyUntil: row.apply_until, joiningFrom: row.joining_from, joiningUntil: row.joining_until })
    if (!last) continue
    const details: JobClosingSoonDetails = { jobId: row.id, jobTitle: row.title, reason: last.reason, lastDay: last.date }
    const inserted = await query(
      `insert into public.notifications (recipient_id, actor_id, notification_type, details, dedupe_key)
       values ($1, null, '${JOB_CLOSING_SOON_TYPE}'::public.network_notification_type, $2::jsonb, $3)
       on conflict (recipient_id, dedupe_key) where dedupe_key is not null do nothing
       returning id`,
      [row.recipient_id, JSON.stringify(details), jobClosingSoonDedupeKey(row.id, last.reason, last.date)],
    )
    if (inserted.length) notified += 1
  }
  return { due: rows.length, notified }
}

/** For the outbox worker. */
export function createJobClosingReminderSweep(query: Query = databaseQuery) {
  return (input: { today?: string } = {}) => sweepJobClosingReminders(query, input)
}
