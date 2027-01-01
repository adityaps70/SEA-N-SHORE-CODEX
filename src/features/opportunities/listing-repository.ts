import { randomBytes } from 'node:crypto'
import { assessPlatformText } from '@/features/moderation/automated'
import { iso, runtimeQuery, runtimeTransaction, type Query, type RepositoryInput } from './db'
import { refuse } from './errors'
import { LIMITS } from './options'
import { listingStatus, readManagedListing } from './listing-reader'
import { publicOfferWarnings } from './public-offer-warnings'
import { listingTexts, missingForReview, type ListingContent } from './schemas'
import { activeMemberSql, answersForListingSql, assertListingManager, contentFromRow, contentSelectSql, contentToStore, hasRegistrationColumns } from './sql'
import type { DocumentKind, ListingSummary, ManagedListing } from './types'
import { CERTIFICATE_MISSING, REVIEW_COPY } from './wording'

/** The organization's side of a listing. Every write checks again, in its own transaction, who is asking. */

export function listingSlug(title: string) {
  const words = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const base = words.slice(0, 80).replace(/-+$/, '') || 'opportunity'
  return `${base}-${randomBytes(4).toString('hex')}`
}

type LockedListing = { id: string; companyId: string; state: string; liveVersionId: string | null }

/** Locks the listing (every change to it and its versions goes through this row) and checks the actor manages it. */
async function lockForManager(query: Query, actorId: string, opportunityId: string, options: { allowClosed?: boolean } = {}): Promise<LockedListing> {
  const [row] = await query(`select id, company_id, state, live_version_id from public.opportunities where id = $1 for update`, [opportunityId])
  if (!row) refuse('not_found')
  await assertListingManager(query, actorId, String(row.company_id))
  if (!options.allowClosed && (row.state === 'closed' || row.state === 'taken_down')) refuse('listing_closed')
  return { id: String(row.id), companyId: String(row.company_id), state: String(row.state), liveVersionId: row.live_version_id ? String(row.live_version_id) : null }
}

/** The version being worked on: a draft, or one the reviewer sent back. A submitted one must be taken back first. */
async function editableVersion(query: Query, opportunityId: string) {
  const [row] = await query(
    `select id, state from public.opportunity_versions where opportunity_id = $1 and state in ('draft', 'submitted', 'changes_requested') for update`,
    [opportunityId],
  )
  if (!row || row.state === 'submitted') refuse('not_editable')
  return String(row.id)
}

async function insertVersion(query: Query, input: { opportunityId: string; actorId: string; content: ListingContent }) {
  const { columns, values } = await contentToStore(query, input.content)
  const [row] = await query(
    `insert into public.opportunity_versions (opportunity_id, version_number, created_by, ${columns.join(', ')})
     values ($1, (select coalesce(max(version_number), 0) + 1 from public.opportunity_versions where opportunity_id = $1), $2,
             ${columns.map((_, index) => `$${index + 3}`).join(', ')})
     returning id`,
    [input.opportunityId, input.actorId, ...values],
  )
  return String(row!.id)
}

/** Files no document row uses any more. The caller deletes them from storage after the transaction. */
export async function unusedPaths(query: Query, paths: readonly unknown[]): Promise<string[]> {
  const candidates = [...new Set(paths.filter((path): path is string => typeof path === 'string'))]
  if (!candidates.length) return []
  const used = await query(`select distinct storage_path from public.opportunity_documents where storage_path = any($1::text[])`, [candidates])
  const inUse = new Set(used.map((row) => row.storage_path))
  return candidates.filter((path) => !inUse.has(path))
}

export function createListingRepository(input: RepositoryInput = {}) {
  const read = input.query ?? runtimeQuery
  const transaction = input.transaction ?? runtimeTransaction

  return {
    /** May this member manage the organization's listings right now (owner or administrator, verified, open)? */
    async canManage(actorId: string, companyId: string): Promise<boolean> {
      return assertListingManager(read, actorId, companyId).then(() => true, (error: unknown) => {
        if (error instanceof Error && error.name === 'OpportunityError') return false
        throw error
      })
    },

    /** Can the form offer every registration yet, or (before migration 0131) only the CIN and the GST number? */
    async acceptsEveryRegistration(): Promise<boolean> {
      return hasRegistrationColumns(read)
    },

    async listForOrganization(actorId: string, companyId: string): Promise<ListingSummary[]> {
      await assertListingManager(read, actorId, companyId)
      const rows = await read(
        `select o.id, o.state, o.expires_at, o.updated_at, o.live_version_id is not null as live,
                coalesce(o.expires_at <= now(), false) as expired,
                coalesce(nullif(shown.title, ''), nullif(latest.title, ''), '') as title,
                latest.state as latest_state,
                (o.live_version_id is not null and not ${activeMemberSql('shown.contact_profile_id', 'o.company_id')}) as hidden_contact,
                (select count(*)::int from public.opportunity_views w where w.opportunity_id = o.id) as views,
                coalesce(counts.interested, 0) as interested, coalesce(counts.waiting, 0) as waiting, coalesce(counts.accepted, 0) as accepted
         from public.opportunities o
         left join public.opportunity_versions shown on shown.id = o.live_version_id
         left join lateral (
           select v.title, v.state from public.opportunity_versions v
           where v.opportunity_id = o.id and v.state <> 'superseded' order by v.version_number desc limit 1
         ) latest on true
         left join lateral (
           select count(*) filter (where i.status <> 'withdrawn')::int as interested,
                  count(*) filter (where i.status = 'waiting')::int as waiting,
                  count(*) filter (where i.status = 'accepted')::int as accepted
           from public.opportunity_interests i where i.opportunity_id = o.id
         ) counts on true
         where o.company_id = $1
         order by o.created_at desc, o.id desc
         limit 200`,
        [companyId],
      )
      return rows.map((row) => ({
        id: String(row.id),
        title: String(row.title),
        status: listingStatus({ state: String(row.state), live: row.live === true, expired: row.expired === true, latestVersionState: row.latest_state ? String(row.latest_state) : null }),
        editState: row.live === true && ['draft', 'submitted', 'changes_requested'].includes(String(row.latest_state)) ? row.latest_state as ListingSummary['editState'] : null,
        expiresAt: iso(row.expires_at),
        updatedAt: iso(row.updated_at)!,
        views: Number(row.views),
        interested: Number(row.interested),
        waiting: Number(row.waiting),
        accepted: Number(row.accepted),
        hiddenContact: row.hidden_contact === true,
      }))
    },

    /** The whole listing for an owner or administrator; null for anyone else, or when it is not this organization's. */
    async getForManager(actorId: string, companyId: string, opportunityId: string): Promise<ManagedListing | null> {
      await assertListingManager(read, actorId, companyId)
      const listing = await readManagedListing(read, opportunityId)
      return listing?.companyId === companyId ? listing : null
    },

    /** The title only, for a contact person who answers requests but does not manage the listing. */
    async getForContact(actorId: string, companyId: string, opportunityId: string): Promise<{ id: string; title: string } | null> {
      const rows = await read(
        `select o.id, v.title from public.opportunities o
         join public.opportunity_versions v on v.id = o.live_version_id
         where o.id = $2 and o.company_id = $3 and ${answersForListingSql('$1::uuid')}`,
        [actorId, opportunityId, companyId],
      )
      return rows[0] ? { id: String(rows[0].id), title: String(rows[0].title) } : null
    },

    /** Active, approved members who can be named as the founder or contact person. */
    async listContactOptions(actorId: string, companyId: string): Promise<Array<{ id: string; name: string }>> {
      await assertListingManager(read, actorId, companyId)
      const rows = await read(
        `select p.id, p.full_name from public.company_members cm
         join public.profiles p on p.id = cm.user_id
         where cm.company_id = $1 and cm.approved_at is not null and p.account_status::text = 'active'
         order by case cm.role::text when 'owner' then 0 when 'administrator' then 1 else 2 end, p.full_name, p.id
         limit 200`,
        [companyId],
      )
      return rows.map((row) => ({ id: String(row.id), name: String(row.full_name ?? 'Sea N Shore member') }))
    },

    async createDraft(actorId: string, companyId: string, content: ListingContent): Promise<string> {
      return transaction(async (query) => {
        await assertListingManager(query, actorId, companyId)
        // One organization's new listings one at a time, so two at once cannot both pass the limit.
        await query(`select pg_advisory_xact_lock(hashtextextended('opportunity_listing:' || $1::text, 0))`, [companyId])
        const [count] = await query(`select count(*)::int as count from public.opportunities where company_id = $1 and state in ('open', 'paused')`, [companyId])
        if (Number(count?.count) >= LIMITS.listingsPerOrganization) refuse('too_many_listings')
        await assertContact(query, companyId, content.contactProfileId)
        const [row] = await query(
          `insert into public.opportunities (company_id, slug, created_by) values ($1, $2, $3) returning id`,
          [companyId, listingSlug(content.title), actorId],
        )
        const opportunityId = String(row!.id)
        await insertVersion(query, { opportunityId, actorId, content })
        return opportunityId
      })
    },

    /** Copies the approved version, documents included, so it can be changed while members keep seeing it. */
    async startEdit(actorId: string, opportunityId: string): Promise<void> {
      await transaction(async (query) => {
        const listing = await lockForManager(query, actorId, opportunityId)
        const existing = await query(
          `select 1 from public.opportunity_versions where opportunity_id = $1 and state in ('draft', 'submitted', 'changes_requested')`,
          [opportunityId],
        )
        if (existing.length) return
        if (!listing.liveVersionId) refuse('not_editable')
        const [live] = await query(`select ${contentSelectSql('v')} from public.opportunity_versions v where v.id = $1`, [listing.liveVersionId])
        const versionId = await insertVersion(query, { opportunityId, actorId, content: { ...contentFromRow(live!), notAnOfferConfirmed: false } })
        await query(
          `insert into public.opportunity_documents (version_id, kind, position, storage_path, file_name, size_bytes, show_to_members, uploaded_by)
           select $1, kind, position, storage_path, file_name, size_bytes, show_to_members, uploaded_by
           from public.opportunity_documents where version_id = $2`,
          [versionId, listing.liveVersionId],
        )
      })
    },

    async saveDraft(actorId: string, opportunityId: string, content: ListingContent): Promise<void> {
      await transaction(async (query) => {
        const listing = await lockForManager(query, actorId, opportunityId)
        const versionId = await editableVersion(query, opportunityId)
        await assertContact(query, listing.companyId, content.contactProfileId)
        const { columns, values } = await contentToStore(query, content)
        await query(
          `update public.opportunity_versions set ${columns.map((column, index) => `${column} = $${index + 2}`).join(', ')}, updated_at = now()
           where id = $1`,
          [versionId, ...values],
        )
        // The address follows the title until members have seen it.
        if (!listing.liveVersionId) await query(`update public.opportunities set slug = $2, updated_at = now() where id = $1`, [opportunityId, listingSlug(content.title)])
        else await query(`update public.opportunities set updated_at = now() where id = $1`, [opportunityId])
      })
    },

    /**
     * Sends the version being worked on to Sea N Shore. The stored text is checked, not what the browser sent. An
     * expired or approved listing with nothing being worked on has nothing to send: start an edit first.
     */
    async submit(actorId: string, opportunityId: string): Promise<{ warnings: string[] }> {
      return transaction(async (query) => {
        const listing = await lockForManager(query, actorId, opportunityId)
        const [row] = await query(
          `select v.id, v.state, ${contentSelectSql('v')} from public.opportunity_versions v
           where v.opportunity_id = $1 and v.state in ('draft', 'changes_requested')`,
          [opportunityId],
        )
        if (!row) refuse('nothing_to_submit')
        const content = contentFromRow(row)
        const [certificate] = await query(`select 1 from public.opportunity_documents where version_id = $1 and kind = 'certificate'`, [row.id])
        const missing = { ...missingForReview(content), ...(certificate ? {} : { certificate: [CERTIFICATE_MISSING] }) }
        if (Object.keys(missing).length) refuse('incomplete', missing)
        await assertContact(query, listing.companyId, content.contactProfileId)
        const texts = listingTexts(content)
        const assessment = assessPlatformText(texts)
        if (assessment.decision === 'block') refuse('content_blocked')
        const warnings = [...publicOfferWarnings(texts), ...(assessment.decision === 'review' ? [REVIEW_COPY.safetyWarning] : [])]
        await query(
          `update public.opportunity_versions
           set state = 'submitted', submitted_at = now(), submitted_by = $2, warnings = $3::text[], reviewed_at = null, reviewed_by = null, updated_at = now()
           where id = $1`,
          [row.id, actorId, warnings],
        )
        await query(`update public.opportunities set updated_at = now() where id = $1`, [opportunityId])
        return { warnings }
      })
    },

    /** Takes a listing back from review to change it. The reviewer can no longer decide on what they had open. */
    async takeBack(actorId: string, opportunityId: string): Promise<void> {
      await transaction(async (query) => {
        await lockForManager(query, actorId, opportunityId)
        const rows = await query(
          `update public.opportunity_versions set state = 'draft', warnings = '{}'::text[], updated_at = now()
           where opportunity_id = $1 and state = 'submitted' returning id`,
          [opportunityId],
        )
        if (!rows.length) refuse('nothing_to_submit')
      })
    },

    /** Deletes the edit of an approved listing, or the whole listing if it was never approved. Returns unused files. */
    async discardDraft(actorId: string, opportunityId: string): Promise<string[]> {
      return transaction(async (query) => {
        const listing = await lockForManager(query, actorId, opportunityId)
        const paths = (await query(
          `select d.storage_path from public.opportunity_documents d
           join public.opportunity_versions v on v.id = d.version_id
           where v.opportunity_id = $1 and (v.state in ('draft', 'submitted', 'changes_requested') or $2::boolean)`,
          [opportunityId, !listing.liveVersionId],
        )).map((row) => row.storage_path)
        if (listing.liveVersionId) {
          await query(`delete from public.opportunity_versions where opportunity_id = $1 and state in ('draft', 'submitted', 'changes_requested')`, [opportunityId])
        } else {
          await query(`delete from public.opportunities where id = $1`, [opportunityId])
        }
        return unusedPaths(query, paths)
      })
    },

    /** Pause, open again, or close for good. Requests already sent can still be answered. */
    async setState(actorId: string, opportunityId: string, state: 'open' | 'paused' | 'closed'): Promise<void> {
      await transaction(async (query) => {
        const listing = await lockForManager(query, actorId, opportunityId)
        if (!listing.liveVersionId) refuse('not_editable')
        await query(
          `update public.opportunities set state = $2, closed_at = case when $2 = 'closed' then now() end, updated_at = now() where id = $1`,
          [opportunityId, state],
        )
      })
    },

    /** Refuses before a file is uploaded: not a manager, not editable, or already three documents (or a certificate). */
    async assertCanAddDocument(actorId: string, opportunityId: string, kind: DocumentKind = 'document'): Promise<{ companyId: string }> {
      return transaction(async (query) => {
        const listing = await lockForManager(query, actorId, opportunityId)
        const versionId = await editableVersion(query, opportunityId)
        await freePosition(query, versionId, kind)
        return { companyId: listing.companyId }
      })
    },

    async addDocument(actorId: string, opportunityId: string, document: { storagePath: string; fileName: string; sizeBytes: number }, kind: DocumentKind = 'document'): Promise<void> {
      await transaction(async (query) => {
        await lockForManager(query, actorId, opportunityId)
        const versionId = await editableVersion(query, opportunityId)
        const position = await freePosition(query, versionId, kind)
        await query(
          `insert into public.opportunity_documents (version_id, kind, position, storage_path, file_name, size_bytes, uploaded_by) values ($1, $2, $3, $4, $5, $6, $7)`,
          [versionId, kind, position, document.storagePath, document.fileName, document.sizeBytes, actorId],
        )
      })
    },

    async setDocumentVisibility(actorId: string, opportunityId: string, documentId: string, showToMembers: boolean): Promise<void> {
      await transaction(async (query) => {
        await lockForManager(query, actorId, opportunityId)
        const versionId = await editableVersion(query, opportunityId)
        const rows = await query(`update public.opportunity_documents set show_to_members = $3 where id = $1 and version_id = $2 and kind = 'document' returning id`, [documentId, versionId, showToMembers])
        if (!rows.length) refuse('not_found')
      })
    },

    async removeDocument(actorId: string, opportunityId: string, documentId: string): Promise<string[]> {
      return transaction(async (query) => {
        await lockForManager(query, actorId, opportunityId)
        const versionId = await editableVersion(query, opportunityId)
        const rows = await query(`delete from public.opportunity_documents where id = $1 and version_id = $2 returning storage_path`, [documentId, versionId])
        if (!rows.length) refuse('not_found')
        return unusedPaths(query, rows.map((row) => row.storage_path))
      })
    },
  }
}

/** The contact person must be an active, approved member of the organization. A draft may leave it empty. */
async function assertContact(query: Query, companyId: string, contactProfileId: string | null) {
  if (!contactProfileId) return
  const rows = await query(`select ${activeMemberSql('$1::uuid', '$2::uuid')} as member`, [contactProfileId, companyId])
  if (rows[0]?.member !== true) refuse('contact_not_member')
}

/** Documents take positions 1 to 3; the registration certificate has its own, 0. */
async function freePosition(query: Query, versionId: string, kind: DocumentKind) {
  const taken = new Set((await query(`select position from public.opportunity_documents where version_id = $1`, [versionId])).map((row) => Number(row.position)))
  if (kind === 'certificate') return taken.has(0) ? refuse('certificate_exists') : 0
  const position = [1, 2, 3].find((candidate) => !taken.has(candidate))
  if (!position) refuse('document_limit')
  return position
}

export type ListingRepository = ReturnType<typeof createListingRepository>
export const listingRepository = createListingRepository()
