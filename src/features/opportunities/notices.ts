import type { Query } from './db'
import { readOpportunitiesSwitch } from './switch'

/**
 * In-app notifications of the section (types from migration 0128). Written inside the decision's own transaction
 * behind a savepoint: if a notice cannot be written it is dropped and logged by code, and the decision still commits.
 * Phase 1 sends no email. While the switch is on "admins" only platform administrators are notified, because nobody
 * else could open what the notice points to.
 */
export type OpportunityNoticeType =
  | 'opportunity_interest_received'
  | 'opportunity_interest_accepted'
  | 'opportunity_interest_declined'
  | 'opportunity_listing_approved'
  | 'opportunity_changes_requested'
  | 'opportunity_listing_rejected'
  | 'opportunity_listing_taken_down'

export async function queueOpportunityNotice(query: Query, input: {
  type: OpportunityNoticeType
  recipientIds: readonly string[]
  /** The other person, when there is one. Someone the recipient blocked, or who blocked them, sends nothing. */
  actorId: string | null
  companyId: string | null
  /** Never the listing's text in a member's notice: listing details are for paid plans. */
  details: { opportunityId: string; title?: string | null }
  dedupeKey: string
}): Promise<void> {
  if (!input.recipientIds.length) return
  try {
    await query('savepoint opportunity_notice')
  } catch {
    return
  }
  try {
    const { mode } = await readOpportunitiesSwitch(query, input.recipientIds[0]!)
    await query(
      `insert into public.notifications (recipient_id, actor_id, notification_type, company_id, details, dedupe_key)
       select p.id, $2::uuid, $3::public.network_notification_type, $4::uuid, $5::jsonb, $6
       from public.profiles p
       where p.id = any($1::uuid[]) and p.account_status::text = 'active'
         and ($7::boolean or exists (select 1 from public.user_roles ur where ur.user_id = p.id and ur.role::text = 'administrator'))
         and not exists (
           select 1 from public.user_blocks b
           where (b.blocker_id = p.id and b.blocked_id = $2::uuid) or (b.blocker_id = $2::uuid and b.blocked_id = p.id)
         )
       on conflict (recipient_id, dedupe_key) where dedupe_key is not null do nothing`,
      [input.recipientIds, input.actorId, input.type, input.companyId, JSON.stringify(input.details), input.dedupeKey, mode === 'on'],
    )
    await query('release savepoint opportunity_notice')
  } catch (error) {
    await query('rollback to savepoint opportunity_notice').catch(() => undefined)
    console.warn('[opportunity_notice_skipped]', { type: input.type, code: (error as { code?: string } | null)?.code ?? null })
  }
}

/** Active, approved owners and administrators of an organization. */
export async function listingManagerIds(query: Query, companyId: string): Promise<string[]> {
  const rows = await query(
    `select cm.user_id from public.company_members cm
     where cm.company_id = $1 and cm.approved_at is not null and cm.role::text in ('owner', 'administrator')`,
    [companyId],
  )
  return rows.map((row) => String(row.user_id))
}
