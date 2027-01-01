import { organizationOpenSql } from '@/features/organizations/organization-closure'
import type { OpportunityType } from './options'
import type { Registration } from './registration'
import type { ListingContent } from './schemas'
import { money, type Query } from './db'
import { refuse } from './errors'

/** Shared SQL of the opportunities repositories. Aliases: o opportunities, v opportunity_versions, c companies. */

const MANAGER_ROLES = `('owner', 'administrator')`

/** The organization may have live listings: verified, claimed and open. */
export function organizationReadySql(alias: string) {
  return `(${alias}.is_verified = true and coalesce(${alias}.claim_status, 'claimed') <> 'unclaimed' and ${organizationOpenSql(alias)})`
}

/** `profile` (an SQL expression) is an active account and an approved member of company `company`. */
export function activeMemberSql(profile: string, company: string, managersOnly = false) {
  return `exists (
    select 1 from public.company_members active_member
    join public.profiles active_profile on active_profile.id = active_member.user_id
    where active_member.company_id = ${company} and active_member.user_id = ${profile}
      and active_member.approved_at is not null and active_profile.account_status::text = 'active'
      ${managersOnly ? `and active_member.role::text in ${MANAGER_ROLES}` : ''}
  )`
}

export function blockedPairSql(left: string, right: string) {
  return `exists (
    select 1 from public.user_blocks pair_block
    where (pair_block.blocker_id = ${left} and pair_block.blocked_id = ${right})
       or (pair_block.blocker_id = ${right} and pair_block.blocked_id = ${left})
  )`
}

/**
 * A block, either way, between the viewer and anyone who answers for the listing (its contact person, or an owner or
 * administrator of the organization) hides the listing from the viewer.
 */
function blockedFromListingSql(viewer: string) {
  return `exists (
    select 1 from public.user_blocks listing_block
    where (listing_block.blocker_id = ${viewer} or listing_block.blocked_id = ${viewer})
      and (case when listing_block.blocker_id = ${viewer} then listing_block.blocked_id else listing_block.blocker_id end) in (
        select v.contact_profile_id
        union all
        select answering.user_id from public.company_members answering
        where answering.company_id = c.id and answering.approved_at is not null and answering.role::text in ${MANAGER_ROLES}
      )
  )`
}

/**
 * The approved version of a listing members may see now. It expires by date here: no job changes it. Used with
 * `opportunities o join opportunity_versions v on v.id = o.live_version_id join companies c on c.id = o.company_id`.
 */
export function visibleListingSql(viewer: string) {
  return `(o.state = 'open' and o.expires_at > now() and ${organizationReadySql('c')}
    and ${activeMemberSql('v.contact_profile_id', 'c.id')}
    and not ${blockedFromListingSql(viewer)})`
}

/** An owner or administrator of the listing's organization, or the contact person of its approved version. */
export function answersForListingSql(actor: string) {
  return `(${activeMemberSql(actor, 'o.company_id', true)}
    or exists (
      select 1 from public.opportunity_versions contact_version
      where contact_version.id = o.live_version_id and contact_version.contact_profile_id = ${actor}
        and ${activeMemberSql(actor, 'o.company_id')}
    ))`
}

/** Refuses unless the actor is an active owner or administrator of the open, verified organization. */
export async function assertListingManager(query: Query, actorId: string, companyId: string) {
  const rows = await query(
    `select ${activeMemberSql('$1::uuid', 'c.id', true)} and ${organizationReadySql('c')} as allowed
     from public.companies c where c.id = $2`,
    [actorId, companyId],
  )
  if (rows[0]?.allowed !== true) refuse('not_allowed')
}

const CONTENT_COLUMNS: Array<[keyof ListingContent, string]> = [
  ['opportunityType', 'opportunity_type'],
  ['title', 'title'],
  ['summary', 'summary'],
  ['sector', 'sector'],
  ['regions', 'regions'],
  ['contactProfileId', 'contact_profile_id'],
  ['trackRecord', 'track_record'],
  ['partnerGets', 'partner_gets'],
  ['joiningFeeFrom', 'joining_fee_from'],
  ['joiningFeeTo', 'joining_fee_to'],
  ['setupCostFrom', 'setup_cost_from'],
  ['setupCostTo', 'setup_cost_to'],
  ['yearlyCostFrom', 'yearly_cost_from'],
  ['yearlyCostTo', 'yearly_cost_to'],
  ['moneyNote', 'money_note'],
  ['earningsModel', 'earnings_model'],
  ['launchSteps', 'launch_steps'],
  ['cin', 'cin'],
  ['gstin', 'gstin'],
  ['notAnOfferConfirmed', 'not_an_offer_confirmed'],
]
const CONTENT_COLUMN_NAMES = CONTENT_COLUMNS.map(([, column]) => column)
/** The columns of migration 0131. The code runs before it too. */
const REGISTRATION_COLUMNS: Array<[keyof ListingContent, string]> = [
  ['llpin', 'llpin'],
  ['registrationType', 'registration_type'],
  ['registrationNumber', 'registration_number'],
]

/** A version's fields for contentFromRow. Read through the row, a column that is not there yet is simply empty. */
export function contentSelectSql(alias: string): string {
  return [
    ...CONTENT_COLUMN_NAMES.map((column) => `${alias}.${column}`),
    ...REGISTRATION_COLUMNS.map(([, column]) => `to_jsonb(${alias}) ->> '${column}' as ${column}`),
  ].join(', ')
}

/** Has migration 0131 run? It runs in one transaction, so one column stands for all three. */
export async function hasRegistrationColumns(query: Query): Promise<boolean> {
  const rows = await query(
    `select 1 from pg_attribute where attrelid = to_regclass('public.opportunity_versions') and attname = 'registration_number' and not attisdropped`,
  )
  return rows.length > 0
}

/** The columns and values to store. Before migration 0131 only the first ones: another registration is refused. */
export async function contentToStore(query: Query, content: ListingContent): Promise<{ columns: string[]; values: unknown[] }> {
  const ready = await hasRegistrationColumns(query)
  if (!ready && REGISTRATION_COLUMNS.some(([key]) => content[key] !== null)) refuse('registration_later')
  const columns = ready ? [...CONTENT_COLUMNS, ...REGISTRATION_COLUMNS] : CONTENT_COLUMNS
  return { columns: columns.map(([, column]) => column), values: columns.map(([key]) => content[key]) }
}

type Row = Record<string, unknown>
const list = (value: unknown) => Array.isArray(value) ? value.map(String) : []

/** A version's fields, registration numbers included: for its organization's managers and reviewers only. */
export function contentFromRow(row: Row): ListingContent {
  return {
    ...publicContentFromRow(row),
    contactProfileId: typeof row.contact_profile_id === 'string' ? row.contact_profile_id : null,
    cin: typeof row.cin === 'string' ? row.cin : null,
    llpin: typeof row.llpin === 'string' ? row.llpin : null,
    gstin: typeof row.gstin === 'string' ? row.gstin : null,
    registrationType: typeof row.registration_type === 'string' ? row.registration_type : null,
    registrationNumber: typeof row.registration_number === 'string' ? row.registration_number : null,
    notAnOfferConfirmed: row.not_an_offer_confirmed === true,
  }
}

export type PublicListingContent = Omit<ListingContent, 'contactProfileId' | keyof Registration | 'notAnOfferConfirmed'>

/** What members see. The columns it reads never include the registration numbers. */
export function publicContentFromRow(row: Row): PublicListingContent {
  return {
    opportunityType: row.opportunity_type as OpportunityType,
    title: String(row.title ?? ''),
    summary: String(row.summary ?? ''),
    sector: String(row.sector ?? '') as ListingContent['sector'],
    regions: list(row.regions),
    trackRecord: String(row.track_record ?? ''),
    partnerGets: String(row.partner_gets ?? ''),
    joiningFeeFrom: money(row.joining_fee_from),
    joiningFeeTo: money(row.joining_fee_to),
    setupCostFrom: money(row.setup_cost_from),
    setupCostTo: money(row.setup_cost_to),
    yearlyCostFrom: money(row.yearly_cost_from),
    yearlyCostTo: money(row.yearly_cost_to),
    moneyNote: String(row.money_note ?? ''),
    earningsModel: String(row.earnings_model ?? ''),
    launchSteps: String(row.launch_steps ?? ''),
  }
}
export const PUBLIC_CONTENT_COLUMNS = CONTENT_COLUMN_NAMES.filter((column) => !['contact_profile_id', 'cin', 'gstin', 'not_an_offer_confirmed'].includes(column))
