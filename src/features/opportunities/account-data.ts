import type { Query } from './db'

/**
 * What deleting or exporting an account does with this section's rows (migration 0129). Each function looks for the
 * tables first, so both keep working on a database where the migration has not run.
 */
async function hasTables(query: Query) {
  const rows = await query(`select to_regclass('public.opportunity_reports') is not null as present`)
  return rows[0]?.present === true
}

/** For the delete-account screen: the member's own requests, and the listings of organizations they manage. */
export async function countOpportunityData(query: Query, profileId: string, companyIds: readonly string[]): Promise<{ requests: number; listings: Map<string, number> }> {
  if (!await hasTables(query)) return { requests: 0, listings: new Map() }
  const [requests] = await query(`select count(*)::int as count from public.opportunity_interests where member_profile_id = $1`, [profileId])
  const listings = companyIds.length
    ? await query(`select company_id, count(*)::int as count from public.opportunities where company_id = any($1::uuid[]) group by company_id`, [companyIds])
    : []
  return { requests: Number(requests?.count ?? 0), listings: new Map(listings.map((row) => [String(row.company_id), Number(row.count)])) }
}

/**
 * Inside the account deletion. The profile row is kept, without its details, so nothing cascades from it: the
 * member's requests, reports and views go here. Listings of an organization left without a manager go too, like its
 * jobs; other organizations keep theirs, without this person's name (a listing without its contact person is hidden
 * until the organization names another one). Returns the private files nothing uses any more.
 */
export async function deleteOpportunityData(query: Query, profileId: string, strippedCompanyIds: readonly string[]): Promise<string[]> {
  if (!await hasTables(query)) return []
  let files: string[] = []
  if (strippedCompanyIds.length) {
    const rows = await query(
      `select distinct d.storage_path from public.opportunity_documents d
       join public.opportunity_versions v on v.id = d.version_id
       join public.opportunities o on o.id = v.opportunity_id
       where o.company_id = any($1::uuid[])`,
      [strippedCompanyIds],
    )
    files = rows.map((row) => String(row.storage_path))
    await query(`delete from public.opportunities where company_id = any($1::uuid[])`, [strippedCompanyIds])
  }
  await query(`delete from public.opportunity_conversations where member_profile_id = $1 or business_profile_id = $1`, [profileId])
  await query(`delete from public.opportunity_interests where member_profile_id = $1`, [profileId])
  await query(`delete from public.opportunity_reports where reporter_profile_id = $1`, [profileId])
  await query(`delete from public.opportunity_views where viewer_profile_id = $1`, [profileId])
  await query(`update public.opportunity_interests set decided_by = null where decided_by = $1`, [profileId])
  await query(`update public.opportunity_reports set resolved_by = null where resolved_by = $1`, [profileId])
  await query(`update public.opportunity_documents set uploaded_by = null where uploaded_by = $1`, [profileId])
  await query(
    `update public.opportunities
     set created_by = nullif(created_by, $1::uuid), taken_down_by = nullif(taken_down_by, $1::uuid)
     where created_by = $1 or taken_down_by = $1`,
    [profileId],
  )
  await query(
    `update public.opportunity_versions
     set contact_profile_id = nullif(contact_profile_id, $1::uuid), created_by = nullif(created_by, $1::uuid),
         submitted_by = nullif(submitted_by, $1::uuid), reviewed_by = nullif(reviewed_by, $1::uuid)
     where contact_profile_id = $1 or created_by = $1 or submitted_by = $1 or reviewed_by = $1`,
    [profileId],
  )
  return files
}

/**
 * For "Download my data": the member's own requests (with the notice they accepted), reports and viewed listings, and
 * the listing texts they wrote. Not the organization's registration numbers, nor who reviewed or answered.
 */
export async function exportOpportunityData(query: Query, profileId: string): Promise<Record<string, unknown>> {
  if (!await hasTables(query)) return {}
  const [row] = await query(
    `select jsonb_build_object(
       'opportunityRequests', coalesce((
         select jsonb_agg(to_jsonb(i) - 'decided_by' order by i.created_at) from public.opportunity_interests i where i.member_profile_id = $1), '[]'::jsonb),
       'opportunityReports', coalesce((
         select jsonb_agg(to_jsonb(r) - 'resolved_by' order by r.created_at) from public.opportunity_reports r where r.reporter_profile_id = $1), '[]'::jsonb),
       'opportunityViews', coalesce((
         select jsonb_agg(to_jsonb(w)) from public.opportunity_views w where w.viewer_profile_id = $1), '[]'::jsonb),
       'opportunityListingsWritten', coalesce((
         select jsonb_agg(to_jsonb(v) - '{cin,llpin,gstin,registration_type,registration_number,warnings,reviewed_by,submitted_by,contact_profile_id,checked_registration,checked_identity,checked_documents,checked_not_public_offer}'::text[] order by v.created_at)
         from public.opportunity_versions v where v.created_by = $1), '[]'::jsonb)
     ) as data`,
    [profileId],
  )
  const data = typeof row?.data === 'string' ? JSON.parse(row.data) as unknown : row?.data
  return data && typeof data === 'object' ? data as Record<string, unknown> : {}
}
