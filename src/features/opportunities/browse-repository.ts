import { iso, money, runtimeQuery, runtimeTransaction, type RepositoryInput } from './db'
import { refuse } from './errors'
import { LIMITS, type InterestStatus, type OpportunityReportReason, type OpportunityType } from './options'
import { activeMemberSql, PUBLIC_CONTENT_COLUMNS, publicContentFromRow, visibleListingSql } from './sql'
import type { OpportunityCard, OpportunityDetail } from './types'

/**
 * What a member may read. The caller checks the member first (memberCanBrowse, memberCanApply); every query here also checks that the
 * listing is live and not hidden by a block. The registration numbers are never selected.
 */

export type BrowseFilters = { type?: OpportunityType | null; sector?: string | null; city?: string | null; money?: number | null }

const LIVE_FROM = `public.opportunities o
  join public.opportunity_versions v on v.id = o.live_version_id
  join public.companies c on c.id = o.company_id`

export function createBrowseRepository(input: RepositoryInput = {}) {
  const read = input.query ?? runtimeQuery
  const transaction = input.transaction ?? runtimeTransaction

  return {
    /** Featured first, then newest. */
    async list(viewerId: string, filters: BrowseFilters, page: { limit: number; offset: number }): Promise<OpportunityCard[]> {
      const rows = await read(
        `select o.id, o.slug, o.featured, v.title, v.summary, v.sector, v.opportunity_type, v.regions,
                v.joining_fee_from, v.joining_fee_to, v.setup_cost_from, v.setup_cost_to, c.id as company_id, c.name as company_name, c.logo_path
         from ${LIVE_FROM}
         where ${visibleListingSql('$1::uuid')}
           and ($2::text is null or v.opportunity_type = $2)
           and ($3::text is null or v.sector = $3)
           and ($4::text is null or exists (select 1 from unnest(v.regions) region where lower(region) = lower($4)))
           and ($5::bigint is null or (
             num_nonnulls(v.joining_fee_from, v.joining_fee_to, v.setup_cost_from, v.setup_cost_to) > 0
             and coalesce(v.joining_fee_from, v.joining_fee_to, 0) + coalesce(v.setup_cost_from, v.setup_cost_to, 0) <= $5
           ))
         order by o.featured desc, o.published_at desc, o.id desc
         limit $6 offset $7`,
        [viewerId, filters.type ?? null, filters.sector ?? null, filters.city ?? null, filters.money ?? null, page.limit, page.offset],
      )
      return rows.map((row) => ({
        id: String(row.id), slug: String(row.slug), title: String(row.title), summary: String(row.summary), sector: String(row.sector),
        opportunityType: row.opportunity_type as OpportunityType, regions: Array.isArray(row.regions) ? row.regions.map(String) : [],
        company: { id: String(row.company_id), name: String(row.company_name), logoPath: typeof row.logo_path === 'string' ? row.logo_path : null }, featured: row.featured === true,
        joiningFeeFrom: money(row.joining_fee_from), joiningFeeTo: money(row.joining_fee_to), setupCostFrom: money(row.setup_cost_from), setupCostTo: money(row.setup_cost_to),
      }))
    },

    /** The sectors and cities of the listings this member can see, for the filters. */
    async filterOptions(viewerId: string): Promise<{ sectors: string[]; cities: string[] }> {
      const rows = await read(
        `select 'sector' as kind, v.sector as value from ${LIVE_FROM} where ${visibleListingSql('$1::uuid')} group by v.sector
         union all
         select 'city', min(region) from ${LIVE_FROM} cross join lateral unnest(v.regions) region where ${visibleListingSql('$1::uuid')} group by lower(region)
         order by 1, 2 limit 500`,
        [viewerId],
      )
      const values = (kind: string) => rows.filter((row) => row.kind === kind).map((row) => String(row.value))
      return { sectors: values('sector'), cities: values('city') }
    },

    /** Without `canApply` the documents are only counted, never named (the listing's own managers still see them). */
    async getBySlug(viewerId: string, slug: string, viewer: { canApply: boolean } = { canApply: false }): Promise<OpportunityDetail | null> {
      const [row] = await read(
        `select o.id, o.slug, o.featured, ${PUBLIC_CONTENT_COLUMNS.map((column) => `v.${column}`).join(', ')}, v.id as version_id,
                c.id as company_id, c.slug as company_slug, c.name as company_name, c.logo_path,
                p.full_name as contact_name, p.slug as contact_slug, p.headline as contact_headline, p.avatar_path as contact_avatar,
                ${activeMemberSql('$1::uuid', 'c.id')} as own_organization, ${activeMemberSql('$1::uuid', 'c.id', true)} as manages,
                (select max(i.decided_at) + make_interval(days => $3::int) from public.opportunity_interests i
                 where i.opportunity_id = o.id and i.member_profile_id = $1 and i.status = 'declined'
                   and i.decided_at > now() - make_interval(days => $3::int)) as ask_again_after,
                mine.id as interest_id, mine.status as interest_status, mine.conversation_id,
                exists (select 1 from public.opportunity_reports r where r.opportunity_id = o.id and r.reporter_profile_id = $1 and r.status = 'open') as reported
         from ${LIVE_FROM}
         join public.profiles p on p.id = v.contact_profile_id
         left join lateral (
           select i.id, i.status, i.conversation_id from public.opportunity_interests i
           where i.opportunity_id = o.id and i.member_profile_id = $1 and i.status in ('waiting', 'accepted') limit 1
         ) mine on true
         where o.slug = $2 and ${visibleListingSql('$1::uuid')}`,
        [viewerId, slug, LIMITS.askAgainDays],
      )
      if (!row) return null
      const documents = await read(
        `select id, file_name, size_bytes from public.opportunity_documents where version_id = $1 and show_to_members order by position`,
        [row.version_id],
      )
      return {
        ...publicContentFromRow(row),
        id: String(row.id), slug: String(row.slug), featured: row.featured === true,
        company: { id: String(row.company_id), slug: String(row.company_slug), name: String(row.company_name), logoPath: typeof row.logo_path === 'string' ? row.logo_path : null },
        contact: {
          name: String(row.contact_name ?? 'Sea N Shore member'), slug: typeof row.contact_slug === 'string' ? row.contact_slug : null,
          headline: typeof row.contact_headline === 'string' ? row.contact_headline : null, avatarPath: typeof row.contact_avatar === 'string' ? row.contact_avatar : null,
        },
        documentCount: documents.length,
        documents: (viewer.canApply || row.manages === true ? documents : []).map((entry) => ({ id: String(entry.id), fileName: String(entry.file_name), sizeBytes: Number(entry.size_bytes) })),
        ownOrganization: row.own_organization === true,
        interest: row.interest_id ? { id: String(row.interest_id), status: row.interest_status as InterestStatus, conversationId: row.conversation_id ? String(row.conversation_id) : null } : null,
        askAgainAfter: iso(row.ask_again_after),
        reported: row.reported === true,
      }
    },

    /** One view per member, never the organization's own people. */
    async recordView(viewerId: string, opportunityId: string): Promise<void> {
      await read(
        `insert into public.opportunity_views (opportunity_id, viewer_profile_id)
         select o.id, $1::uuid from public.opportunities o
         where o.id = $2 and not exists (select 1 from public.company_members cm where cm.company_id = o.company_id and cm.user_id = $1::uuid and cm.approved_at is not null)
         on conflict do nothing`,
        [viewerId, opportunityId],
      )
    },

    /**
     * Where a document's file is, for someone who may read it: a platform administrator (the only one who opens a
     * registration certificate), an owner or administrator of its organization, or (canApply) a member who can see the listing, for a "show to members" document of its
     * approved version. Null for anyone else, whatever the reason.
     */
    async documentForViewer(viewerId: string, documentId: string, viewer: { canApply: boolean; administrator: boolean }): Promise<{ storagePath: string; fileName: string } | null> {
      const [row] = await read(
        `select d.storage_path, d.file_name from public.opportunity_documents d
         join public.opportunity_versions v on v.id = d.version_id
         join public.opportunities o on o.id = v.opportunity_id
         join public.companies c on c.id = o.company_id
         where d.id = $2 and (
           $4::boolean
           or (d.kind = 'document' and c.closed_at is null and ${activeMemberSql('$1::uuid', 'c.id', true)})
           or ($3::boolean and d.kind = 'document' and d.show_to_members and o.live_version_id = v.id and ${visibleListingSql('$1::uuid')})
         )`,
        [viewerId, documentId, viewer.canApply, viewer.administrator],
      )
      return row ? { storagePath: String(row.storage_path), fileName: String(row.file_name) } : null
    },

    async report(viewerId: string, inputReport: { opportunityId: string; reason: OpportunityReportReason; details: string | null }): Promise<void> {
      await transaction(async (query) => {
        const [visible] = await query(`select o.id from ${LIVE_FROM} where o.id = $2 and ${visibleListingSql('$1::uuid')}`, [viewerId, inputReport.opportunityId])
        if (!visible) refuse('not_found')
        const rows = await query(
          `insert into public.opportunity_reports (opportunity_id, reporter_profile_id, reason, details) values ($1, $2, $3, $4)
           on conflict (opportunity_id, reporter_profile_id) where status = 'open' do nothing returning id`,
          [inputReport.opportunityId, viewerId, inputReport.reason, inputReport.details],
        )
        if (!rows.length) refuse('already_reported')
      })
    },
  }
}

export type BrowseRepository = ReturnType<typeof createBrowseRepository>
export const browseRepository = createBrowseRepository()
