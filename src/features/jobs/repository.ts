import { parseHeadOffice, type HeadOfficeAddress } from '@/features/organizations/head-office'
import type { QueryResultRow } from 'pg'
import { candidateCredentialsSql } from './candidate-credentials-sql'
import { query as databaseQuery } from '@/lib/db/client'
import { planVisibleSql } from '@/features/billing/plan-visibility'
import type { JobApplicationCvReference } from './application-media'
import { APPLICANT_WITHDRAWABLE_STATUSES } from './application-status'
import { departmentRoleKeys, jobDepartmentDisplay, jobDepartmentKeys, jobRankDisplay, roleByKey, rolesFor } from '@/features/roles/taxonomy'
import { PERSONAS } from '@/features/profiles/persona'
import { matchPersonaSql } from '@/features/roles/sql'
import { urgentActiveSql } from './urgent'
import { vesselFilterCodes, vesselTypeCodes } from '@/features/taxonomy/maritime-taxonomy'
import type {
  JobAlert,
  JobApplication,
  JobApplicationEvent,
  JobApplicationJobState,
  JobApplicationStatus,
  JobCandidateProfile,
  JobListing,
  JobSalaryPeriod,
  JobSearchFilters,
} from './types'

type JobsQuery = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

type JobRow = QueryResultRow & {
  id: string
  title: string
  company_name: string
  company_id: string | null
  company_slug: string | null
  company_logo_path: string | null
  company_location?: string | null
  company_head_office?: unknown
  company_country?: string | null
  company_type?: string | null
  company_verified: boolean | null
  recruiter_verified: boolean | null
  location: string | null
  summary: string
  description: string
  requirements: string | null
  apply_until: string | Date | null
  created_at: string | Date
  published_at: string | Date | null
  job_domain: string | null
  department: string | null
  rank: string | null
  vessel_types: string[] | null
  experience_min_years: string | number | null
  experience_max_years: string | number | null
  joining_from: string | Date | null
  joining_until: string | Date | null
  salary_min: string | number | null
  salary_max: string | number | null
  salary_currency: string | null
  salary_period: string | null
  sailing_regions: string[] | null
  urgent: boolean | null
  easy_apply: boolean | null
  certificate_requirements: string[] | null
  visa_requirements: string[] | null
  department_key?: string | null
  accepted_role_keys?: string[] | null
  role_other_text?: string | null
  min_match_to_apply?: string | number | null
  vessel_type_codes?: string[] | null
  certificate_list?: Array<{ name: string; code: string | null; required: boolean }> | null
  visa_list?: Array<{ name: string; required: boolean }> | null
}

type ApplicationEventRow = {
  id: string | number
  status: JobApplicationStatus
  note: string | null
  created_at: string
}

type ApplicationRow = QueryResultRow & {
  id: string
  status: JobApplicationStatus
  applied_at: string | Date
  updated_at: string | Date
  cover_note?: string | null
  job_id: string
  title: string
  company_name: string
  location: string | null
  job_state?: string | null
  company_id?: string | null
  company_logo_path?: string | null
  recruiter_profile_id?: string | null
  events: ApplicationEventRow[] | null
}

type CandidateRow = QueryResultRow & {
  persona?: string | null
  role_key?: string | null
  role_other_text?: string | null
  cadet_stage_key?: string | null
  target_role_key?: string | null
  headline?: string | null
  occupation_text?: string | null
  experience_titles?: string[] | null
  rank: string | null
  sailing_experience_years: string | number | null
  vessel_types: string[] | null
  trading_areas: string[] | null
  availability: string | null
  shore_career_preference: boolean | null
  skills: string[] | null
  credentials: Array<{ name: string; expires_at: string | null; verified: boolean; code?: string | null }> | null
  visas: string[] | null
  location?: string | null
  available_from?: string | Date | null
  vessel_type_codes?: string[] | null
  experiences?: Array<{ track: string; rank_code: string | null; vessel_type_code: string | null; started_on: string | null; ended_on: string | null }> | null
}

type AlertRow = QueryResultRow & {
  id: string
  name: string
  filters: JobSearchFilters
  frequency: 'instant' | 'daily' | 'weekly'
  enabled: boolean
  created_at: string
}

function numberOrNull(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function salaryPeriod(value: string | null): JobSalaryPeriod | null {
  return value === 'day' || value === 'month' || value === 'year' ? value : null
}

function dateOnlyValue(value: string | Date | null | undefined): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10)
  }
  const normalized = value.trim()
  const match = normalized.match(/^(\d{4}-\d{2}-\d{2})/)
  return match?.[1] ?? null
}

function timestampValue(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value
}

function nullableTimestampValue(value: string | Date | null | undefined): string | null {
  return value === null || value === undefined ? null : timestampValue(value)
}

function mapJob(row: JobRow): JobListing {
  return {
    id: row.id,
    title: row.title,
    companyName: row.company_name,
    companyId: row.company_id ?? null,
    companySlug: row.company_slug ?? null,
    companyLogoPath: row.company_logo_path ?? null,
    companyLocation: row.company_location ?? null,
    companyAddress: companyAddress(row.company_head_office, row.company_country),
    companyType: row.company_type ?? null,
    companyVerified: Boolean(row.company_verified),
    recruiterVerified: Boolean(row.recruiter_verified),
    location: row.location,
    summary: row.summary,
    description: row.description,
    requirements: row.requirements,
    applyUntil: dateOnlyValue(row.apply_until),
    createdAt: timestampValue(row.created_at),
    publishedAt: nullableTimestampValue(row.published_at),
    domain: row.job_domain === 'shore' ? 'shore' : 'sea',
    // Round 12: taxonomy labels when the job has keys, else its old text.
    department: jobDepartmentDisplay({ departmentKey: row.department_key, department: row.department }),
    rank: jobRankDisplay({ acceptedRoleKeys: row.accepted_role_keys, roleOtherText: row.role_other_text, rank: row.rank }),
    vesselTypes: Array.isArray(row.vessel_types) ? row.vessel_types : [],
    experienceMinYears: numberOrNull(row.experience_min_years),
    experienceMaxYears: numberOrNull(row.experience_max_years),
    joiningFrom: dateOnlyValue(row.joining_from),
    joiningUntil: dateOnlyValue(row.joining_until),
    salaryMin: numberOrNull(row.salary_min),
    salaryMax: numberOrNull(row.salary_max),
    salaryCurrency: row.salary_currency ?? null,
    salaryPeriod: salaryPeriod(row.salary_period),
    regions: Array.isArray(row.sailing_regions) ? row.sailing_regions : [],
    certificateRequirements: Array.isArray(row.certificate_requirements) ? row.certificate_requirements : [],
    visaRequirements: Array.isArray(row.visa_requirements) ? row.visa_requirements : [],
    urgent: Boolean(row.urgent),
    easyApply: row.easy_apply !== false,
    departmentKey: row.department_key ?? null,
    acceptedRoleKeys: Array.isArray(row.accepted_role_keys) ? row.accepted_role_keys : [],
    roleOtherText: row.role_other_text ?? null,
    minMatchToApply: minMatchValue(row.min_match_to_apply),
    vesselTypeCodes: Array.isArray(row.vessel_type_codes) ? row.vessel_type_codes : [],
    ...(Array.isArray(row.certificate_list) ? { certificateList: row.certificate_list.map((item) => ({ name: item.name, code: item.code ?? null, required: item.required !== false })) } : {}),
    ...(Array.isArray(row.visa_list) ? { visaList: row.visa_list.map((item) => ({ name: item.name, required: item.required !== false })) } : {}),
  }
}

/** A stored minimum match; 70 (the default) when the column is not there yet. */
function minMatchValue(value: string | number | null | undefined): number {
  const parsed = numberOrNull(value ?? null)
  return parsed === null ? 70 : Math.min(100, Math.max(0, Math.round(parsed)))
}

function mapEvent(row: ApplicationEventRow): JobApplicationEvent {
  return {
    id: String(row.id),
    status: row.status,
    note: row.note ?? null,
    createdAt: row.created_at,
  }
}

function applicationJobState(value: string | null | undefined): JobApplicationJobState {
  return value === 'open' || value === 'removed' ? value : 'closed'
}

function mapApplication(row: ApplicationRow): JobApplication {
  return {
    id: row.id,
    status: row.status,
    appliedAt: timestampValue(row.applied_at),
    updatedAt: timestampValue(row.updated_at),
    coverNote: row.cover_note ?? null,
    events: Array.isArray(row.events) ? row.events.map(mapEvent) : [],
    job: {
      id: row.job_id,
      title: row.title,
      companyName: row.company_name,
      location: row.location,
      state: applicationJobState(row.job_state),
      companyId: row.company_id ?? null,
      companyLogoPath: row.company_logo_path ?? null,
      recruiterProfileId: row.recruiter_profile_id ?? null,
    },
  }
}

/** SEO round 1 (2b): the head office, with the organization's country when the address names none. */
function companyAddress(headOffice: unknown, country: string | null | undefined): HeadOfficeAddress | null {
  const address = parseHeadOffice(headOffice) ?? {}
  const fallback = parseHeadOffice({ country })?.country
  const merged = address.country || !fallback ? address : { ...address, country: fallback }
  return Object.keys(merged).length ? merged : null
}

const JOB_COLUMNS = `
    j.id,
    j.title,
    coalesce(c.name, j.company_name) as company_name,
    j.company_id,
    c.slug as company_slug,
    c.logo_path as company_logo_path,
    c.office_locations[1] as company_location,
    c.organization_details -> 'headOffice' as company_head_office,
    c.country as company_country,
    c.company_type,
    coalesce(c.is_verified, false) as company_verified,
    case
      when j.company_id is null then exists (
        select 1
        from public.feature_verifications fv
        where fv.profile_id = j.created_by_user_id
          and fv.verification_type = 'recruiter'
          and fv.status = 'approved'
      )
      else coalesce(cm.is_verified, false)
    end as recruiter_verified,
    j.location,
    j.summary,
    j.description,
    j.requirements,
    j.apply_until,
    j.created_at,
    j.published_at,
    j.job_domain,
    j.department,
    j.rank,
    j.vessel_types,
    j.experience_min_years,
    j.experience_max_years,
    j.joining_from,
    j.joining_until,
    j.salary_min,
    j.salary_max,
    j.salary_currency,
    j.salary_period,
    j.sailing_regions,
    ${urgentActiveSql('j')} as urgent,
    j.easy_apply,
    j.department_key,
    j.accepted_role_keys,
    j.role_other_text,
    j.min_match_to_apply,
    coalesce((
      select array_agg(r.certificate_name order by r.certificate_name)
      from public.job_certificate_requirements r
      where r.job_id = j.id and r.required = true
    ), '{}'::text[]) as certificate_requirements,
    coalesce((
      select array_agg(v.visa_name order by v.visa_name)
      from public.job_visa_requirements v
      where v.job_id = j.id and v.required = true
    ), '{}'::text[]) as visa_requirements,
    j.vessel_type_codes,
    coalesce((
      select json_agg(json_build_object('name', r.certificate_name, 'code', r.certificate_type_code, 'required', r.required)
                      order by r.required desc, r.certificate_name)
      from public.job_certificate_requirements r
      where r.job_id = j.id
    ), '[]'::json) as certificate_list,
    coalesce((
      select json_agg(json_build_object('name', v.visa_name, 'required', v.required) order by v.required desc, v.visa_name)
      from public.job_visa_requirements v
      where v.job_id = j.id
    ), '[]'::json) as visa_list
` as const

const JOB_FROM = `
  from public.jobs j
  left join public.companies c on c.id = j.company_id
  left join public.company_members cm
    on cm.company_id = j.company_id and cm.user_id = j.created_by_user_id
` as const

const JOB_SELECT = `select ${JOB_COLUMNS} ${JOB_FROM}` as const

/**
 * Discovery shows every live job that has not been deleted. Jobs past their apply-by date stay
 * discoverable (the card and detail page say applications are closed); isAcceptingApplications
 * decides whether someone can still apply.
 */
const JOB_PLAN_VISIBLE = planVisibleSql('job', 'j')

/**
 * Also hides the jobs of an owner whose Creator Pro / Organization Pro ended (kept, and
 * back on renewal; see billing/plan-visibility). Applicants still see their applications.
 */
const OPEN_JOB_WHERE = `j.status = 'published'
         and j.deleted_at is null
         and ${JOB_PLAN_VISIBLE}`

/**
 * Round H (H2): still taking applications. The apply-by date has not passed, and the joining window
 * (joining-until, else the joining date) has not passed either: such jobs close by themselves.
 */
export const JOB_ACCEPTING_SQL = `(j.apply_until is null or j.apply_until >= current_date)
         and (coalesce(j.joining_until, j.joining_from) is null or coalesce(j.joining_until, j.joining_from) >= current_date)`

/** Round H (H2): what members can find and apply to; the admin overview counts the same jobs. */
export const LIVE_JOB_SQL = `${OPEN_JOB_WHERE}
         and ${JOB_ACCEPTING_SQL}`

/** Lower-case labels and synonyms of these rank keys, to match older jobs that only have rank text. */
function legacyRankTexts(keys: readonly string[]): string[] {
  return [...new Set(keys.flatMap((key) => {
    const role = roleByKey(key)
    if (!role || role.other) return [key.toLocaleLowerCase()]
    return [role.label, ...role.synonyms].map((text) => text.toLocaleLowerCase())
  }))]
}

function normalizeLower(values: readonly string[]) {
  return values.map((value) => value.toLocaleLowerCase())
}

/** Round G (G3): matching v2 inputs for a candidate (`p` profiles, `mp` maritime_profiles). */
export const CANDIDATE_V2_COLUMNS = `p.location,
         mp.available_from,
         mp.vessel_type_codes,
         coalesce((
           select json_agg(json_build_object(
             'track', pe.track, 'rank_code', pe.rank_code, 'vessel_type_code', pe.vessel_type_code,
             'started_on', pe.started_on, 'ended_on', case when pe.is_current then null else pe.ended_on end
           ) order by pe.started_on desc nulls last)
           from public.profile_experiences pe
           where pe.profile_id = p.id
         ), '[]'::json) as experiences`

export function mapCandidateV2(row: Pick<CandidateRow, 'location' | 'available_from' | 'vessel_type_codes' | 'experiences'>) {
  return {
    location: row.location ?? null,
    availableFrom: dateOnlyValue(row.available_from ?? null),
    vesselTypeCodes: Array.isArray(row.vessel_type_codes) ? row.vessel_type_codes : [],
    experiences: Array.isArray(row.experiences)
      ? row.experiences.map((experience) => ({
          track: experience.track,
          rankCode: experience.rank_code ?? null,
          vesselTypeCode: experience.vessel_type_code ?? null,
          startedOn: experience.started_on ? String(experience.started_on).slice(0, 10) : null,
          endedOn: experience.ended_on ? String(experience.ended_on).slice(0, 10) : null,
        }))
      : [],
  }
}

/** Everything the job match reads about a candidate (`p` profiles, `mp` maritime_profiles). */
export const CANDIDATE_PROFILE_COLUMNS = `
         ${matchPersonaSql('p')} as persona,
         p.role_key,
         p.role_other_text,
         p.cadet_stage_key,
         p.target_role_key,
         p.headline,
         p.occupation_text,
         coalesce((
           select array_agg(pe.title order by pe.sort_order, pe.title)
           from public.profile_experiences pe
           where pe.profile_id = p.id and pe.track in ('shore_role', 'other_maritime')
         ), '{}'::text[]) as experience_titles,
         mp.rank,
         mp.sailing_experience_years,
         mp.vessel_types,
         mp.trading_areas,
         mp.availability,
         mp.shore_career_preference,
         coalesce((
           select array_agg(ps.skill order by ps.skill)
           from public.profile_skills ps
           where ps.user_id = p.id
         ), '{}'::text[]) as skills,
         ${candidateCredentialsSql('p')} as credentials,
         coalesce((
           select array_agg(pv.visa_type order by pv.visa_type)
           from public.profile_visas pv
           where pv.profile_id = p.id
             and pv.verification_state <> 'rejected'
             and (pv.expires_on is null or pv.expires_on >= current_date)
         ), '{}'::text[]) as visas,
         ${CANDIDATE_V2_COLUMNS}`

export function mapCandidateProfileRow(row: CandidateRow): JobCandidateProfile {
  return {
    persona: PERSONAS.find((persona) => persona === row.persona) ?? null,
    roleKey: row.role_key ?? null,
    roleOtherText: row.role_other_text ?? null,
    cadetStageKey: row.cadet_stage_key ?? null,
    targetRoleKey: row.target_role_key ?? null,
    headline: row.headline ?? null,
    occupationText: row.occupation_text ?? null,
    experienceTitles: Array.isArray(row.experience_titles) ? row.experience_titles : [],
    rank: row.rank ?? null,
    sailingExperienceYears: numberOrNull(row.sailing_experience_years),
    vesselTypes: Array.isArray(row.vessel_types) ? row.vessel_types : [],
    tradingAreas: Array.isArray(row.trading_areas) ? row.trading_areas : [],
    availability: row.availability ?? null,
    shoreCareerPreference: Boolean(row.shore_career_preference),
    skills: Array.isArray(row.skills) ? row.skills : [],
    certificates: Array.isArray(row.credentials)
      ? row.credentials.map((credential) => ({
          name: credential.name,
          expiresAt: credential.expires_at ?? null,
          verified: Boolean(credential.verified),
          code: credential.code ?? null,
        }))
      : [],
    visas: Array.isArray(row.visas) ? row.visas : [],
    ...mapCandidateV2(row),
  }
}

export type { CandidateRow as JobCandidateRow }

/**
 * Round H (H5): `liveOnly` leaves out published jobs past their apply-by date or joining window.
 *
 * Mobile app (API v1): `afterJobId` is a keyset position for the newest-first list (sort 'recent' only): jobs that
 * come after that job in the same order. The position is read from the job row itself, so the timestamps compare at
 * full precision. It only narrows the list; every visibility rule above still applies.
 */
export type JobSearchOptions = { liveOnly?: boolean; afterJobId?: string }

export type JobPoolOptions = {
  viewerId: string
  departmentKeys: string[]
  rankBandKeys: string[]
  vesselCodes: string[]
}

export function createJobsRepository(input: { query?: JobsQuery } = {}) {
  const queryRows: JobsQuery = input.query ?? ((text, values) => databaseQuery(text, values))

  async function listPublishedJobs(limit: number): Promise<JobListing[]> {
    const rows = await queryRows(
      `${JOB_SELECT}
       where ${OPEN_JOB_WHERE}
       order by j.created_at desc, j.id desc
       limit $1`,
      [limit],
    ) as JobRow[]
    return rows.map(mapJob)
  }

  /**
   * `pool` (round G, G3): the Jobs for you pool. Open jobs only (not past apply-by), without the
   * member's "Not interested" jobs, ordered by the SQL prefilter (same department, then rank band,
   * then vessel group, then newest) and capped at JOB_WEIGHTS.pool.maxScored for scoring in the app.
   */
  async function searchJobs(filters: JobSearchFilters, limit = 60, offset = 0, pool?: JobPoolOptions, options: JobSearchOptions = {}): Promise<JobListing[]> {
    const values: unknown[] = []
    const where: string[] = [OPEN_JOB_WHERE]
    const bind = (value: unknown) => {
      values.push(value)
      return `$${values.length}`
    }

    if (filters.mode === 'sea' || filters.mode === 'shore') {
      where.push(`j.job_domain = ${bind(filters.mode)}`)
    }
    if (filters.query) {
      const queryParam = bind(filters.query)
      where.push(`to_tsvector(
        'simple'::regconfig,
        coalesce(j.title, '') || ' ' || coalesce(j.company_name, '') || ' ' || coalesce(j.location, '') || ' ' ||
        coalesce(j.summary, '') || ' ' || coalesce(j.description, '') || ' ' || coalesce(j.requirements, '') || ' ' ||
        coalesce(j.rank, '') || ' ' || coalesce(j.department, '')
      ) @@ websearch_to_tsquery('simple'::regconfig, ${queryParam})`)
    }
    if (filters.department) {
      // Round 12: the department key, or for an older job without one its department or rank text.
      const departmentParam = bind(filters.department)
      const legacyParam = bind(legacyRankTexts(rolesFor(filters.department).map((role) => role.key)))
      // P6: a job that accepts one of this department's ranks as an extra counts under it too.
      const departmentRolesParam = bind(departmentRoleKeys([filters.department]))
      where.push(`(j.department_key = ${departmentParam} or j.accepted_role_keys && ${departmentRolesParam}::text[] or (j.department_key is null and lower(j.rank) = any(${legacyParam}::text[])))`)
    }
    if (filters.ranks.length) {
      const keysParam = bind(filters.ranks)
      const legacyParam = bind(legacyRankTexts(filters.ranks))
      where.push(`(j.accepted_role_keys && ${keysParam}::text[] or (cardinality(j.accepted_role_keys) = 0 and lower(j.rank) = any(${legacyParam}::text[])))`)
    }
    if (filters.vesselTypes.length) {
      // Employers type vessel types by hand ("Panamax Bulk Carrier", "PSV DP2"): match the job's vessel-type codes,
      // which are read from that text the same way as Maritime Match (taxonomy matchVesselTypes), or the exact text.
      where.push(`(j.vessel_types && ${bind(filters.vesselTypes)}::text[] or coalesce(j.vessel_type_codes, '{}'::text[]) && ${bind(vesselFilterCodes(filters.vesselTypes))}::text[])`)
    }
    if (filters.minExperienceYears !== null) {
      where.push(`(j.experience_min_years is null or j.experience_min_years <= ${bind(filters.minExperienceYears)})`)
    }
    if (filters.joiningWithinDays !== null) {
      where.push(`(j.joining_from is null or j.joining_from <= current_date + (${bind(filters.joiningWithinDays)}::int * interval '1 day'))`)
    }
    if (filters.salaryMin !== null) where.push(`(j.salary_max is null or j.salary_max >= ${bind(filters.salaryMin)})`)
    if (filters.salaryMax !== null) where.push(`(j.salary_min is null or j.salary_min <= ${bind(filters.salaryMax)})`)
    if (filters.regions.length) {
      const regionParam = bind(filters.regions)
      where.push(`(j.sailing_regions && ${regionParam}::text[] or 'Worldwide' = any(j.sailing_regions))`)
    }
    if (filters.certificates.length) {
      const certParam = bind(normalizeLower(filters.certificates))
      where.push(`exists (
        select 1 from public.job_certificate_requirements cr
        where cr.job_id = j.id and cr.required = true and lower(cr.certificate_name) = any(${certParam}::text[])
      )`)
    }
    if (filters.verifiedOnly) where.push('coalesce(c.is_verified, false) = true')
    // Round H (H7): urgent lasts 14 days from urgent_since.
    if (filters.urgentOnly) where.push(`j.urgent = true and ${urgentActiveSql('j')}`)
    if (filters.easyApplyOnly) where.push('j.easy_apply = true')
    if (filters.postedWithinDays !== null) {
      where.push(`coalesce(j.published_at, j.created_at) >= now() - (${bind(filters.postedWithinDays)}::int * interval '1 day')`)
    }
    if (filters.postedSince) {
      where.push(`coalesce(j.published_at, j.created_at) > ${bind(filters.postedSince)}::timestamptz`)
    }

    // Round H (H5): the signed-out jobs list shows live jobs only (none past apply-by or joining).
    if (pool || options.liveOnly) where.push(JOB_ACCEPTING_SQL)
    if (options.afterJobId !== undefined) {
      if (pool || filters.sort !== 'recent') throw new Error('job_cursor_needs_recent_sort')
      where.push(`(coalesce(j.published_at, j.created_at), j.id) < (
        select coalesce(after_job.published_at, after_job.created_at), after_job.id
        from public.jobs after_job
        where after_job.id = ${bind(options.afterJobId)}::uuid
      )`)
    }
    if (pool) {
      where.push(`not exists (
        select 1 from public.suggestion_dismissals sd
        where sd.viewer_id = ${bind(pool.viewerId)}::uuid and sd.kind = 'job' and sd.target_id = j.id
          and sd.created_at > now() - interval '180 days'
      )`)
    }

    const orderBy = pool
      ? `(j.department_key = any(${bind(pool.departmentKeys)}::text[]) or j.accepted_role_keys && ${bind(departmentRoleKeys(pool.departmentKeys))}::text[]) desc nulls last,
         (j.accepted_role_keys && ${bind(pool.rankBandKeys)}::text[]) desc nulls last,
         (coalesce(j.vessel_type_codes, '{}'::text[]) && ${bind(pool.vesselCodes)}::text[]) desc,
         coalesce(j.published_at, j.created_at) desc, j.id desc`
      : filters.sort === 'joining'
      ? 'j.joining_from asc nulls last, coalesce(j.published_at, j.created_at) desc, j.id desc'
      : filters.sort === 'salary'
        ? 'coalesce(j.salary_max, j.salary_min) desc nulls last, coalesce(j.published_at, j.created_at) desc, j.id desc'
        : filters.sort === 'recent'
          ? 'coalesce(j.published_at, j.created_at) desc, j.id desc'
          : `${urgentActiveSql('j')} desc, coalesce(c.is_verified, false) desc, coalesce(j.published_at, j.created_at) desc, j.id desc`

    const limitParam = bind(Math.min(Math.max(Math.trunc(limit), 1), pool ? 300 : 100))
    const offsetParam = bind(Math.max(Math.trunc(offset), 0))
    const rows = await queryRows(
      `${JOB_SELECT}
       where ${where.join('\n         and ')}
       order by ${orderBy}
       limit ${limitParam} offset ${offsetParam}`,
      values,
    ) as JobRow[]
    return rows.map(mapJob)
  }

  /** Live jobs posted as one organization, newest first (organization page Jobs tab). */
  async function listPublishedJobsForCompany(companyId: string, limit = 30): Promise<JobListing[]> {
    const rows = await queryRows(
      `${JOB_SELECT}
       where ${OPEN_JOB_WHERE}
         and j.company_id = $1
       order by coalesce(j.published_at, j.created_at) desc, j.id desc
       limit $2`,
      [companyId, Math.min(Math.max(Math.trunc(limit), 1), 100)],
    ) as JobRow[]
    return rows.map(mapJob)
  }

  async function getPublishedJob(jobId: string): Promise<JobListing | null> {
    const rows = await queryRows(
      `${JOB_SELECT}
       where j.id = $1
         and ${OPEN_JOB_WHERE}
       limit 1`,
      [jobId],
    ) as JobRow[]
    return rows[0] ? mapJob(rows[0]) : null
  }

  /**
   * Round H (H5): every live job (LIVE_JOB_SQL: published, not deleted, owner's plan active, still taking
   * applications) for the sitemap, as { id, updatedAt }. Closed, deleted and expired jobs are left out.
   */
  async function listSitemapJobs(limit = 50_000): Promise<Array<{ id: string; updatedAt: string }>> {
    const rows = await queryRows(
      `select j.id, greatest(j.updated_at, j.published_at) as updated_at
       from public.jobs j
       where ${LIVE_JOB_SQL}
       order by coalesce(j.published_at, j.created_at) desc, j.id desc
       limit $1`,
      [Math.min(Math.max(Math.trunc(limit), 1), 50_000)],
    ) as Array<QueryResultRow & { id: string; updated_at: string | Date }>
    return rows.map((row) => ({ id: row.id, updatedAt: timestampValue(row.updated_at) }))
  }

  async function isAcceptingApplications(jobId: string): Promise<boolean> {
    const rows = await queryRows(
      `select exists (
         select 1
         from public.jobs j
         where j.id = $1
           and ${LIVE_JOB_SQL}
       ) as accepting`,
      [jobId],
    ) as Array<QueryResultRow & { accepting: boolean }>
    return Boolean(rows[0]?.accepting)
  }

  /**
   * Round H (H7): how many people applied to a job, for the public range on the job page
   * ("10–25 applicants"). Read-only; withdrawn applications are left out.
   */
  async function countJobApplicants(jobId: string): Promise<number> {
    const rows = await queryRows(
      `select count(*)::int as applicant_count
       from public.job_applications a
       where a.job_id = $1
         and a.status::text <> 'withdrawn'`,
      [jobId],
    ) as Array<QueryResultRow & { applicant_count: string | number | null }>
    return numberOrNull(rows[0]?.applicant_count) ?? 0
  }

  /**
   * Round H (H7): up to `limit` live jobs like this one for the job page: the same rank / role first,
   * then the same department, then a shared vessel type, newest first. Only jobs still taking
   * applications (LIVE_JOB_SQL), never the job itself, and only jobs related in at least one of those ways.
   * Hotfix (Oct 2026): the CTE was called `similar`, a reserved word in PostgreSQL (SIMILAR TO), so every call failed
   * with a syntax error and the job page showed no similar jobs.
   */
  async function listSimilarJobs(job: Pick<JobListing, 'id' | 'acceptedRoleKeys' | 'rank' | 'departmentKey' | 'department' | 'vesselTypes'>, limit = 4): Promise<JobListing[]> {
    const rows = await queryRows(
      `with similar_jobs as (
         select j.id,
                (cardinality($2::text[]) > 0 and coalesce(j.accepted_role_keys, '{}'::text[]) && $2::text[])
                  or coalesce(lower(j.rank) = lower($3::text), false) as same_role,
                coalesce(j.department_key = $4::text, false)
                  or coalesce(j.department_key = any($8::text[]), false)
                  or coalesce(j.accepted_role_keys && $9::text[], false)
                  or coalesce(lower(j.department) = lower($5::text), false) as same_department,
                coalesce(j.vessel_types, '{}'::text[]) && $6::text[]
                  or coalesce(j.vessel_type_codes, '{}'::text[]) && $10::text[] as same_vessel
         from public.jobs j
         where ${LIVE_JOB_SQL}
           and j.id <> $1
       )
       ${JOB_SELECT}
       join similar_jobs s on s.id = j.id
       where s.same_role or s.same_department or s.same_vessel
       order by s.same_role desc, s.same_department desc, s.same_vessel desc,
                coalesce(j.published_at, j.created_at) desc, j.id desc
       limit $7`,
      [
        job.id,
        job.acceptedRoleKeys ?? [],
        job.rank?.trim() || null,
        job.departmentKey ?? null,
        job.department?.trim() || null,
        job.vesselTypes,
        Math.min(Math.max(Math.trunc(limit), 1), 12),
        // P6: the job's department and the departments of its extra ranks; and its department's ranks as extras elsewhere.
        jobDepartmentKeys(job),
        job.departmentKey ? departmentRoleKeys([job.departmentKey]) : [],
        vesselTypeCodes(job.vesselTypes),
      ],
    ) as JobRow[]
    return rows.map(mapJob)
  }

  async function getCandidateProfile(profileId: string): Promise<JobCandidateProfile | null> {
    const rows = await queryRows(
      `select
         ${CANDIDATE_PROFILE_COLUMNS}
       from public.profiles p
       left join public.maritime_profiles mp on mp.user_id = p.id
       where p.id = $1
         and p.account_status = 'active'
         and p.onboarding_completed_at is not null
       limit 1`,
      [profileId],
    ) as CandidateRow[]
    const row = rows[0]
    return row ? mapCandidateProfileRow(row) : null
  }

  async function listApplications(applicantId: string, limit?: number): Promise<JobApplication[]> {
    const values: unknown[] = [applicantId]
    const limitSql = limit === undefined ? '' : ' limit $2'
    if (limit !== undefined) values.push(limit)

    const rows = await queryRows(
      `select
         a.id,
         a.status::text as status,
         a.applied_at,
         a.updated_at,
         a.cover_note,
         j.id as job_id,
         j.title,
         j.company_name,
         j.location,
         j.company_id,
         c.logo_path as company_logo_path,
         j.created_by_user_id as recruiter_profile_id,
         case
           when j.deleted_at is not null then 'removed'
           when j.status = 'published' and ${JOB_ACCEPTING_SQL} then 'open'
           else 'closed'
         end as job_state,
         coalesce((
           select json_agg(json_build_object(
             'id', e.id::text,
             'status', e.status::text,
             'note', e.note,
             'created_at', e.created_at
           ) order by e.created_at asc, e.id asc)
           from public.job_application_events e
           where e.application_id = a.id
         ), '[]'::json) as events
       from public.job_applications a
       join public.jobs j on j.id = a.job_id
       left join public.companies c on c.id = j.company_id
       where a.applicant_id = $1
       order by a.applied_at desc, a.id desc${limitSql}`,
      values,
    ) as ApplicationRow[]
    return rows.map(mapApplication)
  }

  async function hasApplied(jobId: string, applicantId: string): Promise<boolean> {
    const rows = await queryRows(
      `select exists (
         select 1
         from public.job_applications a
         where a.job_id = $1 and a.applicant_id = $2
       ) as applied`,
      [jobId, applicantId],
    ) as Array<QueryResultRow & { applied: boolean }>
    return Boolean(rows[0]?.applied)
  }

  async function isMemberReady(applicantId: string): Promise<boolean> {
    const rows = await queryRows(
      `select exists (
         select 1
         from public.profiles p
         where p.id = $1
           and p.account_status = 'active'
           and p.onboarding_completed_at is not null
       ) as ready`,
      [applicantId],
    ) as Array<QueryResultRow & { ready: boolean }>
    return Boolean(rows[0]?.ready)
  }

  async function createApplication(
    jobId: string,
    applicantId: string,
    cv: JobApplicationCvReference | null,
    coverNote: string | null = null,
    source: string | null = null,
  ): Promise<void> {
    await queryRows(
      `with inserted as (
         insert into public.job_applications (
           job_id,
           applicant_id,
           status,
           cv_storage_path,
           cv_file_name,
           cv_mime_type,
           cv_size_bytes,
           cover_note,
           source
         )
         values ($1, $2, 'applied', $3, $4, $5, $6, $7, $8)
         returning id, status, applicant_id, applied_at
       )
       insert into public.job_application_events (application_id, status, actor_id, created_at)
       select id, status, applicant_id, applied_at from inserted`,
      [
        jobId,
        applicantId,
        cv?.storagePath ?? null,
        cv?.fileName ?? null,
        cv?.mimeType ?? null,
        cv?.sizeBytes ?? null,
        coverNote,
        source,
      ],
    )
  }

  /**
   * Withdraws the applicant's own application while it is still in an open stage. The update is
   * scoped to the applicant and to the withdrawable statuses in one statement, so a recruiter
   * decision made at the same moment wins and nobody can withdraw someone else's application.
   * Returns the job id when the application was withdrawn, otherwise null.
   */
  async function withdrawApplication(applicationId: string, applicantId: string): Promise<{ jobId: string } | null> {
    const rows = await queryRows(
      `with withdrawn as (
         update public.job_applications a
         set status = 'withdrawn', updated_at = now()
         where a.id = $1
           and a.applicant_id = $2
           and a.status::text = any($3::text[])
         returning a.id, a.job_id, a.applicant_id
       ), logged as (
         insert into public.job_application_events (application_id, status, actor_id)
         select id, 'withdrawn'::public.job_application_status, applicant_id from withdrawn
       )
       select job_id from withdrawn`,
      [applicationId, applicantId, [...APPLICANT_WITHDRAWABLE_STATUSES]],
    ) as Array<QueryResultRow & { job_id: string }>
    return rows[0] ? { jobId: rows[0].job_id } : null
  }

  async function getSavedJobIds(userId: string, jobIds: string[]): Promise<string[]> {
    if (!jobIds.length) return []
    const rows = await queryRows(
      `select s.job_id
       from public.job_saves s
       where s.user_id = $1 and s.job_id = any($2::uuid[])`,
      [userId, jobIds],
    ) as Array<QueryResultRow & { job_id: string }>
    return rows.map((row) => row.job_id)
  }

  async function getAppliedJobIds(userId: string, jobIds: string[]): Promise<string[]> {
    if (!jobIds.length) return []
    const rows = await queryRows(
      `select a.job_id
       from public.job_applications a
       where a.applicant_id = $1 and a.job_id = any($2::uuid[])`,
      [userId, jobIds],
    ) as Array<QueryResultRow & { job_id: string }>
    return rows.map((row) => row.job_id)
  }

  async function isJobSaved(jobId: string, userId: string): Promise<boolean> {
    const rows = await queryRows(
      `select exists (
         select 1 from public.job_saves s where s.job_id = $1 and s.user_id = $2
       ) as saved`,
      [jobId, userId],
    ) as Array<QueryResultRow & { saved: boolean }>
    return Boolean(rows[0]?.saved)
  }

  async function saveJob(jobId: string, userId: string): Promise<void> {
    await queryRows(
      `insert into public.job_saves (job_id, user_id)
       values ($1, $2)
       on conflict (job_id, user_id) do nothing`,
      [jobId, userId],
    )
  }

  async function unsaveJob(jobId: string, userId: string): Promise<void> {
    await queryRows(
      `delete from public.job_saves
       where job_id = $1 and user_id = $2`,
      [jobId, userId],
    )
  }

  async function listSavedJobs(userId: string, limit = 100): Promise<JobListing[]> {
    const rows = await queryRows(
      `select ${JOB_COLUMNS}
       ${JOB_FROM}
       join public.job_saves s on s.job_id = j.id and s.user_id = $1
       where ${OPEN_JOB_WHERE}
       order by s.saved_at desc, j.id desc
       limit $2`,
      [userId, Math.min(Math.max(Math.trunc(limit), 1), 100)],
    ) as JobRow[]
    return rows.map(mapJob)
  }

  async function listJobAlerts(userId: string): Promise<JobAlert[]> {
    const rows = await queryRows(
      `select id, name, filters, frequency, enabled, created_at
       from public.job_alerts
       where user_id = $1
       order by created_at desc, id desc`,
      [userId],
    ) as AlertRow[]
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      filters: row.filters,
      frequency: row.frequency,
      enabled: Boolean(row.enabled),
      createdAt: row.created_at,
    }))
  }

  async function createJobAlert(
    userId: string,
    name: string,
    filters: JobSearchFilters,
    frequency: JobAlert['frequency'],
  ): Promise<void> {
    await queryRows(
      `insert into public.job_alerts (user_id, name, filters, frequency)
       values ($1, $2, $3::jsonb, $4)`,
      [userId, name, JSON.stringify(filters), frequency],
    )
  }

  async function deleteJobAlert(alertId: string, userId: string): Promise<void> {
    await queryRows(
      `delete from public.job_alerts
       where id = $1 and user_id = $2`,
      [alertId, userId],
    )
  }

  async function reportJob(jobId: string, reporterId: string, reason: string, details: string | null): Promise<void> {
    await queryRows(
      `insert into public.job_reports (job_id, reporter_id, reason, details)
       values ($1, $2, $3, $4)`,
      [jobId, reporterId, reason, details],
    )
  }

  return {
    listPublishedJobs,
    searchJobs,
    listPublishedJobsForCompany,
    getPublishedJob,
    listSitemapJobs,
    isAcceptingApplications,
    countJobApplicants,
    listSimilarJobs,
    getCandidateProfile,
    listApplications,
    hasApplied,
    isMemberReady,
    createApplication,
    withdrawApplication,
    getSavedJobIds,
    getAppliedJobIds,
    isJobSaved,
    saveJob,
    unsaveJob,
    listSavedJobs,
    listJobAlerts,
    createJobAlert,
    deleteJobAlert,
    reportJob,
  }
}

export type JobsRepository = ReturnType<typeof createJobsRepository>

export const jobsRepository = createJobsRepository()

/** Round H (H5): live jobs for the sitemap, { id, updatedAt } (see the repository method). */
export function listSitemapJobs(limit?: number) {
  return jobsRepository.listSitemapJobs(limit)
}
