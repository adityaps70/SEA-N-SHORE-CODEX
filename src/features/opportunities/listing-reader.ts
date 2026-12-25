import type { ListingStatus, ListingTerm } from './options'
import { iso, type Query } from './db'
import { activeMemberSql, CONTENT_COLUMN_NAMES, contentFromRow } from './sql'
import type { ListingCertificate, ListingDocument, ListingVersion, ManagedListing, VersionState } from './types'

type Row = Record<string, unknown>

/** One status for people to read, from the listing's state, its date and its versions. */
export function listingStatus(input: { state: string; live: boolean; expired: boolean; latestVersionState: string | null }): ListingStatus {
  if (input.state === 'taken_down' || input.state === 'closed') return input.state
  if (input.live) {
    if (input.state === 'paused') return 'paused'
    return input.expired ? 'expired' : 'approved'
  }
  const state = input.latestVersionState
  return state === 'submitted' || state === 'changes_requested' || state === 'rejected' ? state : 'draft'
}

function versionFrom(row: Row, documents: ListingDocument[], certificate: ListingCertificate | null): ListingVersion {
  return {
    id: String(row.id),
    number: Number(row.version_number),
    state: row.state as VersionState,
    content: contentFromRow(row),
    contactName: typeof row.contact_name === 'string' ? row.contact_name : null,
    documents,
    certificate,
    submittedAt: iso(row.submitted_at),
    reviewedAt: iso(row.reviewed_at),
    reviewReason: typeof row.review_reason === 'string' ? row.review_reason : null,
    warnings: Array.isArray(row.warnings) ? row.warnings.map(String) : [],
  }
}

/**
 * A listing with its versions, registration numbers and every document: only for its organization's owners and
 * administrators and for platform administrators. The caller checks who is asking.
 */
export async function readManagedListing(query: Query, opportunityId: string): Promise<ManagedListing | null> {
  const [listing] = await query(
    `select o.id, o.company_id, o.slug, o.state, o.live_version_id, o.featured, o.term_months, o.published_at, o.expires_at,
            o.taken_down_reason, coalesce(o.expires_at <= now(), false) as expired,
            (o.live_version_id is not null and not ${activeMemberSql('live.contact_profile_id', 'o.company_id')}) as hidden_contact
     from public.opportunities o
     left join public.opportunity_versions live on live.id = o.live_version_id
     where o.id = $1`,
    [opportunityId],
  )
  if (!listing) return null
  const versions = await query(
    `select v.id, v.version_number, v.state, v.submitted_at, v.reviewed_at, v.review_reason, v.warnings, p.full_name as contact_name,
            ${CONTENT_COLUMN_NAMES.map((column) => `v.${column}`).join(', ')}
     from public.opportunity_versions v
     left join public.profiles p on p.id = v.contact_profile_id
     where v.opportunity_id = $1 and v.state <> 'superseded'
     order by v.version_number desc`,
    [opportunityId],
  )
  const documentRows = versions.length
    ? await query(
      `select id, version_id, kind, file_name, size_bytes, show_to_members from public.opportunity_documents
       where version_id = any($1::uuid[]) order by version_id, position`,
      [versions.map((row) => row.id)],
    )
    : []
  const file = (entry: Row) => ({ id: String(entry.id), fileName: String(entry.file_name), sizeBytes: Number(entry.size_bytes) })
  const toVersion = (row: Row | undefined) => {
    if (!row) return null
    const files = documentRows.filter((entry) => entry.version_id === row.id)
    const certificate = files.find((entry) => entry.kind === 'certificate')
    return versionFrom(
      row,
      files.filter((entry) => entry.kind === 'document').map((entry) => ({ ...file(entry), showToMembers: entry.show_to_members === true })),
      certificate ? file(certificate) : null,
    )
  }
  const latest = versions[0]
  const live = listing.live_version_id ? versions.find((row) => row.id === listing.live_version_id) : undefined
  return {
    id: String(listing.id),
    companyId: String(listing.company_id),
    slug: String(listing.slug),
    status: listingStatus({ state: String(listing.state), live: Boolean(live), expired: listing.expired === true, latestVersionState: latest ? String(latest.state) : null }),
    featured: listing.featured === true,
    termMonths: listing.term_months === null ? null : Number(listing.term_months) as ListingTerm,
    publishedAt: iso(listing.published_at),
    expiresAt: iso(listing.expires_at),
    running: Boolean(live) && listing.expired !== true,
    takenDownReason: typeof listing.taken_down_reason === 'string' ? listing.taken_down_reason : null,
    hiddenContact: listing.hidden_contact === true,
    working: toVersion(versions.find((row) => ['draft', 'submitted', 'changes_requested'].includes(String(row.state)))),
    live: toVersion(live),
    rejected: latest?.state === 'rejected' ? toVersion(latest) : null,
  }
}
