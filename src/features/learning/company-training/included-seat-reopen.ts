import type { QueryResultRow } from 'pg'

/**
 * Private training, our own courses given free from a plan (owner, 30 Dec 2026, final rule). An enrolment we ended
 * (status 'revoked': its purchase was refunded, or the company paid seat that held it moved to someone else) comes
 * back only under an assigned free seat for that person and course, the way company paid seats let a revoked
 * enrolment back in (seat-repository enrolOnSeat):
 *
 * - status active (completed if it was finished), company_included_seat_id = the seat, and the seat records it;
 * - enrollment_source 'trainer', no payment_order_id or plan, no access_expires_at, no company paid seat: nothing
 *   from the old purchase comes back, and no screen treats it as the member's own purchase. Access to a paid course
 *   is then the free seat's alone (course-publication includedEnrollmentAccessSql): it ends when the seat, the plan,
 *   the switch, the staff place or "our own" organization ends;
 * - revoked_at is kept as history (the free-code rule for a member whose access we ended still reads it);
 * - the old order, invoice, credit note, refund, seller earning and every tax record are never touched.
 *
 * Used when a course is given to someone whose enrolment is revoked, and when an enrolment is revoked (a refund, a
 * paid seat moving on) while that person already holds a free seat for the course. `run` returns rows.
 */
export type ReopenQuery = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export async function reopenRevokedUnderIncludedSeats(run: ReopenQuery, enrollmentIds: readonly string[]) {
  if (!enrollmentIds.length) return []
  const rows = await run(
    `with candidate as (
       select distinct on (enrollment.id) enrollment.id as enrollment_id, seat.id as seat_id
       from public.learning_enrollments enrollment
       join public.company_training_included_seats seat
         on seat.course_id = enrollment.course_id and seat.learner_id = enrollment.learner_id
        and seat.status = 'assigned' and seat.enrollment_id is null
       where enrollment.id = any($1::uuid[]) and enrollment.status = 'revoked'
       order by enrollment.id, seat.assigned_at, seat.id
     ), reopened as (
       update public.learning_enrollments enrollment
       set status = case when enrollment.completed_at is not null then 'completed' else 'active' end,
           enrollment_source = 'trainer', payment_order_id = null, plan_id = null, access_expires_at = null,
           company_seat_id = null, company_included_seat_id = candidate.seat_id,
           enrolled_at = now(), updated_at = now()
       from candidate
       where enrollment.id = candidate.enrollment_id
       returning enrollment.id, candidate.seat_id
     )
     update public.company_training_included_seats seat
     set enrollment_id = reopened.id, updated_at = now()
     from reopened
     where seat.id = reopened.seat_id
     returning seat.id as seat_id, seat.enrollment_id`,
    [enrollmentIds],
  )
  return rows.map((row) => ({ seatId: String(row.seat_id), enrollmentId: String(row.enrollment_id) }))
}
