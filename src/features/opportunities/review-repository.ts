import { recordAdminAudit } from '@/features/admin/admin-audit'
import { iso, runtimeQuery, runtimeTransaction, type Query, type RepositoryInput } from './db'
import { refuse } from './errors'
import type { ListingTerm, OpportunityReportReason, OpportunityType, ReviewCheck } from './options'
import { REVIEW_CHECKS } from './options'
import { listingStatus, readManagedListing } from './listing-reader'
import { listingManagerIds, queueOpportunityNotice, type OpportunityNoticeType } from './notices'
import { activeMemberSql, organizationReadySql } from './sql'
import type { ReviewListing, ReviewQueueRow } from './types'

/** Sea N Shore's side: platform administrators only, checked again in SQL. Every decision is audited. */

export type ReviewFilter = 'waiting' | 'live' | 'reported' | 'all'
/** What the reviewer had open. A listing taken back and sent again since then is not decided on. */
export type ReviewedVersion = { versionId: string; submittedAt: string }

async function assertReviewer(query: Query, actorId: string) {
  const rows = await query(
    `select 1 from public.user_roles ur join public.profiles p on p.id = ur.user_id
     where ur.user_id = $1 and ur.role::text = 'administrator' and p.account_status::text = 'active' limit 1`,
    [actorId],
  )
  if (!rows.length) refuse('not_allowed')
}

type Locked = { opportunityId: string; companyId: string; slug: string; state: string; liveVersionId: string | null; ready: boolean; running: boolean; country: string | null }

async function lockListing(query: Query, opportunityId: string): Promise<Locked> {
  const [row] = await query(
    `select o.id, o.company_id, o.slug, o.state, o.live_version_id, ${organizationReadySql('c')} as ready, to_jsonb(c) ->> 'country' as country,
            (o.live_version_id is not null and o.expires_at > now()) as running
     from public.opportunities o join public.companies c on c.id = o.company_id
     where o.id = $1 for update of o`,
    [opportunityId],
  )
  if (!row) refuse('not_found')
  return {
    opportunityId: String(row.id), companyId: String(row.company_id), slug: String(row.slug), state: String(row.state),
    liveVersionId: row.live_version_id ? String(row.live_version_id) : null, ready: row.ready === true, running: row.running === true, country: typeof row.country === 'string' ? row.country : null,
  }
}

async function submittedVersion(query: Query, opportunityId: string, reviewed: ReviewedVersion) {
  const [row] = await query(
    `select id, title, contact_profile_id, submitted_at, version_number from public.opportunity_versions
     where id = $1 and opportunity_id = $2 and state = 'submitted'`,
    [reviewed.versionId, opportunityId],
  )
  if (!row || iso(row.submitted_at) !== reviewed.submittedAt) refuse('review_changed')
  return { id: String(row.id), title: String(row.title), contactProfileId: row.contact_profile_id ? String(row.contact_profile_id) : null, number: Number(row.version_number) }
}

async function audit(query: Query, actorId: string, listing: Locked, action: string, metadata: Record<string, unknown>) {
  await recordAdminAudit(query, {
    actorId, actorRole: 'platform_admin', section: 'opportunities', country: listing.country,
    action, targetType: 'opportunity', targetId: listing.opportunityId, metadata: { companyId: listing.companyId, ...metadata },
  })
}

async function notifyManagers(query: Query, listing: Locked, type: OpportunityNoticeType, title: string, key: string) {
  await queueOpportunityNotice(query, {
    type, recipientIds: await listingManagerIds(query, listing.companyId), actorId: null, companyId: listing.companyId,
    details: { opportunityId: listing.opportunityId, title }, dedupeKey: `${type}:${key}`,
  })
}

export function createReviewRepository(input: RepositoryInput = {}) {
  const read = input.query ?? runtimeQuery
  const transaction = input.transaction ?? runtimeTransaction

  async function refuseVersion(actorId: string, opportunityId: string, reviewed: ReviewedVersion, state: 'changes_requested' | 'rejected', reason: string) {
    await transaction(async (query) => {
      await assertReviewer(query, actorId)
      const listing = await lockListing(query, opportunityId)
      const version = await submittedVersion(query, opportunityId, reviewed)
      await query(
        `update public.opportunity_versions set state = $2, review_reason = $3, reviewed_by = $4, reviewed_at = now(), updated_at = now() where id = $1`,
        [version.id, state, reason, actorId],
      )
      await query(`update public.opportunities set updated_at = now() where id = $1`, [opportunityId])
      await audit(query, actorId, listing, state === 'rejected' ? 'opportunity.rejected' : 'opportunity.changes_requested', { version: version.number, reason })
      await notifyManagers(query, listing, state === 'rejected' ? 'opportunity_listing_rejected' : 'opportunity_changes_requested', version.title, `${version.id}:${reviewed.submittedAt}`)
    })
  }

  return {
    async counts(actorId: string): Promise<Record<ReviewFilter, number>> {
      await assertReviewer(read, actorId)
      const [row] = await read(
        `select (select count(*)::int from public.opportunity_versions where state = 'submitted') as waiting,
                (select count(*)::int from public.opportunities where state = 'open' and live_version_id is not null and expires_at > now()) as live,
                (select count(distinct opportunity_id)::int from public.opportunity_reports where status = 'open') as reported,
                (select count(*)::int from public.opportunities o where exists (
                  select 1 from public.opportunity_versions v where v.opportunity_id = o.id and v.submitted_at is not null)) as "all"`,
      )
      return { waiting: Number(row?.waiting ?? 0), live: Number(row?.live ?? 0), reported: Number(row?.reported ?? 0), all: Number(row?.all ?? 0) }
    },

    /** Waiting listings, oldest first; the other lists newest first. Drafts never sent for review are not listed. */
    async list(actorId: string, filter: ReviewFilter, page: { limit: number; offset: number }): Promise<ReviewQueueRow[]> {
      await assertReviewer(read, actorId)
      const where = {
        waiting: `v.state = 'submitted'`,
        live: `o.state = 'open' and o.live_version_id is not null and o.expires_at > now()`,
        reported: `reports.open > 0`,
        all: `true`,
      }[filter]
      const rows = await read(
        `select o.id, v.id as version_id, v.title, v.state as version_state, v.opportunity_type, v.submitted_at, cardinality(v.warnings) as warnings,
                o.state, o.live_version_id is not null as live, coalesce(o.expires_at <= now(), false) as expired, o.expires_at, o.featured,
                c.name as company_name, reports.open as open_reports
         from public.opportunities o
         join public.companies c on c.id = o.company_id
         join lateral (
           select latest.* from public.opportunity_versions latest
           where latest.opportunity_id = o.id and latest.submitted_at is not null and latest.state not in ('draft', 'superseded')
           order by latest.version_number desc limit 1
         ) v on true
         cross join lateral (
           select count(*)::int as open from public.opportunity_reports r where r.opportunity_id = o.id and r.status = 'open'
         ) reports
         where ${where}
         order by ${filter === 'waiting' ? 'v.submitted_at asc' : 'v.submitted_at desc'}, o.id
         limit $1 offset $2`,
        [page.limit, page.offset],
      )
      return rows.map((row) => ({
        opportunityId: String(row.id), versionId: String(row.version_id), title: String(row.title), companyName: String(row.company_name),
        opportunityType: row.opportunity_type as OpportunityType,
        status: listingStatus({ state: String(row.state), live: row.live === true, expired: row.expired === true, latestVersionState: String(row.version_state) }),
        isEdit: row.live === true && row.version_state === 'submitted',
        submittedAt: iso(row.submitted_at), expiresAt: iso(row.expires_at), featured: row.featured === true,
        warnings: Number(row.warnings ?? 0), openReports: Number(row.open_reports ?? 0),
      }))
    },

    async get(actorId: string, opportunityId: string): Promise<ReviewListing | null> {
      await assertReviewer(read, actorId)
      const listing = await readManagedListing(read, opportunityId)
      if (!listing) return null
      // The version the reviewer reads: what was sent, not a draft the business is still writing.
      const version = (listing.working?.state === 'submitted' ? listing.working : null) ?? listing.live ?? listing.rejected ?? listing.working
      const [[company], reports, [contact]] = await Promise.all([
        read(
          `select c.id, c.slug, c.name, c.is_verified, c.closed_at is not null as closed, sender.full_name as submitted_by_name
           from public.companies c
           left join public.opportunity_versions v on v.id = $2
           left join public.profiles sender on sender.id = v.submitted_by
           where c.id = $1`,
          [listing.companyId, version?.id ?? null],
        ),
        read(
          `select r.id, r.reason, r.details, r.created_at, p.full_name from public.opportunity_reports r
           join public.profiles p on p.id = r.reporter_profile_id
           where r.opportunity_id = $1 and r.status = 'open' order by r.created_at, r.id limit 100`,
          [opportunityId],
        ),
        read(
          `select p.full_name, p.slug, p.headline,
                  (select cm.role::text from public.company_members cm
                   where cm.company_id = $2 and cm.user_id = p.id and ${activeMemberSql('p.id', '$2::uuid')}) as role
           from public.profiles p where p.id = $1`,
          [version?.content.contactProfileId ?? null, listing.companyId],
        ),
      ])
      if (!company) return null
      return {
        listing,
        company: { id: String(company.id), slug: String(company.slug), name: String(company.name), verified: company.is_verified === true, closed: company.closed === true },
        submittedByName: typeof company.submitted_by_name === 'string' ? company.submitted_by_name : null,
        contact: contact ? {
          name: String(contact.full_name ?? 'Sea N Shore member'), slug: typeof contact.slug === 'string' ? contact.slug : null,
          headline: typeof contact.headline === 'string' ? contact.headline : null, role: typeof contact.role === 'string' ? contact.role : null,
        } : null,
        reports: reports.map((row) => ({
          id: String(row.id), reason: row.reason as OpportunityReportReason, details: typeof row.details === 'string' ? row.details : null,
          reporterName: String(row.full_name ?? 'Sea N Shore member'), createdAt: iso(row.created_at)!,
        })),
      }
    },

    /**
     * Puts the reviewed version live; the version it replaces is kept but not shown. A first approval, or one of a
     * listing that has expired, starts a period of 3 or 6 months. An edit of a listing that is still running keeps its
     * end date, whatever `termMonths` says. Null: the reviewer's page showed that the end date is kept.
     */
    async approve(actorId: string, opportunityId: string, reviewed: ReviewedVersion, decision: { termMonths: ListingTerm | null; featured: boolean; checks: readonly ReviewCheck[] }): Promise<void> {
      if (!REVIEW_CHECKS.every((check) => decision.checks.includes(check))) refuse('checklist_needed')
      await transaction(async (query) => {
        await assertReviewer(query, actorId)
        const listing = await lockListing(query, opportunityId)
        if (listing.state === 'closed' || listing.state === 'taken_down') refuse('listing_closed')
        if (!listing.ready) refuse('organization_not_ready')
        const version = await submittedVersion(query, opportunityId, reviewed)
        const [contact] = await query(`select ${activeMemberSql('$1::uuid', '$2::uuid')} as member`, [version.contactProfileId, listing.companyId])
        if (contact?.member !== true) refuse('contact_not_member')
        if (listing.liveVersionId) await query(`update public.opportunity_versions set state = 'superseded', updated_at = now() where id = $1`, [listing.liveVersionId])
        await query(
          `update public.opportunity_versions
           set state = 'approved', review_reason = null, reviewed_by = $2, reviewed_at = now(), updated_at = now(),
               checked_registration = true, checked_identity = true, checked_documents = true, checked_not_public_offer = true
           where id = $1`,
          [version.id, actorId],
        )
        // It expired while the reviewer had it open: they have not chosen how long it runs, so they look again.
        const newTerm = listing.running ? null : decision.termMonths ?? refuse('review_changed')
        // An edit keeps the listing's place in "newest" too; a listing that had expired counts as new again.
        await query(
          `update public.opportunities
           set live_version_id = $2, featured = $4, updated_at = now(), term_months = coalesce($3::int, term_months),
               published_at = case when $3::int is null then published_at else now() end,
               expires_at = case when $3::int is null then expires_at else now() + make_interval(months => $3::int) end
           where id = $1`,
          [opportunityId, version.id, newTerm, decision.featured],
        )
        await audit(query, actorId, listing, 'opportunity.approved', { version: version.number, ...(newTerm ? { termMonths: newTerm } : { endDateKept: true }), featured: decision.featured, checks: [...REVIEW_CHECKS] })
        await notifyManagers(query, listing, 'opportunity_listing_approved', version.title, `${version.id}:${reviewed.submittedAt}`)
      })
    },

    requestChanges: (actorId: string, opportunityId: string, reviewed: ReviewedVersion, reason: string) => refuseVersion(actorId, opportunityId, reviewed, 'changes_requested', reason),
    reject: (actorId: string, opportunityId: string, reviewed: ReviewedVersion, reason: string) => refuseVersion(actorId, opportunityId, reviewed, 'rejected', reason),

    /** At any time, for good, with a reason the business reads. Open reports about it are settled with it. */
    async takeDown(actorId: string, opportunityId: string, reason: string): Promise<void> {
      await transaction(async (query) => {
        await assertReviewer(query, actorId)
        const listing = await lockListing(query, opportunityId)
        if (listing.state === 'taken_down') return
        await query(
          `update public.opportunities set state = 'taken_down', featured = false, taken_down_at = now(), taken_down_by = $2, taken_down_reason = $3, closed_at = null, updated_at = now() where id = $1`,
          [opportunityId, actorId, reason],
        )
        await query(`update public.opportunity_reports set status = 'resolved', resolved_by = $2, resolved_at = now() where opportunity_id = $1 and status = 'open'`, [opportunityId, actorId])
        const [version] = await query(`select title from public.opportunity_versions where opportunity_id = $1 order by version_number desc limit 1`, [opportunityId])
        await audit(query, actorId, listing, 'opportunity.taken_down', { reason })
        await notifyManagers(query, listing, 'opportunity_listing_taken_down', String(version?.title ?? ''), opportunityId)
      })
    },

    async setFeatured(actorId: string, opportunityId: string, featured: boolean): Promise<void> {
      await transaction(async (query) => {
        await assertReviewer(query, actorId)
        const listing = await lockListing(query, opportunityId)
        if (!listing.liveVersionId || listing.state === 'closed' || listing.state === 'taken_down') refuse('listing_closed')
        await query(`update public.opportunities set featured = $2, updated_at = now() where id = $1`, [opportunityId, featured])
        await audit(query, actorId, listing, featured ? 'opportunity.featured' : 'opportunity.unfeatured', {})
      })
    },

    async resolveReports(actorId: string, opportunityId: string): Promise<void> {
      await transaction(async (query) => {
        await assertReviewer(query, actorId)
        const listing = await lockListing(query, opportunityId)
        const rows = await query(
          `update public.opportunity_reports set status = 'resolved', resolved_by = $2, resolved_at = now() where opportunity_id = $1 and status = 'open' returning id`,
          [opportunityId, actorId],
        )
        if (rows.length) await audit(query, actorId, listing, 'opportunity.reports_resolved', { reports: rows.length })
      })
    },
  }
}

export const reviewRepository = createReviewRepository()
