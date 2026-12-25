import { createMessagingRepositoryForClient } from '@/features/messaging/repository'
import { assessPlatformText } from '@/features/moderation/automated'
import { iso, runtimeQuery, runtimeTransaction, type RepositoryInput } from './db'
import { refuse } from './errors'
import { LIMITS, type InterestStatus } from './options'
import { listingManagerIds, queueOpportunityNotice } from './notices'
import { activeMemberSql, answersForListingSql, blockedPairSql, organizationReadySql, visibleListingSql } from './sql'
import type { InterestedMember, MemberRequest } from './types'
import { OPPORTUNITY_NOTICE, OPPORTUNITY_NOTICE_VERSION } from './wording'

/** "I'm interested": a member's request, and the business's answer. */
export function createInterestRepository(input: RepositoryInput = {}) {
  const read = input.query ?? runtimeQuery
  const transaction = input.transaction ?? runtimeTransaction

  return {
    /** The caller has checked that the member may browse and accepted the notice shown now. */
    async send(memberId: string, request: { opportunityId: string; note: string | null }): Promise<{ interestId: string }> {
      if (request.note && assessPlatformText([request.note]).decision === 'block') refuse('content_blocked')
      return transaction(async (query) => {
        // One member's requests one at a time, so the daily limit holds when several are sent at once.
        await query(`select pg_advisory_xact_lock(hashtextextended('opportunity_interest:' || $1::text, 0))`, [memberId])
        const [listing] = await query(
          `select o.id, o.company_id, o.live_version_id, v.title, v.contact_profile_id, ${activeMemberSql('$1::uuid', 'c.id')} as own_organization
           from public.opportunities o
           join public.opportunity_versions v on v.id = o.live_version_id
           join public.companies c on c.id = o.company_id
           where o.id = $2 and ${visibleListingSql('$1::uuid')}`,
          [memberId, request.opportunityId],
        )
        if (!listing) refuse('not_found')
        if (listing.own_organization === true) refuse('own_organization')
        const [recent] = await query(`select count(*)::int as count from public.opportunity_interests where member_profile_id = $1 and created_at > now() - interval '24 hours'`, [memberId])
        const open = await query(`select 1 from public.opportunity_interests where opportunity_id = $1 and member_profile_id = $2 and status in ('waiting', 'accepted')`, [request.opportunityId, memberId])
        if (open.length) refuse('already_open')
        const declined = await query(
          `select 1 from public.opportunity_interests
           where opportunity_id = $1 and member_profile_id = $2 and status = 'declined' and decided_at > now() - make_interval(days => $3::int) limit 1`,
          [request.opportunityId, memberId, LIMITS.askAgainDays],
        )
        if (declined.length) refuse('declined_recently')
        if (Number(recent?.count) >= LIMITS.interestsPerDay) refuse('daily_limit')
        const [row] = await query(
          `insert into public.opportunity_interests (opportunity_id, version_id, member_profile_id, note, notice_version, notice_text, notice_accepted_at)
           values ($1, $2, $3, $4, $5, $6, now()) returning id`,
          [request.opportunityId, listing.live_version_id, memberId, request.note, OPPORTUNITY_NOTICE_VERSION, OPPORTUNITY_NOTICE],
        )
        const interestId = String(row!.id)
        await queueOpportunityNotice(query, {
          type: 'opportunity_interest_received',
          recipientIds: [...new Set([...await listingManagerIds(query, String(listing.company_id)), String(listing.contact_profile_id)])],
          actorId: memberId, companyId: String(listing.company_id),
          details: { opportunityId: request.opportunityId, title: String(listing.title) }, dedupeKey: `opportunity_interest_received:${interestId}`,
        })
        return { interestId }
      })
    },

    /** Only the member's own request, and only while it is waiting. */
    async withdraw(memberId: string, interestId: string): Promise<void> {
      await transaction(async (query) => {
        const [row] = await query(`select status from public.opportunity_interests where id = $1 and member_profile_id = $2 for update`, [interestId, memberId])
        if (!row) refuse('not_found')
        if (row.status !== 'waiting') refuse('request_answered')
        await query(`update public.opportunity_interests set status = 'withdrawn', decided_at = now(), updated_at = now() where id = $1`, [interestId])
        // The business has nothing left to answer, so its unread notice goes too.
        await query(`delete from public.notifications where dedupe_key = $1 and read_at is null`, [`opportunity_interest_received:${interestId}`])
      })
    },

    /** The member's own requests. Without `canBrowse` no listing data is read at all. */
    async listForMember(memberId: string, canBrowse: boolean): Promise<MemberRequest[]> {
      const rows = await read(
        `select i.id, i.status, i.note, i.created_at, i.decided_at, i.conversation_id from public.opportunity_interests i
         where i.member_profile_id = $1 order by i.created_at desc, i.id desc limit 200`,
        [memberId],
      )
      const listings = canBrowse && rows.length
        ? await read(
          `select i.id, v.title, o.slug, c.name as company_name
           from public.opportunity_interests i
           join public.opportunities o on o.id = i.opportunity_id
           join public.opportunity_versions v on v.id = o.live_version_id
           join public.companies c on c.id = o.company_id
           where i.member_profile_id = $1 and i.id = any($2::uuid[]) and ${visibleListingSql('$1::uuid')}`,
          [memberId, rows.map((row) => row.id)],
        )
        : []
      const byId = new Map(listings.map((row) => [row.id, { title: String(row.title), slug: String(row.slug), companyName: String(row.company_name) }]))
      return rows.map((row) => ({
        id: String(row.id), status: row.status as InterestStatus, note: typeof row.note === 'string' ? row.note : null, createdAt: iso(row.created_at)!,
        decidedAt: iso(row.decided_at), conversationId: row.conversation_id ? String(row.conversation_id) : null, listing: byId.get(row.id) ?? null,
      }))
    },

    /**
     * The interested members, for the people who answer for the listing. Leaves out withdrawn requests, accounts that
     * are not active, and anyone this person blocked or was blocked by.
     */
    async listForListing(actorId: string, companyId: string, opportunityId: string): Promise<InterestedMember[]> {
      const rows = await read(
        `select i.id, i.member_profile_id, i.note, i.status, i.created_at, i.decided_at, p.full_name, p.slug, p.headline, p.avatar_path,
                case when i.decided_by = $1::uuid then i.conversation_id end as conversation_id
         from public.opportunity_interests i
         join public.opportunities o on o.id = i.opportunity_id
         join public.companies c on c.id = o.company_id
         join public.profiles p on p.id = i.member_profile_id
         where i.opportunity_id = $2 and o.company_id = $3 and i.status <> 'withdrawn' and p.account_status::text = 'active'
           and ${organizationReadySql('c')} and ${answersForListingSql('$1::uuid')} and not ${blockedPairSql('$1::uuid', 'p.id')}
         order by (i.status = 'waiting') desc, i.created_at desc, i.id desc
         limit 500`,
        [actorId, opportunityId, companyId],
      )
      return rows.map((row) => ({
        id: String(row.id), memberId: String(row.member_profile_id), name: String(row.full_name ?? 'Sea N Shore member'),
        slug: typeof row.slug === 'string' ? row.slug : null, headline: typeof row.headline === 'string' ? row.headline : null,
        avatarPath: typeof row.avatar_path === 'string' ? row.avatar_path : null, note: typeof row.note === 'string' ? row.note : null,
        status: row.status as InterestStatus, createdAt: iso(row.created_at)!, decidedAt: iso(row.decided_at),
        conversationId: row.conversation_id ? String(row.conversation_id) : null,
      }))
    },

    /**
     * Accept or decline. The request row is locked, so two people answering at the same moment give one answer and at
     * most one conversation. Accept opens a conversation between the member and the person who accepted, even if they
     * are not connected; a block or "Nobody" still refuses, exactly as for recruiters.
     */
    async decide(actorId: string, interestId: string, decision: 'accepted' | 'declined'): Promise<{ conversationId: string | null }> {
      return transaction(async (query, client) => {
        const [row] = await query(
          `select i.id, i.status, i.member_profile_id, i.opportunity_id, o.company_id, o.state, p.account_status::text as member_status,
                  (${organizationReadySql('c')} and ${answersForListingSql('$1::uuid')}) as allowed,
                  ${blockedPairSql('$1::uuid', 'i.member_profile_id')} as blocked
           from public.opportunity_interests i
           join public.opportunities o on o.id = i.opportunity_id
           join public.companies c on c.id = o.company_id
           join public.profiles p on p.id = i.member_profile_id
           where i.id = $2 for update of i`,
          [actorId, interestId],
        )
        if (!row) refuse('not_found')
        if (row.allowed !== true) refuse('not_allowed')
        if (row.state === 'taken_down') refuse('listing_closed')
        if (row.status === 'withdrawn') refuse('request_withdrawn')
        if (row.status !== 'waiting') refuse('request_answered')
        const memberId = String(row.member_profile_id)
        if (memberId === actorId) refuse('own_organization')

        let conversationId: string | null = null
        if (decision === 'accepted') {
          if (row.member_status !== 'active') refuse('member_unavailable')
          if (row.blocked === true) refuse('member_blocked')
          const messaging = createMessagingRepositoryForClient(client)
          if (await messaging.getMessagePermission(memberId) === 'nobody') refuse('member_messages_off')
          conversationId = (await messaging.findDirectConversationByPair(actorId, memberId))?.id ?? await messaging.insertDirectConversation(actorId, memberId)
          // The same two people can meet over a second listing: the conversation then stands on the latest one.
          await query(
            `insert into public.opportunity_conversations (conversation_id, business_profile_id, member_profile_id, opportunity_id, interest_id)
             values ($1, $2, $3, $4, $5)
             on conflict (conversation_id) do update set business_profile_id = excluded.business_profile_id, member_profile_id = excluded.member_profile_id,
               opportunity_id = excluded.opportunity_id, interest_id = excluded.interest_id`,
            [conversationId, actorId, memberId, row.opportunity_id, interestId],
          )
        }
        await query(
          `update public.opportunity_interests set status = $2, decided_by = $3, decided_at = now(), conversation_id = $4, updated_at = now() where id = $1`,
          [interestId, decision, actorId, conversationId],
        )
        await queueOpportunityNotice(query, {
          type: decision === 'accepted' ? 'opportunity_interest_accepted' : 'opportunity_interest_declined',
          recipientIds: [memberId], actorId: decision === 'accepted' ? actorId : null, companyId: null,
          details: { opportunityId: String(row.opportunity_id) }, dedupeKey: `opportunity_interest_decided:${interestId}`,
        })
        return { conversationId }
      })
    },
  }
}

export type InterestRepository = ReturnType<typeof createInterestRepository>
export const interestRepository = createInterestRepository()
