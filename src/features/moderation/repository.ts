import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { PRE_0123_REASON_FALLBACK, REPORT_REASON_LABELS, type ModerationReportReason, type ModerationTargetType } from './types'

type ModerationQuery = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>
type OwnerRow = QueryResultRow & { owner_id: string | null; message_body?: string | null }

const COPYRIGHT_COMPLAINT_PREFIX = '[COPYRIGHT/IP COMPLAINT]\n'
const DETAILS_MAX = 4000
const MESSAGE_EXCERPT_MAX = 1000

/**
 * A message is private: a member can report only a message in a conversation they take part in, and only one they can
 * still see (not removed, not cleared by "Delete conversation"). $1 = message, $2 = reporter.
 */
const MESSAGE_FOR_REPORTER_SQL = `select m.sender_profile_id as owner_id, m.body as message_body
  from public.messages m
  join public.conversation_participants viewer
    on viewer.conversation_id = m.conversation_id and viewer.profile_id = $2
  where m.id = $1
    and m.deleted_at is null
    and (viewer.cleared_before is null or m.created_at > viewer.cleared_before)
  limit 1`

/** 23514: a check constraint refused the row (content_reports before migration 0123 for 'message' or a new reason). */
function isCheckViolation(error: unknown) {
  return (error as { code?: string } | null)?.code === '23514'
}

function clip(text: string, max: number) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function targetLookupSql(targetType: ModerationTargetType) {
  if (targetType === 'post') {
    return `select author_id as owner_id
      from public.posts
      where id = $1 and deleted_at is null
      limit 1`
  }
  if (targetType === 'comment') {
    return `select author_id as owner_id
      from public.post_comments
      where id = $1 and deleted_at is null
      limit 1`
  }
  if (targetType === 'job') {
    return `select created_by_user_id as owner_id
      from public.jobs
      where id = $1 and status = 'published'
      limit 1`
  }
  if (targetType === 'event') {
    return `select host_user_id as owner_id
      from public.events
      where id = $1 and status = 'published'
      limit 1`
  }
  if (targetType === 'group') {
    // Round 9B: a community group is owned by its active owner membership, else by its creator.
    return `select coalesce(
        (select m.profile_id from public.community_group_memberships m
          where m.group_id = g.id and m.role = 'owner' and m.status = 'active'
          order by m.joined_at asc nulls last limit 1),
        g.created_by
      ) as owner_id
      from public.community_groups g
      where g.id = $1 and g.archived_at is null
      limit 1`
  }
  if (targetType === 'course_review') {
    // Learning round C: only an approved review is shown publicly, so only an approved review can be reported.
    return `select learner_id as owner_id
      from public.learning_course_reviews
      where id = $1 and status = 'approved'
      limit 1`
  }
  if (targetType === 'message') {
    // Automated flags only (no reporter): member reports use MESSAGE_FOR_REPORTER_SQL.
    return `select sender_profile_id as owner_id, body as message_body
      from public.messages
      where id = $1 and deleted_at is null
      limit 1`
  }
  return `select id as owner_id
    from public.profiles
    where id = $1 and account_status::text <> 'deletion_requested'
    limit 1`
}

export function createModerationRepository(input: { query?: ModerationQuery } = {}) {
  const queryRows: ModerationQuery = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))

  async function insertMemberReport(row: {
    targetType: ModerationTargetType
    targetId: string
    reporterId: string
    reason: ModerationReportReason
    details: string | null
  }) {
    await queryRows(
      `insert into public.content_reports (
         target_type,
         target_id,
         reporter_id,
         reason,
         details,
         status,
         created_at,
         updated_at
       )
       values ($1, $2, $3, $4, $5, 'open', now(), now())
       on conflict (target_type, target_id, reporter_id) where reporter_id is not null
       do update set
         reason = excluded.reason,
         details = excluded.details,
         status = 'open',
         reviewed_by = null,
         reviewed_at = null,
         reviewer_note = null,
         updated_at = now()`,
      [row.targetType, row.targetId, row.reporterId, row.reason, row.details],
    )
  }

  /**
   * Before migration 0123 the database refuses 'message' reports and the two new reasons. The report is still kept, so
   * no report is lost: a message report becomes a report on the sender's profile that names the message and quotes
   * it, and a new reason becomes its nearest older one. Moderators see the original reason in the details.
   */
  async function insertPre0123Report(input: {
    targetType: ModerationTargetType
    targetId: string
    reporterId: string
    ownerId: string | null
    reason: ModerationReportReason
    details: string | null
    messageBody: string | null
  }) {
    const reason = PRE_0123_REASON_FALLBACK[input.reason] ?? input.reason
    const lines: string[] = []
    if (input.targetType === 'message') {
      lines.push(`[REPORTED MESSAGE ${input.targetId}]`, `Message: ${clip(input.messageBody ?? '', MESSAGE_EXCERPT_MAX)}`)
    }
    if (reason !== input.reason) lines.push(`Reason: ${REPORT_REASON_LABELS[input.reason]}`)
    if (input.details) lines.push(input.details)
    const details = clip(lines.join('\n'), DETAILS_MAX)

    if (input.targetType === 'message') {
      if (!input.ownerId) throw new Error('moderation_target_unavailable')
      await insertMemberReport({ targetType: 'profile', targetId: input.ownerId, reporterId: input.reporterId, reason, details })
      return
    }
    await insertMemberReport({ targetType: input.targetType, targetId: input.targetId, reporterId: input.reporterId, reason, details })
  }

  async function reportContent(input: {
    reporterId: string
    targetType: ModerationTargetType
    targetId: string
    reason: ModerationReportReason
    details: string | null
  }) {
    const rows = await queryRows(
      input.targetType === 'message' ? MESSAGE_FOR_REPORTER_SQL : targetLookupSql(input.targetType),
      input.targetType === 'message' ? [input.targetId, input.reporterId] : [input.targetId],
    ) as OwnerRow[]
    const target = rows[0]
    if (!target) throw new Error('moderation_target_unavailable')
    if (target.owner_id === input.reporterId) throw new Error('moderation_self_report_forbidden')

    const storedReason = input.reason === 'copyright_infringement' ? 'other' : input.reason
    const storedDetails = input.reason === 'copyright_infringement'
      ? `${COPYRIGHT_COMPLAINT_PREFIX}${(input.details ?? '').slice(0, DETAILS_MAX - COPYRIGHT_COMPLAINT_PREFIX.length)}`
      : input.details

    try {
      await insertMemberReport({
        targetType: input.targetType,
        targetId: input.targetId,
        reporterId: input.reporterId,
        reason: storedReason,
        details: storedDetails,
      })
    } catch (error) {
      if (!isCheckViolation(error)) throw error
      await insertPre0123Report({
        targetType: input.targetType,
        targetId: input.targetId,
        reporterId: input.reporterId,
        ownerId: target.owner_id,
        reason: storedReason,
        details: storedDetails,
        messageBody: target.message_body ?? null,
      })
    }

    // Dec 2026: a post the member reported leaves their feed straight away, using "Hide post" (they can undo it in
    // Settings like any hidden post). Best effort: the report is already saved.
    if (input.targetType === 'post') {
      await queryRows(
        `insert into public.post_hides (user_id, post_id)
         values ($1, $2)
         on conflict (user_id, post_id) do nothing`,
        [input.reporterId, input.targetId],
      ).catch(() => undefined)
    }
  }

  async function flagContentAutomatically(input: {
    targetType: ModerationTargetType
    targetId: string
    reason: ModerationReportReason
    details: string
  }) {
    const rows = await queryRows(targetLookupSql(input.targetType), [input.targetId]) as OwnerRow[]
    if (!rows[0]) throw new Error('moderation_target_unavailable')

    await queryRows(
      `insert into public.content_reports (
         target_type,
         target_id,
         reporter_id,
         reason,
         details,
         status,
         created_at,
         updated_at
       )
       values ($1, $2, null, $3, $4, 'open', now(), now())
       on conflict (target_type, target_id, reason)
         where reporter_id is null and status in ('open', 'reviewing')
       do update set
         details = excluded.details,
         status = 'open',
         reviewed_by = null,
         reviewed_at = null,
         reviewer_note = null,
         updated_at = now()`,
      [input.targetType, input.targetId, input.reason, input.details.slice(0, 4000)],
    )
  }

  return { reportContent, flagContentAutomatically }
}

export type ModerationRepository = ReturnType<typeof createModerationRepository>
export const moderationRepository = createModerationRepository()
