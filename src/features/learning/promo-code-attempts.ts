import { randomUUID } from 'node:crypto'
import type { QueryResultRow } from 'pg'

/**
 * Wrong promo code attempts per member (owner, 28 Dec): a 100% code now gives a course away, so a member may try only
 * a few codes that do not work in an hour, on the course page's Apply, at checkout and on "Enrol free".
 *
 * Counted in the existing payment audit trail (public.payment_audit_events, 0046), so it needs no new table and works
 * before migration 0132. Each try with a code leaves a 'promo_code_attempt' row before the code is checked; a code
 * that was accepted adds a 'promo_code_cleared' row with the same attempt id. A try is wrong while it has no cleared
 * row, so tries running at the same moment all count until they finish, and a burst cannot slip past the limit. Only
 * the member's id and the course id are stored, never the code typed.
 */
export const PROMO_ATTEMPT_SUBJECT = 'learning_promo_attempt'
export const PROMO_WRONG_ATTEMPTS = { max: 5, window: '1 hour' } as const

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

/** Refusals that mean the code itself did not work (not a billing or enrolment problem). */
const WRONG_CODE_REFUSALS = new Set([
  'promo_not_found',
  'promo_not_started',
  'promo_expired',
  'promo_exhausted',
  'promo_member_limit',
  'promo_currency',
  'promo_no_discount',
])

export function isWrongCodeRefusal(code: string) {
  return WRONG_CODE_REFUSALS.has(code)
}

async function audit(query: Query, input: { profileId: string; action: string; attemptId: string; courseId: string; reason?: string }) {
  await query(`
    insert into public.payment_audit_events (actor_type, actor_profile_id, subject_type, subject_id, action, details)
    values ('member', $1::uuid, $2::text, $3::text, $4::text, $5::jsonb)
  `, [input.profileId, PROMO_ATTEMPT_SUBJECT, input.profileId, input.action, JSON.stringify({ attemptId: input.attemptId, courseId: input.courseId, ...(input.reason ? { reason: input.reason } : {}) })])
}

/** The member's tries in the window that were not accepted (wrong, or still running). */
export async function wrongPromoAttempts(query: Query, profileId: string) {
  const rows = await query(`
    select count(*)::int as wrong
    from public.payment_audit_events attempt
    where attempt.subject_type = $2::text and attempt.subject_id = $1::text and attempt.action = 'promo_code_attempt'
      and attempt.created_at > now() - $3::interval
      and not exists (
        select 1 from public.payment_audit_events cleared
        where cleared.subject_type = $2::text and cleared.subject_id = $1::text and cleared.action = 'promo_code_cleared'
          and cleared.created_at > now() - $3::interval
          and cleared.details->>'attemptId' = attempt.details->>'attemptId'
      )
  `, [profileId, PROMO_ATTEMPT_SUBJECT, PROMO_WRONG_ATTEMPTS.window])
  return Number(rows[0]?.wrong ?? 0)
}

/**
 * Runs `work` (which checks the code) under the limit. Over the limit, refuses with `refuse()` without checking the
 * code. A wrong-code refusal from `work` stays counted; any other outcome clears the try.
 */
export async function withPromoAttemptLimit<T>(
  query: Query,
  input: { profileId: string; courseId: string; refuse: () => Error; log?: (message: string, details: Record<string, unknown>) => void },
  work: () => Promise<T>,
): Promise<T> {
  const attemptId = randomUUID()
  await audit(query, { profileId: input.profileId, action: 'promo_code_attempt', attemptId, courseId: input.courseId })
  // This try is one of the uncleared rows: refuse when the others already reach the limit.
  if (await wrongPromoAttempts(query, input.profileId) > PROMO_WRONG_ATTEMPTS.max) {
    await clear(query, input, attemptId, 'limit_reached')
    throw input.refuse()
  }
  try {
    const result = await work()
    await clear(query, input, attemptId)
    return result
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : ''
    if (!isWrongCodeRefusal(code)) await clear(query, input, attemptId)
    throw error
  }
}

async function clear(query: Query, input: { profileId: string; courseId: string; log?: (message: string, details: Record<string, unknown>) => void }, attemptId: string, reason?: string) {
  try {
    await audit(query, { profileId: input.profileId, action: 'promo_code_cleared', attemptId, courseId: input.courseId, reason })
  } catch (error) {
    // The try then counts as wrong for an hour; the checkout itself is not undone.
    ;(input.log ?? ((message, details) => console.error(message, details)))('promo_code_attempt_clear_failed', { message: error instanceof Error ? error.message : null })
  }
}
