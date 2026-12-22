import type { QueryResultRow } from 'pg'
import { LIVE_JOB_SQL } from '@/features/jobs/repository'
import { memberCountryCtes, memberCountryValues } from '@/features/countries/member-country-sql'
import { CountrySchemaMissingError, countrySchemaReady } from '@/features/countries/country-schema'
import { isTestAccountProfileSql, TestAccountFlagMissingError, testAccountFlagReady } from '@/features/profiles/test-account-flag'
import { queueOrganizationReviewNotice } from '@/features/organizations/organization-review-notice'
import { eventCountrySql, reportTargetCountrySql } from '@/features/country-admins/item-country-sql'
import { resolveSectionScope, scopeCoversCountry, SectionForbiddenError, type SectionScope } from '@/features/country-admins/scope'
import { actorRoleFor, recordAdminAudit } from './admin-audit'
import { resolveAllPostsScope } from './all-posts/access'
import type { CountryAdminSection } from '@/features/country-admins/sections'
import { query as databaseQuery, withTransaction as databaseTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { liveCashfreeCheckoutSql } from '@/features/billing/live-checkout-sql'
import { organizationClosureFromRow, type OrganizationClosure } from '@/features/organizations/organization-closure'
import { REPORT_REASON_LABELS, URGENT_REPORT_REASONS, type ModerationAction, type ModerationReportStatus, type ModerationTargetType } from '@/features/moderation/types'
import {
  activeAuthorityCountSql,
  decideAccessRequestWithQuery,
  needsPlatformSql,
  organizationSuspendedSql,
} from '@/features/organizations/access-request-repository'
import { platformFallbackReason, type PlatformFallbackReason } from '@/features/organizations/access-request-policy'
import { displayOrganizationType, resolveOrganizationType, type OrganizationTypeCode } from '@/features/organizations/organization-types'
import { parseOrganizationDetails } from '@/features/organizations/schemas'
import type { OrganizationDetails } from '@/features/organizations/types'

export const ADMIN_ORGANIZATION_STATUSES = ['pending', 'changes_requested', 'approved', 'rejected', 'suspended'] as const
export type AdminOrganizationStatus = (typeof ADMIN_ORGANIZATION_STATUSES)[number]
export type AdminOrganizationDecision = Exclude<AdminOrganizationStatus, 'pending'>

export const ADMIN_COMPANY_ACCESS_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const
export type AdminCompanyAccessStatus = (typeof ADMIN_COMPANY_ACCESS_STATUSES)[number]
export type AdminCompanyAccessDecision = Extract<AdminCompanyAccessStatus, 'approved' | 'rejected'>

/**
 * Admin queue views. Organizations decide their own requests; Sea N Shore acts
 * only on the "needs_platform" view (no active owner/admin, waiting 7+ days, or
 * escalated by the requester). Everything else is read-only oversight.
 */
export const ADMIN_COMPANY_ACCESS_FILTERS = ['needs_platform', 'with_organization', 'approved', 'rejected', 'cancelled'] as const
export type AdminCompanyAccessFilter = (typeof ADMIN_COMPANY_ACCESS_FILTERS)[number]

type AdminCompanyAccessRole = 'member' | 'recruiter' | 'administrator' | 'lms_manager' | 'event_manager' | 'content_manager' | 'analyst'

export type AdminCompanyAccessRequest = {
  id: string
  status: AdminCompanyAccessStatus
  requestedRole: AdminCompanyAccessRole
  grantedRole: AdminCompanyAccessRole | null
  requestType: 'join_company' | 'recruiter_access' | 'role_access'
  message: string | null
  requestedAt: string
  reviewedAt: string | null
  reviewerNote: string | null
  reviewer: { id: string; fullName: string } | null
  decidedVia: 'organization' | 'platform' | null
  escalatedAt: string | null
  escalationNote: string | null
  /** Set when Sea N Shore may act on this pending request; null means read-only. */
  fallbackReason: PlatformFallbackReason | null
  activeAuthorityCount: number
  company: {
    id: string
    name: string
    slug: string
    verified: boolean
    suspended: boolean
  }
  requester: {
    id: string
    fullName: string
    slug: string | null
    headline: string | null
  }
}

export type AdminDashboardMetrics = {
  pendingOrganizations: number
  changesRequested: number
  approvedOrganizations: number
  suspendedOrganizations: number
  pendingAccessRequests: number
  openReports: number
  reviewingReports: number
  highPriorityReports: number
  reportsLast24h: number
  activePosts: number
  publishedJobs: number
  publishedEvents: number
}

export type AdminModerationCase = {
  targetType: ModerationTargetType
  targetId: string
  title: string
  excerpt: string | null
  owner: {
    id: string | null
    fullName: string
    slug: string | null
  }
  targetState: string
  reportCount: number
  firstReportedAt: string
  latestReportedAt: string
  reasons: string[]
  latestDetails: string | null
  hasAutomatedFlag: boolean
}

export type AdminModerationFilter = {
  status: ModerationReportStatus
  targetType: ModerationTargetType | 'all'
  limit: number
}

export type AdminAuditTargetType = ModerationTargetType | 'organization_application' | 'all'

export type AdminAuditEvent = {
  id: string
  actor: {
    id: string | null
    fullName: string
    slug: string | null
  }
  action: string
  targetType: string
  targetId: string
  metadata: Record<string, unknown>
  createdAt: string
}

export type AdminAuditFilter = {
  targetType: AdminAuditTargetType
  limit: number
  /** Round GP (Part C): one admin's actions (a country admin's, from Admin › Country admins). */
  actorId?: string | null
  /** Round GP (Part C): actions about one country (the organization's country in the event metadata). */
  country?: string | null
  /** Round GP (Part C): only decisions made by country admins. */
  countryAdminsOnly?: boolean
  /** Round GP Part E: decisions in one admin section (metadata.section). */
  section?: string | null
}

export const ADMIN_USER_STATUSES = ['active', 'restricted', 'suspended', 'deletion_requested'] as const
export type AdminUserStatus = (typeof ADMIN_USER_STATUSES)[number]
export type AdminUserStatusFilter = AdminUserStatus | 'all'

export type AdminUserSummary = {
  id: string
  fullName: string
  slug: string | null
  headline: string | null
  email: string | null
  cognitoSubject: string | null
  status: AdminUserStatus
  isAdministrator: boolean
  createdAt: string
  updatedAt: string
  /** Storage key of the profile photo; the page signs it into a short-lived URL. */
  avatarPath?: string | null
  /** How many Cognito sign-ins (identity_accounts rows) the member has. */
  loginMethods: number
  /** Which kinds of sign-in those are, e.g. ['email', 'google']. */
  loginKinds: AdminSignInKind[]
  /**
   * Test / tutorial account (migration 0125): hidden from people search, suggestions, pickers, the sitemap and member
   * counts. False before 0125 is applied.
   */
  isTestAccount: boolean
}

export const ADMIN_SIGN_IN_KINDS = ['email', 'google', 'phone'] as const
export type AdminSignInKind = (typeof ADMIN_SIGN_IN_KINDS)[number]

/** One Cognito user of a member: the name the Cognito admin API addresses it by. */
export type AdminUserSignIn = {
  username: string
  subject: string
  kind: AdminSignInKind
}

export type AdminUserSearch = {
  query: string
  status: AdminUserStatusFilter
  limit: number
  /** Rows to skip, for paging. */
  offset?: number
  /**
   * Round GP: an ISO country code, or 'unset' for members with no country at all. Matches the member's country as
   * Members by country counts it (their own choice, else an estimate).
   */
  country?: string | null
}

/** Directory filters for the admin Organizations list. */
export const ADMIN_ORGANIZATION_DIRECTORY_FILTERS = ['all', 'pending', 'changes_requested', 'verified', 'rejected', 'suspended', 'unclaimed'] as const
export type AdminOrganizationDirectoryFilter = (typeof ADMIN_ORGANIZATION_DIRECTORY_FILTERS)[number]

export type AdminOrganizationDirectorySearch = {
  query: string
  status: AdminOrganizationDirectoryFilter
  limit: number
  offset?: number
  /** Round GP: an ISO country code, or 'unset' for organizations with no country. */
  country?: string | null
}

export type AdminOrganizationDirectoryStatus =
  | 'verified'
  | 'approved'
  | 'pending'
  | 'changes_requested'
  | 'rejected'
  | 'suspended'
  | 'no_application'

export type AdminOrganizationDirectoryEntry = {
  id: string
  slug: string
  name: string
  logoPath: string | null
  /** Display label for the organization type, or null when none was chosen. */
  type: string | null
  location: string | null
  /** Round GP: ISO country code, or null ("Country not set"). */
  country: string | null
  owner: { id: string; fullName: string; slug: string | null } | null
  memberCount: number
  plan: 'free' | 'organization_pro'
  status: AdminOrganizationDirectoryStatus
  /** The organization's review application, when it has one. */
  applicationId: string | null
  claimStatus: 'claimed' | 'unclaimed'
  createdAt: string
  /** Organization closure (0116): when and why a platform administrator closed it; null while it is open. */
  closure?: OrganizationClosure | null
}

export type AdminOrganizationDirectoryPage = {
  organizations: AdminOrganizationDirectoryEntry[]
  /** Organizations matching the search and filter, across all pages. */
  total: number
}

/** Organization closure (0116): the organization a platform administrator is closing (or has closed). */
export type AdminOrganizationClosureTarget = {
  id: string
  slug: string
  name: string
  closure: OrganizationClosure | null
  /** True while one of its Organization Pro checkouts may still take money at Cashfree (live-checkout-sql.ts). */
  hasLiveSubscription: boolean
}

/** Round GP: an organization whose country an administrator is setting. */
export type AdminOrganizationCountryTarget = {
  id: string
  slug: string
  name: string
  country: string | null
  applicationId: string | null
}

export type DeletedPostRecord = {
  id: string
  body: string
  category: string
  author: {
    id: string
    fullName: string
    slug: string | null
  }
  deletedAt: string
  deletedBy: {
    id: string | null
    fullName: string
  }
  reason: string
  purgeAfter: string
  recoverable: boolean
}

export type AdminOrganizationReview = {
  applicationId: string
  status: AdminOrganizationStatus
  officialEmail: string
  registrationReference: string | null
  applicantRole: string
  supportingNotes: string | null
  submittedAt: string
  updatedAt: string
  reviewedAt: string | null
  adminReviewNote: string | null
  company: {
    id: string
    slug: string
    name: string
    /** Display label for the organization type. */
    type: string | null
    typeCode: OrganizationTypeCode
    details: OrganizationDetails
    website: string | null
    description: string | null
    fleetSummary: string | null
    vesselTypes: string[]
    officeLocations: string[]
    /** Round GP: ISO country code, or null ("Country not set"). */
    country: string | null
    verified: boolean
  }
  applicant: {
    id: string
    fullName: string
    slug: string | null
    headline: string | null
    membershipRole: string | null
    membershipApprovedAt: string | null
  }
}

type AdminQuery = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>
type AdminTransaction = <T>(work: (query: AdminQuery) => Promise<T>) => Promise<T>

type AdminAuthorizationRow = QueryResultRow & { allowed?: boolean }
type MetricsRow = QueryResultRow & {
  pending_organizations: string | number | null
  changes_requested: string | number | null
  approved_organizations: string | number | null
  suspended_organizations: string | number | null
  pending_access_requests: string | number | null
  open_reports: string | number | null
  reviewing_reports: string | number | null
  high_priority_reports: string | number | null
  reports_last_24h: string | number | null
  active_posts: string | number | null
  published_jobs: string | number | null
  published_events: string | number | null
}
type ModerationCaseRow = QueryResultRow & {
  target_type: ModerationTargetType
  target_id: string
  target_title: string | null
  target_excerpt: string | null
  owner_id: string | null
  owner_name: string | null
  owner_slug: string | null
  target_state: string | null
  report_count: string | number
  first_reported_at: string
  latest_reported_at: string
  reasons: string[] | null
  latest_details: string | null
  has_automated_flag: boolean | null
}
type ModerationReportLockRow = QueryResultRow & {
  id: string
  status: ModerationReportStatus
}
type ModerationTargetStateRow = QueryResultRow & {
  state: string
}
type ModerationActionRow = QueryResultRow & {
  action: ModerationAction
}
type AuditEventRow = QueryResultRow & {
  id: string
  actor_id: string | null
  actor_name: string | null
  actor_slug: string | null
  action: string
  target_type: string
  target_id: string
  metadata: Record<string, unknown> | null
  created_at: string
}
type AdminUserRow = QueryResultRow & {
  profile_id: string
  full_name: string
  slug: string | null
  headline: string | null
  account_status: AdminUserStatus
  email: string | null
  provider_subject: string | null
  is_administrator: boolean | null
  created_at: string
  updated_at: string
  avatar_path?: string | null
  login_methods?: number | string | null
  login_kinds?: string[] | null
  is_test_account?: boolean | null
}
type AdminSignInRow = QueryResultRow & {
  provider_subject: string
  provider_username: string | null
  email: string | null
}
type OrganizationDirectoryRow = QueryResultRow & {
  company_id: string
  slug: string
  name: string
  logo_path: string | null
  company_type: string | null
  organization_type: string | null
  location: string | null
  country?: string | null
  verified: boolean | null
  created_at: string | Date
  application_id: string | null
  application_status: string | null
  owner_id: string | null
  owner_name: string | null
  owner_slug: string | null
  member_count: number | string | null
  organization_pro: boolean | null
  claim_status: string | null
  total_count: number | string | null
  closed_at?: string | Date | null
  closed_reason?: string | null
}
type DeletedPostRow = QueryResultRow & {
  post_id: string
  body: string
  category: string
  author_id: string
  author_name: string
  author_slug: string | null
  deleted_at: string
  deleted_by: string | null
  deleted_by_name: string | null
  deletion_reason: string
  purge_after: string
  recoverable: boolean
}
type DeletedPostLockRow = QueryResultRow & {
  id: string
  deleted_at: string
  purge_after: string
  recoverable: boolean
}
type OrganizationReviewRow = QueryResultRow & {
  application_id: string
  company_id: string
  submitted_by: string
  application_status: string
  official_email: string
  registration_reference: string | null
  applicant_role: string
  supporting_notes: string | null
  submitted_at: string
  updated_at: string
  reviewed_at: string | null
  admin_review_note: string | null
  company_slug: string
  company_name: string
  company_type: string | null
  organization_type?: string | null
  organization_details?: unknown
  website: string | null
  company_description: string | null
  fleet_summary: string | null
  vessel_types: string[] | null
  office_locations: string[] | null
  company_country?: string | null
  company_verified: boolean | null
  applicant_name: string
  applicant_slug: string | null
  applicant_headline: string | null
  membership_role: string | null
  membership_approved_at: string | null
}
type LockedOrganizationApplicationRow = QueryResultRow & {
  id: string
  company_id: string
  submitted_by: string
  status: string
  company_country?: string | null
  company_name?: string | null
  company_slug?: string | null
}

/** Round GP (Part C): a platform administrator sees every country; a country admin only theirs. */
export type AdminScope = SectionScope

/** Round GP Part E: one event on Admin > Events. */
export type AdminEventRow = {
  id: string
  title: string
  status: string
  startAt: string | null
  eventType: string | null
  city: string | null
  organizerName: string
  country: string | null
  openReports: number
}
type CompanyAccessRequestRow = QueryResultRow & {
  request_id: string
  request_status: string
  requested_role: string
  granted_role: string | null
  request_type: string
  message: string | null
  requested_at: string | Date
  reviewed_at: string | Date | null
  reviewer_note: string | null
  reviewer_id: string | null
  reviewer_name: string | null
  decided_via: string | null
  escalated_at: string | Date | null
  escalation_note: string | null
  active_authority_count: number | string | null
  company_suspended: boolean | null
  company_id: string
  company_name: string
  company_slug: string
  company_verified: boolean | null
  requester_id: string
  requester_name: string
  requester_slug: string | null
  requester_headline: string | null
}

const ORGANIZATION_REVIEW_SELECT = `
  select
    oa.id as application_id,
    oa.company_id,
    oa.submitted_by,
    oa.status as application_status,
    oa.official_email,
    oa.registration_reference,
    oa.applicant_role,
    oa.supporting_notes,
    oa.submitted_at,
    oa.updated_at,
    oa.reviewed_at,
    oa.admin_review_note,
    c.slug as company_slug,
    c.name as company_name,
    c.company_type,
    c.organization_type,
    c.organization_details,
    c.website,
    c.description as company_description,
    c.fleet_summary,
    c.vessel_types,
    c.office_locations,
    @@COMPANY_COUNTRY@@ as company_country,
    coalesce(c.is_verified, false) as company_verified,
    p.full_name as applicant_name,
    p.slug as applicant_slug,
    p.headline as applicant_headline,
    cm.role::text as membership_role,
    cm.approved_at as membership_approved_at
  from public.organization_applications oa
  join public.companies c on c.id = oa.company_id
  join public.profiles p on p.id = oa.submitted_by
  left join public.company_members cm
    on cm.company_id = oa.company_id and cm.user_id = oa.submitted_by
` as const

function numberValue(value: unknown) {
  const parsed = typeof value === 'number' ? value : Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function organizationStatus(value: string): AdminOrganizationStatus {
  if (ADMIN_ORGANIZATION_STATUSES.includes(value as AdminOrganizationStatus)) {
    return value as AdminOrganizationStatus
  }
  throw new Error('organization_review_status_invalid')
}

function adminUserStatus(value: string): AdminUserStatus {
  if (ADMIN_USER_STATUSES.includes(value as AdminUserStatus)) return value as AdminUserStatus
  throw new Error('admin_user_status_invalid')
}

function adminCompanyAccessStatus(value: string): AdminCompanyAccessStatus {
  if (ADMIN_COMPANY_ACCESS_STATUSES.includes(value as AdminCompanyAccessStatus)) {
    return value as AdminCompanyAccessStatus
  }
  throw new Error('admin_company_access_status_invalid')
}

function adminCompanyAccessRole(value: string): AdminCompanyAccessRequest['requestedRole'] {
  if (
    value === 'member'
    || value === 'recruiter'
    || value === 'administrator'
    || value === 'lms_manager'
    || value === 'event_manager'
    || value === 'content_manager'
    || value === 'analyst'
  ) return value
  throw new Error('admin_company_access_role_invalid')
}

function adminCompanyAccessType(value: string): AdminCompanyAccessRequest['requestType'] {
  if (value === 'join_company' || value === 'recruiter_access' || value === 'role_access') return value
  throw new Error('admin_company_access_type_invalid')
}

function adminTimestamp(value: string | Date): string
function adminTimestamp(value: string | Date | null | undefined): string | null
function adminTimestamp(value: string | Date | null | undefined) {
  if (value === null || value === undefined) return null
  return value instanceof Date ? value.toISOString() : value
}

function mapCompanyAccessRequest(row: CompanyAccessRequestRow): AdminCompanyAccessRequest {
  const status = adminCompanyAccessStatus(row.request_status)
  const activeAuthorityCount = numberValue(row.active_authority_count)
  const suspended = Boolean(row.company_suspended)
  return {
    id: row.request_id,
    status,
    requestedRole: adminCompanyAccessRole(row.requested_role),
    grantedRole: row.granted_role ? adminCompanyAccessRole(row.granted_role) : null,
    requestType: adminCompanyAccessType(row.request_type),
    message: row.message ?? null,
    requestedAt: adminTimestamp(row.requested_at),
    reviewedAt: adminTimestamp(row.reviewed_at),
    reviewerNote: row.reviewer_note ?? null,
    reviewer: row.reviewer_id ? { id: row.reviewer_id, fullName: row.reviewer_name ?? 'Unknown reviewer' } : null,
    decidedVia: row.decided_via === 'organization' || row.decided_via === 'platform' ? row.decided_via : null,
    escalatedAt: adminTimestamp(row.escalated_at),
    escalationNote: row.escalation_note ?? null,
    fallbackReason: platformFallbackReason({
      status,
      requestedAt: row.requested_at,
      escalatedAt: row.escalated_at,
      activeAuthorityCount,
      organizationSuspended: suspended,
    }),
    activeAuthorityCount,
    company: {
      id: row.company_id,
      name: row.company_name,
      slug: row.company_slug,
      verified: Boolean(row.company_verified),
      suspended,
    },
    requester: {
      id: row.requester_id,
      fullName: row.requester_name,
      slug: row.requester_slug ?? null,
      headline: row.requester_headline ?? null,
    },
  }
}

/**
 * Kind of one identity_accounts row (alias x), told apart the way the app does elsewhere:
 * Google users carry a federated "google_..." Cognito username (account-deletion/reauth.ts),
 * mobile sign-ins a made-up phone-<hash>@auth.seaandshore.in email (auth/phone-login-email.ts).
 */
const SIGN_IN_KIND_SQL = `case
           when x.provider_username ~* '^google_' then 'google'
           when x.email ~* '^phone-[0-9a-f]{32}@auth[.]seaandshore[.]in$' then 'phone'
           else 'email'
         end`

/**
 * One row per profile. A member can have several Cognito users (email + password, Google, a
 * re-linked Google...) since 0031 dropped the one-sign-in-per-profile constraint, so the list
 * shows one representative sign-in (verified email first, then any email, then the oldest)
 * and counts the rest instead of joining every row.
 */
const ADMIN_USER_IDENTITY_JOINS_SQL = `left join lateral (
         select x.email, x.provider_subject
         from public.identity_accounts x
         where x.profile_id = p.id and x.provider = 'cognito'
         order by (x.email_verified and x.email is not null) desc,
           (x.email is not null) desc,
           x.created_at asc,
           x.id asc
         limit 1
       ) ia on true
       left join lateral (
         select count(*) as login_methods,
           coalesce(array_agg(distinct ${SIGN_IN_KIND_SQL}), '{}'::text[]) as login_kinds
         from public.identity_accounts x
         where x.profile_id = p.id and x.provider = 'cognito'
       ) logins on true`

function signInKind(username: string | null, email: string | null): AdminSignInKind {
  if (username && /^google_/i.test(username)) return 'google'
  if (email && /^phone-[0-9a-f]{32}@auth\.seaandshore\.in$/i.test(email.trim())) return 'phone'
  return 'email'
}

function mapAdminUser(row: AdminUserRow): AdminUserSummary {
  const kinds = new Set(row.login_kinds ?? [])
  return {
    id: row.profile_id,
    fullName: row.full_name,
    slug: row.slug ?? null,
    headline: row.headline ?? null,
    email: row.email ?? null,
    cognitoSubject: row.provider_subject ?? null,
    status: adminUserStatus(row.account_status),
    isAdministrator: Boolean(row.is_administrator),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    avatarPath: row.account_status === 'deletion_requested' ? null : row.avatar_path ?? null,
    loginMethods: Number(row.login_methods ?? 0),
    loginKinds: ADMIN_SIGN_IN_KINDS.filter((kind) => kinds.has(kind)),
    isTestAccount: row.is_test_account === true,
  }
}

/** Suspension wins over the verified flag; an organization with no application is shown as such. */
export function organizationDirectoryStatus(applicationStatus: string | null, verified: boolean): AdminOrganizationDirectoryStatus {
  if (applicationStatus === 'suspended') return 'suspended'
  if (verified) return 'verified'
  switch (applicationStatus) {
    case 'approved':
    case 'pending':
    case 'changes_requested':
    case 'rejected':
      return applicationStatus
    default:
      return 'no_application'
  }
}

function mapOrganizationDirectoryRow(row: OrganizationDirectoryRow): AdminOrganizationDirectoryEntry {
  const verified = Boolean(row.verified)
  return {
    id: row.company_id,
    slug: row.slug,
    name: row.name,
    logoPath: row.logo_path ?? null,
    type: row.company_type || row.organization_type ? displayOrganizationType(row.organization_type, row.company_type) : null,
    location: row.location?.trim() || null,
    country: row.country ?? null,
    owner: row.owner_id ? { id: row.owner_id, fullName: row.owner_name ?? 'Member', slug: row.owner_slug ?? null } : null,
    memberCount: numberValue(row.member_count),
    plan: row.organization_pro ? 'organization_pro' : 'free',
    status: organizationDirectoryStatus(row.application_status, verified),
    applicationId: row.application_id ?? null,
    claimStatus: row.claim_status === 'unclaimed' ? 'unclaimed' : 'claimed',
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    // Only closed organizations carry it, so open rows read exactly as before 0116.
    ...(organizationClosureFromRow(row) ? { closure: organizationClosureFromRow(row) } : {}),
  }
}

/** Escapes LIKE wildcards so a search for "50%" matches the text, not everything. */
function likePattern(value: string) {
  return `%${value.replace(/[\\%_]/g, (character) => `\\${character}`)}%`
}

function mapOrganizationReview(row: OrganizationReviewRow): AdminOrganizationReview {
  return {
    applicationId: row.application_id,
    status: organizationStatus(row.application_status),
    officialEmail: row.official_email,
    registrationReference: row.registration_reference ?? null,
    applicantRole: row.applicant_role,
    supportingNotes: row.supporting_notes ?? null,
    submittedAt: row.submitted_at,
    updatedAt: row.updated_at,
    reviewedAt: row.reviewed_at ?? null,
    adminReviewNote: row.admin_review_note ?? null,
    company: {
      id: row.company_id,
      slug: row.company_slug,
      name: row.company_name,
      type: row.company_type || row.organization_type ? displayOrganizationType(row.organization_type, row.company_type) : null,
      typeCode: resolveOrganizationType(row.organization_type, row.company_type).code,
      details: parseOrganizationDetails(row.organization_details),
      website: row.website ?? null,
      description: row.company_description ?? null,
      fleetSummary: row.fleet_summary ?? null,
      vesselTypes: Array.isArray(row.vessel_types) ? row.vessel_types : [],
      officeLocations: Array.isArray(row.office_locations) ? row.office_locations : [],
      country: row.company_country ?? null,
      verified: Boolean(row.company_verified),
    },
    applicant: {
      id: row.submitted_by,
      fullName: row.applicant_name,
      slug: row.applicant_slug ?? null,
      headline: row.applicant_headline ?? null,
      membershipRole: row.membership_role ?? null,
      membershipApprovedAt: row.membership_approved_at ?? null,
    },
  }
}

function defaultTransaction<T>(work: (query: AdminQuery) => Promise<T>) {
  return databaseTransaction(async (client: DatabaseQueryClient) => work(async (text, values) => {
    const result = await client.query(text, values)
    return result.rows
  }))
}

export type AdminOtherRoleText = { text: string; profileCount: number; jobCount: number }


/**
 * A report handled first: automated flags, copyright complaints and the reasons the complaint promise acts on within
 * 24 hours (sexual content, impersonation, threats or scams). Before migration 0123 the two new reasons are stored as
 * older ones with "Reason: …" in the details, so those count too. `alias` is the content_reports row.
 */
export function urgentReportSql(alias: string) {
  const reasons = URGENT_REPORT_REASONS.map((reason) => `'${reason}'`).join(', ')
  const fallbackLabels = [REPORT_REASON_LABELS.sexual_content, REPORT_REASON_LABELS.threats_or_violence].join('|')
  return `(${alias}.reporter_id is null
    or ${alias}.reason in (${reasons})
    or ${alias}.details like '[COPYRIGHT/IP COMPLAINT]%'
    or ${alias}.details ~ '(^|\\n)Reason: (${fallbackLabels})(\\n|$)')`
}

export function createAdminRepository(input: {
  query?: AdminQuery
  transaction?: AdminTransaction
  now?: () => number
  countrySchemaReady?: () => Promise<boolean>
  /** Whether migration 0125 (profiles.is_test_account) is applied; see profiles/test-account-flag.ts. */
  testAccountFlagReady?: () => Promise<boolean>
  /** Tests only: the section that opens Admin › All posts to country admins (defaults to all-posts/access.ts). */
  allPostsCountrySection?: CountryAdminSection | null
} = {}) {
  const queryRows: AdminQuery = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))
  const transaction = input.transaction ?? defaultTransaction
  const now = input.now ?? (() => Date.now())
  // Round GP safety net: before migration 0108 organizations read as "Country not set" and members by estimate only.
  const countryColumnsReady = input.countrySchemaReady ?? countrySchemaReady
  // Test / tutorial accounts: before migration 0125 every account reads as not flagged and the switch says so.
  const testAccountColumnReady = input.testAccountFlagReady ?? testAccountFlagReady
  async function testAccountColumnSql() {
    return await testAccountColumnReady() ? 'p.is_test_account' : 'false as is_test_account'
  }

  async function organizationReviewSelect() {
    return ORGANIZATION_REVIEW_SELECT.replace('@@COMPANY_COUNTRY@@', await countryColumnsReady() ? 'c.country' : 'null::text')
  }

  // companies.claim_status arrives with migration 0050. Until then the directory
  // derives it from whether the organization has an approved owner. A positive
  // answer is kept for the life of the process; a negative one is rechecked
  // every minute so the column is picked up soon after the migration runs.
  let claimStatusColumn: { present: boolean; checkedAt: number } | null = null
  async function hasClaimStatusColumn() {
    if (claimStatusColumn && (claimStatusColumn.present || now() - claimStatusColumn.checkedAt < 60_000)) {
      return claimStatusColumn.present
    }
    try {
      const rows = await queryRows(
        `select 1 as present
         from information_schema.columns
         where table_schema = 'public'
           and table_name = 'companies'
           and column_name = 'claim_status'
         limit 1`,
        [],
      )
      claimStatusColumn = { present: rows.length > 0, checkedAt: now() }
      return claimStatusColumn.present
    } catch {
      return false
    }
  }

  async function isPlatformAdministratorWithQuery(query: AdminQuery, userId: string, lock = false) {
    const rows = await query(
      `select true as allowed
       from public.user_roles ur
       where ur.user_id = $1
         and ur.role::text = 'administrator'
       ${lock ? 'for update' : ''}
       limit 1`,
      [userId],
    ) as AdminAuthorizationRow[]
    const row = rows[0]
    if (!row) return false
    return row.allowed === undefined ? true : Boolean(row.allowed)
  }

  async function requirePlatformAdministrator(query: AdminQuery, userId: string, lock = false) {
    if (!await isPlatformAdministratorWithQuery(query, userId, lock)) throw new Error('admin_forbidden')
  }

  async function isPlatformAdministrator(userId: string) {
    return isPlatformAdministratorWithQuery(queryRows, userId)
  }

  /**
   * Round GP (Part C, sections in Part E): who may use Organizations. A platform administrator reviews every country;
   * a country admin with the Organizations section only organizations whose country is one of theirs, and decides
   * only with "act". Anyone else: admin_forbidden. Checked in SQL on every call (country-admins/scope.ts).
   */
  async function resolveAdminScope(query: AdminQuery, userId: string, lock = false): Promise<AdminScope> {
    return resolveSectionScope(query, userId, 'organizations', lock ? 'act' : 'view', { lock })
  }

  async function getAdminDashboardMetrics(userId: string): Promise<AdminDashboardMetrics> {
    await requirePlatformAdministrator(queryRows, userId)
    const rows = await queryRows(
      `select
         count(*) filter (where oa.status = 'pending') as pending_organizations,
         count(*) filter (where oa.status = 'changes_requested') as changes_requested,
         count(*) filter (where oa.status = 'approved') as approved_organizations,
         count(*) filter (where oa.status = 'suspended') as suspended_organizations,
         (select count(*) from public.company_access_requests car where ${needsPlatformSql('car')}) as pending_access_requests,
         (select count(*) from public.content_reports cr where cr.status = 'open') as open_reports,
         (select count(*) from public.content_reports cr where cr.status = 'reviewing') as reviewing_reports,
         (select count(*) from public.content_reports cr
           where cr.status in ('open', 'reviewing')
             and ${urgentReportSql('cr')}
         ) as high_priority_reports,
         (select count(*) from public.content_reports cr where cr.created_at >= now() - interval '24 hours') as reports_last_24h,
         (select count(*) from public.posts p where p.deleted_at is null
           and not ${isTestAccountProfileSql('p.author_id', await testAccountColumnReady())}) as active_posts,
         (select count(*) from public.jobs j where ${LIVE_JOB_SQL}) as published_jobs,
         (select count(*) from public.events e where e.status = 'published') as published_events
       from public.organization_applications oa`,
    ) as MetricsRow[]
    const row = rows[0]
    return {
      pendingOrganizations: numberValue(row?.pending_organizations),
      changesRequested: numberValue(row?.changes_requested),
      approvedOrganizations: numberValue(row?.approved_organizations),
      suspendedOrganizations: numberValue(row?.suspended_organizations),
      pendingAccessRequests: numberValue(row?.pending_access_requests),
      openReports: numberValue(row?.open_reports),
      reviewingReports: numberValue(row?.reviewing_reports),
      highPriorityReports: numberValue(row?.high_priority_reports),
      reportsLast24h: numberValue(row?.reports_last_24h),
      activePosts: numberValue(row?.active_posts),
      publishedJobs: numberValue(row?.published_jobs),
      publishedEvents: numberValue(row?.published_events),
    }
  }

  /**
   * Round 12: texts typed for "Other (type your own)" rank / role in the last `days` days, counted
   * for profiles (by last update) and jobs (by creation), so common ones can join the taxonomy.
   * Read-only.
   */
  async function listOtherRoleTexts(userId: string, input: { days?: number; limit?: number } = {}): Promise<AdminOtherRoleText[]> {
    await requirePlatformAdministrator(queryRows, userId)
    const days = Math.min(Math.max(Math.trunc(input.days ?? 90), 1), 365)
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200)
    const rows = await queryRows(
      `with typed as (
         select lower(btrim(p.role_other_text)) as normalized, btrim(p.role_other_text) as text, 'profile'::text as source
         from public.profiles p
         where p.role_other_text is not null
           and p.updated_at >= now() - ($1::int * interval '1 day')
         union all
         select lower(btrim(j.role_other_text)), btrim(j.role_other_text), 'job'::text
         from public.jobs j
         where j.role_other_text is not null
           and j.deleted_at is null
           and j.created_at >= now() - ($1::int * interval '1 day')
       )
       select min(text) as text,
              count(*) filter (where source = 'profile') as profile_count,
              count(*) filter (where source = 'job') as job_count
       from typed
       group by normalized
       order by count(*) desc, min(text) asc
       limit $2`,
      [days, limit],
    ) as Array<QueryResultRow & { text: string; profile_count: string | number; job_count: string | number }>
    return rows.map((row) => ({ text: row.text, profileCount: numberValue(row.profile_count), jobCount: numberValue(row.job_count) }))
  }

  /**
   * Round GP Part E: who may act on a report. Platform administrators always. A country admin needs Moderation
   * ("act"); for an event, Events ("act") also allows cancelling (remove) and restoring it, and nothing else. A member
   * profile (remove = suspend) is never a country admin's to act on.
   */
  async function moderationScope(
    query: AdminQuery,
    adminId: string,
    targetType: ModerationTargetType,
    action: ModerationAction,
  ): Promise<{ scope: AdminScope; section: 'moderation' | 'events' }> {
    let scope: AdminScope
    let section: 'moderation' | 'events' = 'moderation'
    try {
      scope = await resolveSectionScope(query, adminId, 'moderation', 'act', { lock: true })
    } catch (error) {
      if (!(error instanceof SectionForbiddenError) || targetType !== 'event') throw error
      scope = await resolveSectionScope(query, adminId, 'events', 'act', { lock: true })
      section = 'events'
      if (action !== 'remove' && action !== 'restore') throw new Error('admin_forbidden')
    }
    // Member profiles and private messages are handled by platform administrators only.
    if (scope.kind === 'country' && (targetType === 'profile' || targetType === 'message')) throw new Error('moderation_profile_platform_only')
    return { scope, section }
  }

  /**
   * Admin › All posts: removing one post from the feed of every post, reported or not. Only "remove" on a post; who may
   * do it, and in which countries, is all-posts/access.ts. Everything after this (the post update, the reports closed,
   * moderation_actions and the audit entry) is the Moderation remove path itself.
   */
  async function allPostsRemovalScope(
    query: AdminQuery,
    adminId: string,
    targetType: ModerationTargetType,
    action: ModerationAction,
  ): Promise<{ scope: AdminScope; section: 'all_posts' }> {
    if (targetType !== 'post' || action !== 'remove') throw new Error('admin_forbidden')
    const scope = await resolveAllPostsScope(query, adminId, 'act', {
      lock: true,
      ...(input.allPostsCountrySection === undefined ? {} : { countrySection: input.allPostsCountrySection }),
    })
    return { scope, section: 'all_posts' }
  }

  /**
   * Round GP Part E: Admin > Events. Published and recently cancelled events, with their open report counts; a country
   * admin sees their countries' events only (the organizer organization's country, or else the host's residence).
   */
  async function listCountryEvents(adminId: string, options: { reportedOnly?: boolean; limit?: number } = {}): Promise<AdminEventRow[]> {
    const scope = await resolveSectionScope(queryRows, adminId, 'events', 'view')
    const values: unknown[] = [Math.min(Math.max(Math.trunc(options.limit ?? 100), 1), 200)]
    const where = [`(e.status = 'published' or (e.status = 'cancelled' and e.updated_at > now() - interval '30 days'))`]
    if (scope.kind === 'country') {
      values.push(scope.countries)
      where.push(`${eventCountrySql('e')} = any($${values.length}::text[])`)
    }
    if (options.reportedOnly) where.push(`exists (select 1 from public.content_reports r where r.target_type = 'event' and r.target_id = e.id and r.status in ('open', 'reviewing'))`)
    const rows = await queryRows(
      `select e.id, e.title, e.status, e.start_at, e.event_type, e.city,
              coalesce(c.name, host.full_name) as organizer_name,
              ${eventCountrySql('e')} as country,
              (select count(*) from public.content_reports r where r.target_type = 'event' and r.target_id = e.id and r.status in ('open', 'reviewing')) as open_reports
       from public.events e
       left join public.companies c on c.id = e.company_id
       left join public.profiles host on host.id = e.host_user_id
       where ${where.join(' and ')}
       order by open_reports desc, e.start_at asc nulls last, e.id asc
       limit $1`,
      values,
    ) as Array<QueryResultRow & Record<string, unknown>>
    return rows.map((row) => ({
      id: String(row.id),
      title: String(row.title ?? 'Untitled event'),
      status: String(row.status),
      startAt: row.start_at instanceof Date ? row.start_at.toISOString() : row.start_at ? String(row.start_at) : null,
      eventType: typeof row.event_type === 'string' ? row.event_type : null,
      city: typeof row.city === 'string' ? row.city : null,
      organizerName: typeof row.organizer_name === 'string' ? row.organizer_name : 'Unknown organizer',
      country: typeof row.country === 'string' ? row.country : null,
      openReports: numberValue(row.open_reports),
    }))
  }

  async function listModerationCases(
    userId: string,
    filter: AdminModerationFilter,
    options: { section?: 'moderation' | 'events' } = {},
  ): Promise<AdminModerationCase[]> {
    // Round GP Part E: a country admin with Moderation sees reports on their countries' items; with Events, reports
    // on their countries' events only. The item's country follows item-country-sql.ts (none = platform only).
    const section = options.section ?? 'moderation'
    const scope = await resolveSectionScope(queryRows, userId, section, 'view')
    const values: unknown[] = [filter.status]
    const where = ['cr.status = $1']
    const targetType = section === 'events' ? 'event' : filter.targetType
    if (targetType !== 'all') {
      values.push(targetType)
      where.push(`cr.target_type = $${values.length}`)
    }
    if (scope.kind === 'country') {
      values.push(scope.countries)
      where.push(`${reportTargetCountrySql('cr.target_type', 'cr.target_id')} = any($${values.length}::text[])`)
    }
    values.push(Math.min(Math.max(Math.trunc(filter.limit), 1), 100))
    const limitParameter = values.length

    const rows = await queryRows(
      `select
         cr.target_type,
         cr.target_id,
         case cr.target_type
           when 'post' then 'Post by ' || coalesce(owner.full_name, 'Unknown member')
           when 'comment' then 'Comment by ' || coalesce(owner.full_name, 'Unknown member')
           when 'job' then coalesce(j.title, 'Unavailable job')
           when 'event' then coalesce(e.title, 'Unavailable event')
           when 'profile' then 'Profile: ' || coalesce(reported_profile.full_name, 'Unavailable profile')
           when 'course_review' then 'Review of ' || coalesce(review_course.title, 'a course') || ' by ' || coalesce(owner.full_name, 'Unknown member')
           when 'message' then 'Private message from ' || coalesce(owner.full_name, 'Unknown member')
         end as target_title,
         case cr.target_type
           when 'post' then p.body
           when 'comment' then pc.body
           when 'job' then coalesce(j.summary, j.description)
           when 'event' then e.summary
           when 'profile' then coalesce(reported_profile.headline, reported_profile.summary)
           when 'course_review' then case when course_review.id is null then null
             else course_review.rating::text || ' of 5 stars' || case when btrim(course_review.body) = '' then '' else chr(10) || course_review.body end end
           -- Dec 2026: a reported message is shown to platform administrators only (country admins never see it).
           when 'message' then case when reported_message.id is null then null
             when reported_message.attachment_name is null then reported_message.body
             else reported_message.body || chr(10) || '[Attachment: ' || reported_message.attachment_name || ']' end
         end as target_excerpt,
         owner.id as owner_id,
         owner.full_name as owner_name,
         owner.slug as owner_slug,
         case cr.target_type
           when 'post' then case when p.id is null then 'missing' when p.deleted_at is null then 'visible' else 'removed' end
           when 'comment' then case when pc.id is null then 'missing' when pc.deleted_at is null then 'visible' else 'removed' end
           when 'job' then coalesce(j.status::text, 'missing')
           when 'event' then coalesce(e.status, 'missing')
           when 'profile' then coalesce(reported_profile.account_status::text, 'missing')
           when 'course_review' then case when course_review.id is null then 'missing' when course_review.status = 'approved' then 'visible' else course_review.status end
           when 'message' then case when reported_message.id is null then 'missing' when reported_message.deleted_at is null then 'visible' else 'removed' end
         end as target_state,
         count(*)::int as report_count,
         min(cr.created_at) as first_reported_at,
         max(cr.updated_at) as latest_reported_at,
         array_agg(distinct cr.reason order by cr.reason) as reasons,
         bool_or(cr.reporter_id is null) as has_automated_flag,
         (array_agg(cr.details order by cr.updated_at desc) filter (where cr.details is not null))[1] as latest_details
       from public.content_reports cr
       left join public.posts p on cr.target_type = 'post' and p.id = cr.target_id
       left join public.post_comments pc on cr.target_type = 'comment' and pc.id = cr.target_id
       left join public.jobs j on cr.target_type = 'job' and j.id = cr.target_id
       left join public.events e on cr.target_type = 'event' and e.id = cr.target_id
       left join public.profiles reported_profile on cr.target_type = 'profile' and reported_profile.id = cr.target_id
       left join public.learning_course_reviews course_review on cr.target_type = 'course_review' and course_review.id = cr.target_id
       left join public.learning_courses review_course on review_course.id = course_review.course_id
       left join public.messages reported_message on cr.target_type = 'message' and reported_message.id = cr.target_id
       left join public.profiles owner on owner.id = case cr.target_type
         when 'post' then p.author_id
         when 'comment' then pc.author_id
         when 'job' then j.created_by_user_id
         when 'event' then e.host_user_id
         when 'profile' then reported_profile.id
         when 'course_review' then course_review.learner_id
         when 'message' then reported_message.sender_profile_id
       end
       where ${where.join(' and ')}
       group by
         cr.target_type,
         cr.target_id,
         p.id, p.body, p.deleted_at,
         pc.id, pc.body, pc.deleted_at,
         j.id, j.title, j.summary, j.description, j.status,
         e.id, e.title, e.summary, e.status,
         reported_profile.id, reported_profile.full_name, reported_profile.headline, reported_profile.summary, reported_profile.account_status,
         course_review.id, course_review.rating, course_review.body, course_review.status, review_course.title,
         reported_message.id, reported_message.body, reported_message.attachment_name, reported_message.deleted_at,
         owner.id, owner.full_name, owner.slug
       order by
         max(case when ${urgentReportSql('cr')} then 1 else 0 end) desc,
         max(cr.updated_at) desc,
         cr.target_id desc
       limit $${limitParameter}`,
      values,
    ) as ModerationCaseRow[]

    return rows.map((row) => ({
      targetType: row.target_type,
      targetId: row.target_id,
      title: row.target_title ?? 'Reported content',
      excerpt: row.target_excerpt ?? null,
      owner: {
        id: row.owner_id ?? null,
        fullName: row.owner_name ?? 'Unknown member',
        slug: row.owner_slug ?? null,
      },
      targetState: row.target_state ?? 'unknown',
      reportCount: numberValue(row.report_count),
      firstReportedAt: row.first_reported_at,
      latestReportedAt: row.latest_reported_at,
      reasons: Array.isArray(row.reasons) ? row.reasons : [],
      latestDetails: row.latest_details ?? null,
      hasAutomatedFlag: Boolean(row.has_automated_flag),
    }))
  }

  async function listAuditEvents(
    userId: string,
    filter: AdminAuditFilter,
  ): Promise<AdminAuditEvent[]> {
    await requirePlatformAdministrator(queryRows, userId)
    const values: unknown[] = []
    const where: string[] = []
    const bind = (value: unknown) => {
      values.push(value)
      return String.fromCharCode(36) + values.length
    }

    if (filter.targetType !== 'all') {
      where.push('ae.target_type = ' + bind(filter.targetType))
    }
    if (filter.actorId) where.push('ae.actor_id = ' + bind(filter.actorId) + '::uuid')
    if (filter.country) where.push("ae.metadata->>'country' = " + bind(filter.country))
    if (filter.countryAdminsOnly) where.push("ae.metadata->>'actorRole' = 'country_admin'")
    if (filter.section) where.push("ae.metadata->>'section' = " + bind(filter.section))
    const limitParameter = bind(Math.min(Math.max(Math.trunc(filter.limit), 1), 100))
    const whereSql = where.length ? 'where ' + where.join(' and ') : ''

    const sql = [
      'select',
      '  ae.id,',
      '  ae.actor_id,',
      '  actor.full_name as actor_name,',
      '  actor.slug as actor_slug,',
      '  ae.action,',
      '  ae.target_type,',
      '  ae.target_id,',
      '  ae.metadata,',
      '  ae.created_at',
      'from public.audit_events ae',
      'left join public.profiles actor on actor.id = ae.actor_id',
      whereSql,
      'order by ae.created_at desc, ae.id desc',
      'limit ' + limitParameter,
    ].filter(Boolean).join('\n')

    const rows = await queryRows(sql, values) as AuditEventRow[]

    return rows.map((row) => ({
      id: row.id,
      actor: {
        id: row.actor_id ?? null,
        fullName: row.actor_name ?? 'System',
        slug: row.actor_slug ?? null,
      },
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
      createdAt: row.created_at,
    }))
  }

  function targetStateQuery(targetType: ModerationTargetType) {
    if (targetType === 'post') {
      return `select case when deleted_at is null then 'visible' else 'removed' end as state
        from public.posts where id = $1 for update`
    }
    if (targetType === 'comment') {
      return `select case when deleted_at is null then 'visible' else 'removed' end as state
        from public.post_comments where id = $1 for update`
    }
    if (targetType === 'job') {
      return `select status::text as state from public.jobs where id = $1 for update`
    }
    if (targetType === 'event') {
      return `select status as state from public.events where id = $1 for update`
    }
    if (targetType === 'group') {
      return `select case when archived_at is null then 'visible' else 'removed' end as state
        from public.community_groups where id = $1 for update`
    }
    if (targetType === 'course_review') {
      // Learning round C: an approved review is the visible state; pending and rejected ones are never public.
      return `select case when status = 'approved' then 'visible' else status end as state
        from public.learning_course_reviews where id = $1 for update`
    }
    if (targetType === 'message') {
      return `select case when deleted_at is null then 'visible' else 'removed' end as state
        from public.messages where id = $1 for update`
    }
    return `select account_status::text as state from public.profiles where id = $1 for update`
  }

  async function mutateModerationTarget(
    query: AdminQuery,
    targetType: ModerationTargetType,
    targetId: string,
    action: ModerationAction,
    actorId: string,
    note: string | null,
  ) {
    if (action !== 'remove' && action !== 'restore') return

    if (targetType === 'post') {
      await query(
        action === 'remove'
          ? `update public.posts
             set deleted_at = coalesce(deleted_at, now()),
                 deleted_by = $2,
                 deletion_reason = $3,
                 purge_after = coalesce(purge_after, now() + interval '30 days'),
                 updated_at = now()
             where id = $1`
          : `update public.posts
             set deleted_at = null,
                 deleted_by = null,
                 deletion_reason = null,
                 purge_after = null,
                 updated_at = now()
             where id = $1`,
        action === 'remove'
          ? [targetId, actorId, note?.trim() || 'Removed by platform moderation.']
          : [targetId],
      )
      return
    }
    if (targetType === 'comment') {
      await query(
        action === 'remove'
          ? 'update public.post_comments set deleted_at = coalesce(deleted_at, now()), updated_at = now() where id = $1'
          : 'update public.post_comments set deleted_at = null, updated_at = now() where id = $1',
        [targetId],
      )
      return
    }
    if (targetType === 'job') {
      await query(
        action === 'remove'
          ? "update public.jobs set status = 'closed', updated_at = now() where id = $1"
          : "update public.jobs set status = 'published', published_at = coalesce(published_at, now()), updated_at = now() where id = $1",
        [targetId],
      )
      return
    }
    if (targetType === 'event') {
      await query(
        action === 'remove'
          ? "update public.events set status = 'cancelled', updated_at = now() where id = $1"
          : "update public.events set status = 'published', updated_at = now() where id = $1",
        [targetId],
      )
      return
    }
    if (targetType === 'group') {
      // Round 9B: removing a community group archives it (its posts leave every feed); restoring clears it.
      await query(
        action === 'remove'
          ? 'update public.community_groups set archived_at = coalesce(archived_at, now()), updated_at = now() where id = $1'
          : 'update public.community_groups set archived_at = null, updated_at = now() where id = $1',
        [targetId],
      )
      return
    }
    if (targetType === 'course_review') {
      // Learning round C: removing a reported review takes it off the course page (and out of the average);
      // restoring shows it again. Both record who moderated it.
      await query(
        action === 'remove'
          ? `update public.learning_course_reviews
             set status = 'removed', moderated_by = $2, moderated_at = now(), updated_at = now()
             where id = $1`
          : `update public.learning_course_reviews
             set status = 'approved', moderated_by = $2, moderated_at = now(), updated_at = now()
             where id = $1 and status = 'removed'`,
        [targetId, actorId],
      )
      return
    }
    if (targetType === 'message') {
      // Dec 2026: removing a reported message takes it out of the conversation for both members (it then shows as a
      // removed message); restoring shows it again. The text is kept so the case stays reviewable.
      await query(
        action === 'remove'
          ? 'update public.messages set deleted_at = coalesce(deleted_at, now()) where id = $1'
          : 'update public.messages set deleted_at = null where id = $1',
        [targetId],
      )
      return
    }
    await query(
      action === 'remove'
        ? "update public.profiles set account_status = 'suspended', updated_at = now() where id = $1"
        : "update public.profiles set account_status = 'active', updated_at = now() where id = $1",
      [targetId],
    )
  }

  async function moderateContent(
    adminId: string,
    input: {
      targetType: ModerationTargetType
      targetId: string
      action: ModerationAction
      note: string | null
    },
    /** 'all_posts': from Admin › All posts, where a post need not have been reported (see allPostsRemovalScope). */
    options: { via?: 'all_posts' } = {},
  ) {
    const fromAllPosts = options.via === 'all_posts'
    return transaction(async (txQuery) => {
      const { scope, section } = fromAllPosts
        ? await allPostsRemovalScope(txQuery, adminId, input.targetType, input.action)
        : await moderationScope(txQuery, adminId, input.targetType, input.action)

      const reportRows = await txQuery(
        `select id, status
         from public.content_reports
         where target_type = $1 and target_id = $2
         for update`,
        [input.targetType, input.targetId],
      ) as ModerationReportLockRow[]
      if (!reportRows.length && !fromAllPosts) throw new Error('moderation_case_not_found')

      // Round GP Part E: the reported item's country; a country admin acts only inside their countries.
      const countryRows = await txQuery(
        `select ${reportTargetCountrySql('$1::text', '$2::uuid')} as country`,
        [input.targetType, input.targetId],
      ) as Array<QueryResultRow & { country?: string | null }>
      const targetCountry = countryRows[0]?.country ?? null
      if (!scopeCoversCountry(scope, targetCountry)) throw new Error('moderation_out_of_scope')

      const targetRows = await txQuery(targetStateQuery(input.targetType), [input.targetId]) as ModerationTargetStateRow[]
      const target = targetRows[0]
      if (!target) throw new Error('moderation_target_not_found')
      const previousState = target.state
      // All posts lists live posts only; one removed meanwhile (by its author or another moderator) is left as it is.
      if (fromAllPosts && previousState === 'removed') throw new Error('all_posts_already_removed')

      if (input.action === 'restore') {
        const latestActionRows = await txQuery(
          `select action
           from public.moderation_actions
           where target_type = $1 and target_id = $2
           order by created_at desc, id desc
           limit 1`,
          [input.targetType, input.targetId],
        ) as ModerationActionRow[]
        if (latestActionRows[0]?.action !== 'remove') {
          throw new Error('moderation_restore_forbidden')
        }
      }

      await mutateModerationTarget(
        txQuery,
        input.targetType,
        input.targetId,
        input.action,
        adminId,
        input.note,
      )

      const nextStatus: ModerationReportStatus = input.action === 'reviewing'
        ? 'reviewing'
        : input.action === 'dismiss'
          ? 'dismissed'
          : 'resolved'
      await txQuery(
        `update public.content_reports
         set status = $3,
             reviewed_by = $4,
             reviewed_at = now(),
             reviewer_note = $5,
             updated_at = now()
         where target_type = $1
           and target_id = $2
           and status in ('open', 'reviewing', 'resolved', 'dismissed')`,
        [input.targetType, input.targetId, nextStatus, adminId, input.note],
      )

      const primaryReportId = reportRows[0]?.id ?? null
      await txQuery(
        `insert into public.moderation_actions (
           actor_id,
           target_type,
           target_id,
           report_id,
           action,
           note,
           metadata
         )
         values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          adminId,
          input.targetType,
          input.targetId,
          primaryReportId,
          input.action,
          input.note,
          JSON.stringify({
            previousState,
            reportIds: reportRows.map((row) => row.id),
          }),
        ],
      )

      const auditAction = input.action === 'remove'
        ? 'moderation.content_removed'
        : input.action === 'restore'
          ? 'moderation.content_restored'
          : `moderation.${input.action}`
      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, $2, $3, $4, $5::jsonb)`,
        [
          adminId,
          auditAction,
          input.targetType,
          input.targetId,
          JSON.stringify({
            note: input.note,
            previousState,
            reportCount: reportRows.length,
            actorRole: actorRoleFor(scope),
            section,
            country: targetCountry,
          }),
        ],
      )

      return true
    })
  }

  async function listDeletedPosts(adminId: string, limit: number): Promise<DeletedPostRecord[]> {
    await requirePlatformAdministrator(queryRows, adminId)
    const rows = await queryRows(
      `select
         p.id as post_id,
         p.body,
         p.category::text as category,
         p.author_id,
         author.full_name as author_name,
         author.slug as author_slug,
         p.deleted_at,
         p.deleted_by,
         deletion_actor.full_name as deleted_by_name,
         p.deletion_reason,
         p.purge_after,
         (p.purge_after > now()) as recoverable
       from public.posts p
       join public.profiles author on author.id = p.author_id
       left join public.profiles deletion_actor on deletion_actor.id = p.deleted_by
       where p.deleted_at is not null
       order by p.deleted_at desc, p.id desc
       limit $1`,
      [Math.min(Math.max(Math.trunc(limit), 1), 100)],
    ) as DeletedPostRow[]

    return rows.map((row) => ({
      id: row.post_id,
      body: row.body,
      category: row.category,
      author: {
        id: row.author_id,
        fullName: row.author_name,
        slug: row.author_slug ?? null,
      },
      deletedAt: row.deleted_at,
      deletedBy: {
        id: row.deleted_by ?? null,
        fullName: row.deleted_by_name ?? 'Unknown or removed account',
      },
      reason: row.deletion_reason,
      purgeAfter: row.purge_after,
      recoverable: Boolean(row.recoverable),
    }))
  }

  async function restoreDeletedPost(adminId: string, postId: string, reason: string) {
    return transaction(async (txQuery) => {
      await requirePlatformAdministrator(txQuery, adminId, true)

      const rows = await txQuery(
        `select
           id,
           deleted_at,
           purge_after,
           (purge_after > now()) as recoverable
         from public.posts
         where id = $1
           and deleted_at is not null
         for update`,
        [postId],
      ) as DeletedPostLockRow[]
      const post = rows[0]
      if (!post) throw new Error('deleted_post_not_found')
      if (!post.recoverable) throw new Error('deleted_post_retention_expired')

      await txQuery(
        `update public.posts
         set deleted_at = null,
             deleted_by = null,
             deletion_reason = null,
             purge_after = null,
             updated_at = now()
         where id = $1`,
        [postId],
      )

      await txQuery(
        `insert into public.moderation_actions (
           actor_id,
           target_type,
           target_id,
           report_id,
           action,
           note,
           metadata
         )
         values ($1, 'post', $2, null, 'restore', $3, $4::jsonb)`,
        [
          adminId,
          postId,
          reason.trim(),
          JSON.stringify({
            source: 'deleted_content_recovery',
            previousDeletedAt: post.deleted_at,
            previousPurgeAfter: post.purge_after,
          }),
        ],
      )

      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, 'content.post_restored_from_recovery', 'post', $2, $3::jsonb)`,
        [
          adminId,
          postId,
          JSON.stringify({
            reason: reason.trim(),
            previousDeletedAt: post.deleted_at,
            previousPurgeAfter: post.purge_after,
          }),
        ],
      )

      return true
    })
  }

  /** The WHERE clause shared by the user list and its total count, so both always agree. */
  function adminUserFilter(input: Pick<AdminUserSearch, 'query' | 'status' | 'country'>, withCountryColumns = true) {
    const values: unknown[] = []
    const where: string[] = []
    const normalizedQuery = input.query.trim().toLowerCase()

    if (normalizedQuery) {
      values.push(`%${normalizedQuery}%`)
      const parameter = String.fromCharCode(36) + values.length
      where.push(`(
        lower(p.full_name) like ${parameter}
        or lower(coalesce(p.slug, '')) like ${parameter}
        or lower(coalesce(p.headline, '')) like ${parameter}
        or exists (
          select 1
          from public.identity_accounts x
          where x.profile_id = p.id
            and x.provider = 'cognito'
            and lower(coalesce(x.email, '')) like ${parameter}
        )
      )`)
    }

    if (input.status !== 'all') {
      values.push(input.status)
      const statusParameter = String.fromCharCode(36) + values.length
      where.push(`p.account_status::text = ${statusParameter}`)
    } else {
      where.push("p.account_status::text <> 'deletion_requested'")
    }

    if (input.country) {
      values.push(...memberCountryValues())
      const ctes = memberCountryCtes({ namesParam: values.length - 1, dialsParam: values.length, withCountryColumns })
      values.push(input.country === 'unset' ? '' : input.country)
      where.push(`p.id in (
        with ${ctes}
        select mc.profile_id from member_country mc where coalesce(mc.code, '') = ${String.fromCharCode(36)}${values.length}
      )`)
    }
    return { values, where }
  }

  /** How many accounts match the same search and status filter as `searchUsers` (round 10). */
  async function countUsers(adminId: string, input: Pick<AdminUserSearch, 'query' | 'status' | 'country'>): Promise<number> {
    await requirePlatformAdministrator(queryRows, adminId)
    const { values, where } = adminUserFilter(input, input.country ? await countryColumnsReady() : true)
    const rows = await queryRows(
      `select count(*) as total
       from public.profiles p
       ${where.length ? `where ${where.join(' and ')}` : ''}`,
      values,
    ) as Array<{ total: number | string | null }>
    return Number(rows[0]?.total ?? 0)
  }

  async function searchUsers(
    adminId: string,
    input: AdminUserSearch,
  ): Promise<AdminUserSummary[]> {
    await requirePlatformAdministrator(queryRows, adminId)
    const { values, where } = adminUserFilter(input, input.country ? await countryColumnsReady() : true)

    // 101 lets a 100-row page fetch one look-ahead row.
    values.push(Math.min(Math.max(Math.trunc(input.limit), 1), 101))
    const limitParameter = String.fromCharCode(36) + values.length
    const offset = Math.max(Math.trunc(input.offset ?? 0), 0)
    let offsetSql = ''
    if (offset > 0) {
      values.push(offset)
      offsetSql = ` offset ${String.fromCharCode(36)}${values.length}`
    }
    const whereSql = where.length ? `where ${where.join(' and ')}` : ''
    const testAccountColumn = await testAccountColumnSql()

    const rows = await queryRows(
      `select
         p.id as profile_id,
         p.full_name,
         p.slug,
         p.headline,
         p.avatar_path,
         p.account_status::text as account_status,
         ia.email,
         ia.provider_subject,
         logins.login_methods,
         logins.login_kinds,
         exists (
           select 1
           from public.user_roles target_admin
           where target_admin.user_id = p.id
             and target_admin.role::text = 'administrator'
         ) as is_administrator,
         p.created_at,
         p.updated_at,
         ${testAccountColumn}
       from public.profiles p
       ${ADMIN_USER_IDENTITY_JOINS_SQL}
       ${whereSql}
       order by
         case p.account_status::text
           when 'suspended' then 0
           when 'restricted' then 1
           when 'active' then 2
           else 3
         end,
         p.updated_at desc,
         p.id asc
       limit ${limitParameter}${offsetSql}`,
      values,
    ) as AdminUserRow[]

    return rows.map(mapAdminUser)
  }

  async function getAdminUser(adminId: string, profileId: string): Promise<AdminUserSummary | null> {
    await requirePlatformAdministrator(queryRows, adminId)
    const testAccountColumn = await testAccountColumnSql()
    const rows = await queryRows(
      `select
         p.id as profile_id,
         p.full_name,
         p.slug,
         p.headline,
         p.avatar_path,
         p.account_status::text as account_status,
         ia.email,
         ia.provider_subject,
         logins.login_methods,
         logins.login_kinds,
         exists (
           select 1
           from public.user_roles target_admin
           where target_admin.user_id = p.id
             and target_admin.role::text = 'administrator'
         ) as is_administrator,
         p.created_at,
         p.updated_at,
         ${testAccountColumn}
       from public.profiles p
       ${ADMIN_USER_IDENTITY_JOINS_SQL}
       where p.id = $1
       limit 1`,
      [profileId],
    ) as AdminUserRow[]
    return rows[0] ? mapAdminUser(rows[0]) : null
  }

  /** Every Cognito user of a member, so account controls reach all of their sign-ins. */
  async function listUserSignIns(adminId: string, profileId: string): Promise<AdminUserSignIn[]> {
    await requirePlatformAdministrator(queryRows, adminId)
    const rows = await queryRows(
      `select provider_subject, provider_username, email
       from public.identity_accounts
       where profile_id = $1 and provider = 'cognito'
       order by created_at asc, id asc`,
      [profileId],
    ) as AdminSignInRow[]
    return rows.flatMap((row) => {
      const username = row.provider_username?.trim() || row.provider_subject?.trim()
      if (!username) return []
      return [{
        username,
        subject: row.provider_subject,
        kind: signInKind(row.provider_username, row.email),
      }]
    })
  }

  async function listUserAccountHistory(
    adminId: string,
    profileId: string,
    limit: number,
  ): Promise<AdminAuditEvent[]> {
    await requirePlatformAdministrator(queryRows, adminId)
    const rows = await queryRows(
      `select
         ae.id,
         ae.actor_id,
         actor.full_name as actor_name,
         actor.slug as actor_slug,
         ae.action,
         ae.target_type,
         ae.target_id,
         ae.metadata,
         ae.created_at
       from public.audit_events ae
       left join public.profiles actor on actor.id = ae.actor_id
       where ae.target_type = 'user_account'
         and ae.target_id = $1
       order by ae.created_at desc, ae.id desc
       limit $2`,
      [profileId, Math.min(Math.max(Math.trunc(limit), 1), 100)],
    ) as AuditEventRow[]

    return rows.map((row) => ({
      id: row.id,
      actor: {
        id: row.actor_id ?? null,
        fullName: row.actor_name ?? 'System',
        slug: row.actor_slug ?? null,
      },
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
      createdAt: row.created_at,
    }))
  }

  async function setUserAccountStatus(
    adminId: string,
    profileId: string,
    nextStatus: Extract<AdminUserStatus, 'active' | 'suspended'>,
    reason: string,
  ) {
    return transaction(async (txQuery) => {
      await requirePlatformAdministrator(txQuery, adminId, true)
      if (adminId === profileId) throw new Error('admin_user_self_action_forbidden')

      const rows = await txQuery(
        `select
           p.id as profile_id,
           p.full_name,
           p.slug,
           p.headline,
           p.account_status::text as account_status,
           ia.email,
           ia.provider_subject,
           logins.login_methods,
           logins.login_kinds,
           exists (
             select 1
             from public.user_roles target_admin
             where target_admin.user_id = p.id
               and target_admin.role::text = 'administrator'
           ) as is_administrator,
           p.created_at,
           p.updated_at
         from public.profiles p
         ${ADMIN_USER_IDENTITY_JOINS_SQL}
         where p.id = $1
         for update of p`,
        [profileId],
      ) as AdminUserRow[]
      const target = rows[0]
      if (!target) throw new Error('admin_user_not_found')
      if (target.is_administrator) throw new Error('admin_user_target_administrator_forbidden')

      const previousStatus = adminUserStatus(target.account_status)
      if (previousStatus === 'deletion_requested') throw new Error('admin_user_deleted')
      if (nextStatus === 'suspended' && previousStatus === 'suspended') return true
      if (nextStatus === 'active' && previousStatus !== 'suspended') {
        throw new Error('admin_user_restore_forbidden')
      }

      await txQuery(
        `update public.profiles
         set account_status = $2::public.account_status,
             updated_at = now()
         where id = $1`,
        [profileId, nextStatus],
      )

      const action = nextStatus === 'suspended' ? 'account.suspended' : 'account.restored'
      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, $2, 'user_account', $3, $4::jsonb)`,
        [
          adminId,
          action,
          profileId,
          JSON.stringify({
            reason: reason.trim(),
            previousStatus,
            nextStatus,
          }),
        ],
      )
      return true
    })
  }

  /**
   * Test / tutorial accounts (migration 0125): a platform administrator marks (or unmarks) an account. A marked account
   * still signs in and uses everything; other members cannot find it (people search, suggestions, pickers, community
   * member lists, the sitemap, member counts). Written to the account's history in the audit log with the reason. A
   * marked account also leaves everyone's precomputed People you may know at once (the read path re-checks it too).
   * Returns false when the account was already in that state (nothing written).
   */
  async function setUserTestAccount(adminId: string, profileId: string, testAccount: boolean, reason: string) {
    if (!await testAccountColumnReady()) throw new TestAccountFlagMissingError()
    return transaction(async (txQuery) => {
      await requirePlatformAdministrator(txQuery, adminId, true)
      const rows = await txQuery(
        `select p.account_status::text as account_status, p.is_test_account
         from public.profiles p
         where p.id = $1
         for update of p`,
        [profileId],
      ) as Array<QueryResultRow & { account_status: string; is_test_account: boolean | null }>
      const target = rows[0]
      if (!target) throw new Error('admin_user_not_found')
      if (target.account_status === 'deletion_requested') throw new Error('admin_user_deleted')
      const previous = target.is_test_account === true
      if (previous === testAccount) return false

      await txQuery(`update public.profiles set is_test_account = $2 where id = $1`, [profileId, testAccount])
      if (testAccount) await txQuery(`delete from public.people_suggestions where candidate_id = $1`, [profileId])
      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, $2, 'user_account', $3, $4::jsonb)`,
        [
          adminId,
          testAccount ? 'account.marked_as_test' : 'account.unmarked_as_test',
          profileId,
          JSON.stringify({ reason: reason.trim(), previousTestAccount: previous, testAccount }),
        ],
      )
      return true
    })
  }

  async function recordUserDeletionAudit(adminId: string, profileId: string, reason: string) {
    await requirePlatformAdministrator(queryRows, adminId)
    await queryRows(
      `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
       values ($1, 'account.permanently_deleted', 'user_account', $2, $3::jsonb)`,
      [
        adminId,
        profileId,
        JSON.stringify({
          reason: reason.trim(),
          nextStatus: 'deletion_requested',
        }),
      ],
    )
    return true
  }

  /**
   * Every organization on Sea N Shore, newest first, for the admin directory.
   * One query: owner, member count, plan and application status come from
   * lateral joins, and the total comes from a window count.
   */
  async function listOrganizations(adminId: string, input: AdminOrganizationDirectorySearch): Promise<AdminOrganizationDirectoryPage> {
    const scope = await resolveAdminScope(queryRows, adminId)
    const hasClaimStatus = await hasClaimStatusColumn()
    const withCountries = await countryColumnsReady()
    const derivedClaimStatus = `case when org_owner.owner_id is null then 'unclaimed' else 'claimed' end`
    const claimStatusSql = hasClaimStatus ? `coalesce(c.claim_status::text, ${derivedClaimStatus})` : derivedClaimStatus

    const values: unknown[] = []
    const parameter = () => String.fromCharCode(36) + values.length
    const where: string[] = []
    const normalizedQuery = input.query.trim().toLowerCase()
    if (normalizedQuery) {
      values.push(likePattern(normalizedQuery))
      const search = parameter()
      where.push(`(
        lower(c.name) like ${search} escape '\\'
        or lower(c.slug) like ${search} escape '\\'
        or lower(coalesce(org_owner.owner_name, '')) like ${search} escape '\\'
        or lower(coalesce(oa.official_email, '')) like ${search} escape '\\'
        or exists (select 1 from unnest(c.office_locations) as office(location) where lower(office.location) like ${search} escape '\\')
      )`)
    }
    switch (input.status) {
      case 'verified':
        where.push(`coalesce(c.is_verified, false) and coalesce(oa.status, '') <> 'suspended'`)
        break
      case 'unclaimed':
        where.push(`${claimStatusSql} = 'unclaimed'`)
        break
      case 'pending':
      case 'changes_requested':
      case 'rejected':
      case 'suspended':
        values.push(input.status)
        where.push(`oa.status = ${parameter()}`)
        break
      default:
        break
    }
    // Round GP: Members by country links here with ?country=PH (or 'unset'). Before 0108 every page is "not set".
    if (input.country && !withCountries) {
      if (input.country !== 'unset') where.push('false')
    } else if (input.country === 'unset') {
      where.push('c.country is null')
    } else if (input.country) {
      values.push(input.country)
      where.push(`c.country = ${parameter()}`)
    }
    // Round GP (Part C): a country admin sees only organizations from their countries (none before 0108).
    if (scope.kind === 'country') {
      if (!withCountries) {
        where.push('false')
      } else {
        values.push(scope.countries)
        where.push(`c.country = any(${parameter()}::text[])`)
      }
    }

    values.push(Math.min(Math.max(Math.trunc(input.limit), 1), 100))
    const limitParameter = parameter()
    values.push(Math.max(Math.trunc(input.offset ?? 0), 0))
    const offsetParameter = parameter()

    const rows = await queryRows(
      `select
         c.id as company_id,
         c.slug,
         c.name,
         c.logo_path,
         c.company_type,
         c.organization_type,
         c.office_locations[1] as location,
         ${withCountries ? 'c.country' : 'null::text as country'},
         coalesce(c.is_verified, false) as verified,
         c.created_at,
         c.closed_at,
         c.closed_reason,
         oa.id as application_id,
         oa.status as application_status,
         org_owner.owner_id,
         org_owner.owner_name,
         org_owner.owner_slug,
         coalesce(org_members.member_count, 0) as member_count,
         (subscription.plan_code is not null) as organization_pro,
         ${claimStatusSql} as claim_status,
         count(*) over () as total_count
       from public.companies c
       left join public.organization_applications oa on oa.company_id = c.id
       left join lateral (
         select p.id as owner_id, p.full_name as owner_name, p.slug as owner_slug
         from public.company_members cm
         join public.profiles p on p.id = cm.user_id
         where cm.company_id = c.id
           and cm.role::text = 'owner'
           and cm.approved_at is not null
         order by cm.approved_at asc, cm.created_at asc
         limit 1
       ) org_owner on true
       left join lateral (
         select count(*)::int as member_count
         from public.company_members cm
         where cm.company_id = c.id
           and cm.approved_at is not null
       ) org_members on true
       left join lateral (
         select s.plan_code
         from public.account_subscriptions s
         where s.company_id = c.id
           and s.plan_code = 'organization_pro'
           and s.status in ('trialing', 'active', 'past_due')
           and (s.current_period_ends_at is null or s.current_period_ends_at > now())
         limit 1
       ) subscription on true
       ${where.length ? `where ${where.join(' and ')}` : ''}
       order by c.created_at desc, c.id asc
       limit ${limitParameter} offset ${offsetParameter}`,
      values,
    ) as OrganizationDirectoryRow[]

    return {
      organizations: rows.map(mapOrganizationDirectoryRow),
      total: rows[0] ? numberValue(rows[0].total_count) : 0,
    }
  }

  async function listOrganizationApplications(userId: string, status: AdminOrganizationStatus): Promise<AdminOrganizationReview[]> {
    const scope = await resolveAdminScope(queryRows, userId)
    const rows = await queryRows(
      `${await organizationReviewSelect()}
       where oa.status = $1
         ${scope.kind === 'country' ? 'and c.country = any($2::text[])' : ''}
       order by oa.submitted_at asc, oa.id asc
       limit 100`,
      scope.kind === 'country' ? [status, scope.countries] : [status],
    ) as OrganizationReviewRow[]
    return rows.map(mapOrganizationReview)
  }

  /**
   * One application for review. A country admin gets organization_out_of_scope for an organization whose country is
   * not one of theirs (or not set), so neither its details nor its review actions reach them.
   */
  async function getOrganizationApplicationReview(userId: string, applicationId: string): Promise<AdminOrganizationReview | null> {
    const scope = await resolveAdminScope(queryRows, userId)
    const rows = await queryRows(
      `${await organizationReviewSelect()}
       where oa.id = $1
       limit 1`,
      [applicationId],
    ) as OrganizationReviewRow[]
    const review = rows[0] ? mapOrganizationReview(rows[0]) : null
    if (review && scope.kind === 'country' && !(review.company.country && scope.countries.includes(review.company.country))) {
      throw new Error('organization_out_of_scope')
    }
    return review
  }

  async function reviewOrganizationApplication(
    adminId: string,
    applicationId: string,
    decision: AdminOrganizationDecision,
    reviewerNote: string | null,
  ) {
    const withCountries = await countryColumnsReady()
    return transaction(async (txQuery) => {
      const scope = await resolveAdminScope(txQuery, adminId, true)

      const lockedRows = await txQuery(
        `select oa.id, oa.company_id, oa.submitted_by, oa.status,
                ${withCountries ? 'c.country' : 'null::text'} as company_country,
                c.name as company_name, c.slug as company_slug
         from public.organization_applications oa
         join public.companies c on c.id = oa.company_id
         where oa.id = $1
         for update of oa`,
        [applicationId],
      ) as LockedOrganizationApplicationRow[]
      const application = lockedRows[0]
      if (!application) throw new Error('organization_application_not_found')
      const companyCountry = application.company_country ?? null
      // Round GP (Part C): a country admin decides only for their countries, and never suspends.
      if (scope.kind === 'country') {
        if (!companyCountry || !scope.countries.includes(companyCountry)) throw new Error('organization_out_of_scope')
        if (decision === 'suspended') throw new Error('admin_forbidden')
      }

      const transitionAllowed = application.status === 'pending'
        ? ['approved', 'changes_requested', 'rejected'].includes(decision)
        : application.status === 'approved' && decision === 'suspended'
      if (!transitionAllowed) throw new Error('organization_review_transition_forbidden')

      if (decision === 'approved') {
        await txQuery(
          `update public.companies
           set is_verified = true,
               verified_at = now(),
               verified_by = $2,
               updated_at = now()
           where id = $1`,
          [application.company_id, adminId],
        )
        await txQuery(
          `update public.company_members
           set approved_at = coalesce(approved_at, now()),
               is_verified = true,
               verified_at = coalesce(verified_at, now()),
               verified_by = $3
           where company_id = $1
             and user_id = $2
             and role::text = 'owner'`,
          [application.company_id, application.submitted_by, adminId],
        )
      } else if (decision === 'suspended') {
        await txQuery(
          `update public.companies
           set is_verified = false,
               verified_at = null,
               verified_by = null,
               updated_at = now()
           where id = $1`,
          [application.company_id],
        )
        await txQuery(
          `update public.company_members
           set is_verified = false,
               verified_at = null,
               verified_by = null
           where company_id = $1`,
          [application.company_id],
        )
      }

      const reviewedRows = await txQuery(
        `update public.organization_applications
         set status = $2,
             reviewed_by = $3,
             reviewed_at = now(),
             admin_review_note = $4,
             updated_at = now()
         where id = $1
         returning reviewed_at`,
        [applicationId, decision, adminId, reviewerNote],
      )

      // Round GP (Part C, Part E helper): who decided (platform or country admin), the section and the country.
      await recordAdminAudit(txQuery, {
        actorId: adminId,
        actorRole: actorRoleFor(scope),
        section: 'organizations',
        country: companyCountry,
        action: `organization.${decision}`,
        targetType: 'organization_application',
        targetId: applicationId,
        metadata: {
          companyId: application.company_id,
          submittedBy: application.submitted_by,
          previousStatus: application.status,
          decision,
          reviewerNote,
        },
      })

      // Round GP (Part C): the applicant hears about approve / reject / changes requested, in the app and by email.
      if (decision === 'approved' || decision === 'rejected' || decision === 'changes_requested') {
        await queueOrganizationReviewNotice(txQuery, {
          applicationId,
          companyId: application.company_id,
          recipientId: application.submitted_by,
          decision,
          reason: reviewerNote,
          companyName: application.company_name ?? '',
          companySlug: application.company_slug ?? '',
          decidedAt: reviewedRows[0]?.reviewed_at ?? new Date().toISOString(),
        })
      }

      return true
    })
  }

  async function listCompanyAccessRequests(
    adminId: string,
    filter: AdminCompanyAccessFilter,
  ): Promise<AdminCompanyAccessRequest[]> {
    // Round GP Part E: a country admin with Access requests sees their countries' organizations only.
    const scope = await resolveSectionScope(queryRows, adminId, 'access', 'view')
    const where = {
      needs_platform: needsPlatformSql('car'),
      with_organization: `(car.status = 'pending' and not ${needsPlatformSql('car')})`,
      approved: `car.status = 'approved'`,
      rejected: `car.status = 'rejected'`,
      cancelled: `car.status = 'cancelled'`,
    }[filter]
    const order = filter === 'needs_platform' || filter === 'with_organization'
      ? 'car.escalated_at asc nulls last, car.requested_at asc, car.id asc'
      : 'car.reviewed_at desc nulls last, car.id asc'
    const rows = await queryRows(
      `select
         car.id as request_id,
         car.status as request_status,
         car.requested_role::text as requested_role,
         car.granted_role::text as granted_role,
         car.request_type,
         car.message,
         car.requested_at,
         car.reviewed_at,
         car.reviewer_note,
         car.decided_via,
         car.escalated_at,
         car.escalation_note,
         reviewer.id as reviewer_id,
         reviewer.full_name as reviewer_name,
         ${activeAuthorityCountSql('car.company_id', 'car.user_id')} as active_authority_count,
         ${organizationSuspendedSql('car.company_id')} as company_suspended,
         c.id as company_id,
         c.name as company_name,
         c.slug as company_slug,
         coalesce(c.is_verified, false) as company_verified,
         p.id as requester_id,
         p.full_name as requester_name,
         p.slug as requester_slug,
         p.headline as requester_headline
       from public.company_access_requests car
       join public.companies c on c.id = car.company_id
       join public.profiles p on p.id = car.user_id
       left join public.profiles reviewer on reviewer.id = car.reviewed_by
       where ${where}
         ${scope.kind === 'country' ? 'and c.country = any($1::text[])' : ''}
       order by ${order}
       limit 100`,
      scope.kind === 'country' ? [scope.countries] : [],
    ) as CompanyAccessRequestRow[]
    return rows.map(mapCompanyAccessRequest)
  }

  async function countCompanyAccessRequests(adminId: string): Promise<Record<AdminCompanyAccessFilter, number>> {
    const scope = await resolveSectionScope(queryRows, adminId, 'access', 'view')
    const rows = await queryRows(
      `select
         count(*) filter (where ${needsPlatformSql('car')}) as needs_platform,
         count(*) filter (where car.status = 'pending' and not ${needsPlatformSql('car')}) as with_organization,
         count(*) filter (where car.status = 'approved') as approved,
         count(*) filter (where car.status = 'rejected') as rejected,
         count(*) filter (where car.status = 'cancelled') as cancelled
       from public.company_access_requests car
       ${scope.kind === 'country' ? 'join public.companies c on c.id = car.company_id where c.country = any($1::text[])' : ''}`,
      scope.kind === 'country' ? [scope.countries] : [],
    ) as Array<QueryResultRow & Record<AdminCompanyAccessFilter, unknown>>
    const row = rows[0] ?? {}
    return {
      needs_platform: numberValue(row.needs_platform),
      with_organization: numberValue(row.with_organization),
      approved: numberValue(row.approved),
      rejected: numberValue(row.rejected),
      cancelled: numberValue(row.cancelled),
    }
  }

  /**
   * Platform decision on an access request. Only allowed under the fallback
   * rules; decideAccessRequestWithQuery re-checks them against locked rows and
   * writes the audit entry.
   */
  async function reviewCompanyAccessRequest(
    adminId: string,
    requestId: string,
    decision: AdminCompanyAccessDecision,
    reviewerNote: string | null,
    grantedRole: AdminCompanyAccessRole | null = null,
  ) {
    return transaction(async (txQuery) => {
      const scope = await resolveSectionScope(txQuery, adminId, 'access', 'act', { lock: true })
      await decideAccessRequestWithQuery(txQuery, adminId, {
        requestId,
        decision,
        grantedRole,
        note: reviewerNote,
        countryAdmin: scope.kind === 'country' ? { countries: scope.countries } : null,
      })
      return true
    })
  }

  /** Round GP: the organization an administrator is setting a country for (name, slug, current country). */
  async function getOrganizationCountryTarget(adminId: string, companyId: string): Promise<AdminOrganizationCountryTarget | null> {
    await requirePlatformAdministrator(queryRows, adminId)
    if (!await countryColumnsReady()) throw new CountrySchemaMissingError()
    const rows = await queryRows(
      `select c.id, c.slug, c.name, c.country, oa.id as application_id
       from public.companies c
       left join public.organization_applications oa on oa.company_id = c.id
       where c.id = $1
       limit 1`,
      [companyId],
    )
    const row = rows[0]
    if (!row) return null
    return {
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      country: typeof row.country === 'string' ? row.country : null,
      applicationId: typeof row.application_id === 'string' ? row.application_id : null,
    }
  }

  /**
   * Round GP: a platform administrator sets (or clears) an organization's country. Written to the audit trail with
   * the previous and new country. False when the organization does not exist.
   */
  async function setOrganizationCountry(adminId: string, companyId: string, country: string | null): Promise<boolean> {
    if (!await countryColumnsReady()) throw new CountrySchemaMissingError()
    return transaction(async (txQuery) => {
      await requirePlatformAdministrator(txQuery, adminId, true)
      const rows = await txQuery(`select country from public.companies where id = $1 for update`, [companyId])
      const current = rows[0]
      if (!current) return false
      const previous = typeof current.country === 'string' ? current.country : null
      if (previous === country) return true
      await txQuery(`update public.companies set country = $2, updated_at = now() where id = $1`, [companyId, country])
      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, 'organization.country_set', 'company', $2, $3::jsonb)`,
        [adminId, companyId, JSON.stringify({ previousCountry: previous, country })],
      )
      return true
    })
  }

  /** Organization closure (0116): the organization, its closure and whether a Cashfree subscription is still live. */
  async function getOrganizationClosureTarget(adminId: string, companyId: string): Promise<AdminOrganizationClosureTarget | null> {
    await requirePlatformAdministrator(queryRows, adminId)
    const rows = await queryRows(
      `select c.id, c.slug, c.name, c.closed_at, c.closed_reason,
              exists (
                select 1 from public.subscription_checkouts checkout
                where checkout.company_id = c.id and ${liveCashfreeCheckoutSql('checkout')}
              ) as has_live_subscription
       from public.companies c
       where c.id = $1
       limit 1`,
      [companyId],
    )
    const row = rows[0]
    if (!row) return null
    return {
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      closure: organizationClosureFromRow(row),
      hasLiveSubscription: row.has_live_subscription === true,
    }
  }

  /**
   * Organization closure (0116): a platform administrator closes an organization. It is hidden from every public
   * page, listing and search, and its workspace is closed; nothing is deleted. Refused while one of its Cashfree
   * subscriptions is still live (organization_live_subscription): auto-renew must be turned off first. Written to the
   * audit log with the reason. Returns the slug so the caller can refresh its public pages.
   */
  async function closeOrganization(adminId: string, companyId: string, reason: string): Promise<{ slug: string }> {
    return transaction(async (txQuery) => {
      await requirePlatformAdministrator(txQuery, adminId, true)
      const rows = await txQuery(`select id, slug, closed_at from public.companies where id = $1 for update`, [companyId])
      const company = rows[0]
      if (!company) throw new Error('organization_not_found')
      if (company.closed_at) throw new Error('organization_already_closed')
      const live = await txQuery(
        `select 1 from public.subscription_checkouts checkout
         where checkout.company_id = $1 and ${liveCashfreeCheckoutSql('checkout')}
         limit 1`,
        [companyId],
      )
      if (live.length) throw new Error('organization_live_subscription')
      await txQuery(
        `update public.companies
         set closed_at = now(), closed_by = $2, closed_reason = $3
         where id = $1 and closed_at is null`,
        [companyId, adminId, reason],
      )
      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, 'organization.closed', 'company', $2, $3::jsonb)`,
        [adminId, companyId, JSON.stringify({ reason, source: 'admin' })],
      )
      await txQuery(
        `update public.search_documents set visibility = 'hidden', updated_at = now() where kind = 'org' and entity_id = $1`,
        [companyId],
      )
      return { slug: String(company.slug) }
    })
  }

  /**
   * Organization closure (0116): undoes a closure. The page, listings and workspace come back as they were; the
   * search entry is rebuilt by the same function the search trigger uses. Written to the audit log with the reason.
   */
  async function reopenOrganization(adminId: string, companyId: string, reason: string): Promise<{ slug: string }> {
    return transaction(async (txQuery) => {
      await requirePlatformAdministrator(txQuery, adminId, true)
      const rows = await txQuery(`select id, slug, closed_at from public.companies where id = $1 for update`, [companyId])
      const company = rows[0]
      if (!company) throw new Error('organization_not_found')
      if (!company.closed_at) throw new Error('organization_not_closed')
      await txQuery(
        `update public.companies set closed_at = null, closed_by = null, closed_reason = null where id = $1`,
        [companyId],
      )
      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, 'organization.reopened', 'company', $2, $3::jsonb)`,
        [adminId, companyId, JSON.stringify({ reason, source: 'admin' })],
      )
      await txQuery(`select public.search_refresh_orgs(array[$1]::uuid[])`, [companyId])
      return { slug: String(company.slug) }
    })
  }

  return {
    isPlatformAdministrator,
    getAdminDashboardMetrics,
    listOtherRoleTexts,
    listModerationCases,
    listAuditEvents,
    moderateContent,
    listDeletedPosts,
    restoreDeletedPost,
    searchUsers,
    countUsers,
    getAdminUser,
    listUserSignIns,
    listUserAccountHistory,
    setUserAccountStatus,
    setUserTestAccount,
    recordUserDeletionAudit,
    listOrganizations,
    listOrganizationApplications,
    getOrganizationApplicationReview,
    reviewOrganizationApplication,
    listCompanyAccessRequests,
    countCompanyAccessRequests,
    reviewCompanyAccessRequest,
    getOrganizationCountryTarget,
    setOrganizationCountry,
    getOrganizationClosureTarget,
    closeOrganization,
    reopenOrganization,
    resolveAdminScope: (userId: string) => resolveAdminScope(queryRows, userId),
    listCountryEvents,
  }
}

export type AdminRepository = ReturnType<typeof createAdminRepository>

export const adminRepository = createAdminRepository()
