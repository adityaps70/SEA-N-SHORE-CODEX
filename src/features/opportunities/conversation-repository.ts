import type { DatabaseQueryClient } from '@/lib/db/client'
import { runtimeQuery, type Query } from './db'
import { activeMemberSql, organizationReadySql } from './sql'
import { CONVERSATION_LINE } from './wording'

/**
 * Conversations opened by accepting a request (public.opportunity_conversations), the opportunities counterpart of
 * recruiter_conversations. Messaging asks here only where it would otherwise refuse, and only for conversations that
 * already exist: nobody can start one this way except by accepting a request.
 */
export type OpportunityConversation = { businessProfileId: string; memberProfileId: string }

export function createOpportunityConversationRepository(input: { query?: Query } = {}) {
  const query = input.query ?? runtimeQuery

  return {
    async findByConversation(conversationId: string): Promise<OpportunityConversation | null> {
      // Read the catalog first: inside a transaction a missing table (before migration 0129) would undo everything.
      const table = await query(`select to_regclass('public.opportunity_conversations') is not null as present`)
      if (table[0]?.present !== true) return null
      const [row] = await query(`select business_profile_id, member_profile_id from public.opportunity_conversations where conversation_id = $1`, [conversationId])
      return row ? { businessProfileId: String(row.business_profile_id), memberProfileId: String(row.member_profile_id) } : null
    },

    /**
     * May the business side still write? Like a recruiter, who must still be verified: they must still answer for the
     * listing's verified, open organization (owner, administrator, or the contact person), and the listing must not
     * have been taken down.
     */
    async businessMayWrite(conversationId: string, profileId: string): Promise<boolean> {
      const [row] = await query(
        `select 1 from public.opportunity_conversations oc
         join public.opportunities o on o.id = oc.opportunity_id
         join public.companies c on c.id = o.company_id
         where oc.conversation_id = $1 and oc.business_profile_id = $2 and o.state <> 'taken_down' and ${organizationReadySql('c')}
           and (${activeMemberSql('$2::uuid', 'c.id', true)}
             or (${activeMemberSql('$2::uuid', 'c.id')} and exists (
               select 1 from public.opportunity_versions v where v.id = o.live_version_id and v.contact_profile_id = $2::uuid)))`,
        [conversationId, profileId],
      )
      return Boolean(row)
    },
  }
}

export type OpportunityConversationRepository = ReturnType<typeof createOpportunityConversationRepository>

export function createOpportunityConversationRepositoryForClient(client: DatabaseQueryClient) {
  return createOpportunityConversationRepository({ query: async (text, values) => (await client.query(text, values)).rows })
}

/**
 * The line above the business's first message, or null. Same shape as getRecruiterContact, so the thread shows both
 * the same way. Never names the listing. Call only after the viewer's participation was checked.
 */
export async function getOpportunityContact(conversationId: string, viewerId: string): Promise<{ recruiterProfileId: string; line: string } | null> {
  try {
    const row = await createOpportunityConversationRepository().findByConversation(conversationId)
    if (!row) return null
    return { recruiterProfileId: row.businessProfileId, line: viewerId === row.businessProfileId ? CONVERSATION_LINE.business : CONVERSATION_LINE.member }
  } catch (error) {
    // Only a line of context: the conversation itself still opens.
    console.error('[opportunity_contact_unreadable]', { code: (error as { code?: string } | null)?.code ?? null })
    return null
  }
}
