import type { QueryResultRow } from 'pg'
import { courseCountrySql } from '@/features/country-admins/item-country-sql'
import { isPlatformAdministratorRow, resolveSectionScope } from '@/features/country-admins/scope'
import { query as databaseQuery, withTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { recordLearningNotification } from '../learning-notifications'
import type { Query } from './company-access'

/**
 * Private training 3c (owner, 29 Dec 2026): "when a published staff-only course is changed to public, it must go to our
 * review first. Until we approve it, it stays staff only."
 *
 * The organization's request sits on the course (public_review_requested_at/by, set by setCourseAudience). Sea N
 * Shore's review queue lists the waiting requests next to the normal course reviews; only platform administrators
 * approve or decline them. Approving makes the course public; declining clears the request and the course stays staff
 * only. Both are audited and the requester is told in-app with the existing course review notification types.
 */

type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>

function clientQuery(client: DatabaseQueryClient): Query {
  return async (text, values) => (await client.query(text, values ? [...values] : undefined)).rows
}

export type PublicReviewRequest = {
  courseId: string
  title: string
  slug: string
  status: string
  organizationName: string
  requestedAt: string
  requestedByName: string | null
}

export type PublicReviewDecision = 'approve' | 'decline'

export class PublicReviewError extends Error {
  constructor(readonly code: 'admin_forbidden' | 'course_not_found' | 'public_review_not_requested') {
    super(code)
    this.name = 'PublicReviewError'
  }
}

function iso(value: unknown) {
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString()
}

export function createPublicReviewRepository(input: { query?: Query; transaction?: Transaction } = {}) {
  const query: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values ? [...values] : undefined))
  const transaction: Transaction = input.transaction ?? ((work) => withTransaction((client) => work(clientQuery(client))))

  /** Waiting requests, oldest first. Country admins with Learning see those in their countries (view only). */
  async function listRequests(adminId: string): Promise<PublicReviewRequest[]> {
    const scope = await resolveSectionScope(query, adminId, 'learning', 'view')
    const rows = await query(
      `select course.id, course.title, course.slug, course.status, company.name as organization_name,
              course.public_review_requested_at, requester.full_name as requested_by_name
       from public.learning_courses course
       join public.companies company on company.id = course.company_id
       left join public.profiles requester on requester.id = course.public_review_requested_by
       where course.public_review_requested_at is not null
         and course.staff_only
         and course.revision_of_course_id is null
         and course.removed_at is null
         ${scope.kind === 'country' ? `and ${courseCountrySql('course')} = any($1::text[])` : ''}
       order by course.public_review_requested_at asc, course.id asc`,
      scope.kind === 'country' ? [scope.countries] : [],
    )
    return rows.map((row) => ({
      courseId: String(row.id),
      title: String(row.title),
      slug: String(row.slug),
      status: String(row.status),
      organizationName: String(row.organization_name),
      requestedAt: iso(row.public_review_requested_at),
      requestedByName: row.requested_by_name ? String(row.requested_by_name) : null,
    }))
  }

  /**
   * Approve: the course stops being staff only and is for everyone (shown wherever a published course is). Decline:
   * the request is cleared and the course stays staff only. Platform administrators only.
   */
  async function decide(adminId: string, courseId: string, decision: PublicReviewDecision, reason: string | null = null) {
    return transaction(async (tx) => {
      if (!await isPlatformAdministratorRow(tx, adminId, { lock: true })) throw new PublicReviewError('admin_forbidden')
      const rows = await tx(
        `select course.id, course.company_id, course.title, course.slug, course.staff_only,
                course.public_review_requested_at, course.public_review_requested_by
         from public.learning_courses course
         where course.id = $1::uuid
           and course.revision_of_course_id is null
         for update`,
        [courseId],
      )
      const course = rows[0]
      if (!course) throw new PublicReviewError('course_not_found')
      if (!course.public_review_requested_at || course.staff_only !== true) throw new PublicReviewError('public_review_not_requested')
      const requesterId = course.public_review_requested_by ? String(course.public_review_requested_by) : null
      const requestedAt = iso(course.public_review_requested_at)

      if (decision === 'approve') {
        await tx(
          `update public.learning_courses
           set staff_only = false, audience = 'everyone',
               public_review_requested_at = null, public_review_requested_by = null, updated_at = now()
           where id = $1::uuid`,
          [courseId],
        )
      } else {
        await tx(
          `update public.learning_courses
           set public_review_requested_at = null, public_review_requested_by = null, updated_at = now()
           where id = $1::uuid`,
          [courseId],
        )
      }
      await tx(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, $2, 'course', $3, $4::jsonb)`,
        [
          adminId,
          decision === 'approve' ? 'course.public_review_approved' : 'course.public_review_declined',
          courseId,
          JSON.stringify({ companyId: String(course.company_id), requestedBy: requesterId, requestedAt, reason, actorRole: 'platform' }),
        ],
      )
      if (requesterId) {
        const kind = decision === 'approve' ? 'course_approved' : 'course_changes_requested'
        await recordLearningNotification(tx, {
          recipientId: requesterId,
          kind,
          courseId,
          details: {
            courseTitle: String(course.title),
            courseSlug: String(course.slug),
            studioCourseId: courseId,
            publicReview: true,
            ...(decision === 'decline' && reason ? { reviewerNote: reason } : {}),
          },
          dedupeKey: `learning_${kind}:public_review:${courseId}:${requestedAt}`,
        }, { inTransaction: true })
      }
      return { courseId, staffOnly: decision !== 'approve' }
    })
  }

  return { listRequests, decide }
}

export const publicReviewRepository = createPublicReviewRepository()
