import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { VESSEL_TYPES } from '@/features/jobs/catalog'
import { jobClosedReason, todayIsoDate } from '@/features/jobs/job-lifecycle'
import { isJobId, jobPath } from '@/features/jobs/job-seo'
import type { JobsRepository } from '@/features/jobs/repository'
import { matchCheckItems } from '@/features/jobs/match-checks'
import { jobMatchDisplay, type JobMatchDisplay } from '@/features/jobs/match-display'
import { memberJobMatch } from '@/features/jobs/member-match'
import { formatSalaryRange } from '@/features/jobs/salary'
import { parseJobSearchParams } from '@/features/jobs/search'
import type { JobCandidateProfile, JobListing, JobMatchBand, JobMatchResult, JobSearchFilters } from '@/features/jobs/types'
import { jobVisaNote } from '@/features/jobs/visa-display'
import { organizationLogoUrl } from '@/features/organizations/organization-page-profile'
import { jobDepartments, rolesFor } from '@/features/roles/taxonomy'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1): the Jobs tab. The app lists open jobs and shows one; applying is job-apply.ts (in the app with
 * the Maritime Passport), and `applyUrl` stays for app versions that open the website. Nothing here posts or edits a job.
 *
 * GET /jobs[?q=<search>][&rank=<key>][&vesselType=<name>][&cursor=<token>]
 *                                          { jobs: MobileJobSummary[], nextCursor: string | null }
 * GET /jobs/:id                            { job: MobileJobDetail }
 * GET /jobs/filters                        MobileJobFilters
 *
 * Jobs are read with the website's own repository (features/jobs/repository): published, not deleted (a job removed
 * by moderation is closed), the owner's plan still showing it, the organization not closed, and still taking
 * applications (apply-by date and joining window not passed: the signed-out list's `liveOnly`). The list is newest
 * first, 20 a page; `nextCursor` is an opaque token holding the last job shown (a keyset position, so new jobs never
 * shift a page) and a fingerprint of the search and filters it was made for: a cursor sent with other filters is
 * refused (400 invalid_request), so the app starts again from the first page.
 *
 * Filters go through the website's own parser (features/jobs/search, parseJobSearchParams), exactly as /jobs?rank=…
 * &vessel=… does: `rank` takes rank keys from GET /jobs/filters (an older rank name is converted, unknown text is
 * dropped, as on the website), `vesselType` takes vessel type names from GET /jobs/filters (the website's `vessel`).
 * Both may repeat or be comma-separated; up to 20 values each.
 *
 * Maritime Match (asked for by the product owner, 17 Dec 2026): the member's own match, worked out as the website's job list and job page
 * do it (features/jobs/member-match: matching v2 when the jobs ranking switch is on for the member, else round 12;
 * none without a Maritime Passport). A summary carries `match` only where the website's list shows a badge (from
 * Partial match up, or "Not eligible: …"); the detail carries it whenever the job page shows one, with `matchDetail`
 * (What matches, Check before applying, the quiet notice).
 *
 * Only the fields listed here leave the server: no applicant counts, the employer's minimum match to apply (also left
 * out of the "Not eligible: below this job's minimum match" text), poster ids, addresses or contact details.
 * Description and requirements are plain text with line breaks, exactly as the website shows them (no HTML or
 * Markdown).
 */
export type MobileJobOrganization = {
  name: string
  /** The organization's page on the website, when posted as an organization. */
  slug: string | null
  /** Absolute. Only a verified organization's logo is public; others show initials. */
  logoUrl: string | null
  verified: boolean
}

/** The member's Maritime Match on a job, as the website shows it to them. */
export type MobileJobMatch = {
  /** 0–100. Show it as a percentage only when `showPercent` is true (matching v2 shows the band, never a raw %). */
  score: number
  /**
   * The website's text for the match: "Good match · 68%", "Low match", "Strong match" (matching v2), or
   * "Not eligible: needs COC: Chief Mate" when a hard requirement is missing.
   */
  label: string
  band: JobMatchBand
  showPercent: boolean
  /** False: the website shows the job as "Not eligible: …" (the reason is `label`). */
  eligible: boolean
}

/** One "Check before applying" item: what the job requires and what the member's profile has. */
export type MobileJobMatchCheck = {
  /** One line, e.g. "Certificate: COC: Chief Mate". */
  text: string
  /**
   * The explained check, as the website lays it out: `label` ("Certificate"), "Required: `required`", "Your profile:
   * `yours`". All three null for an older plain-text check (show `text`).
   */
  label: string | null
  required: string | null
  yours: string | null
}

/** The job page's Maritime Match section. */
export type MobileJobMatchDetail = {
  /** "What matches". */
  reasons: string[]
  /** "Check before applying"; empty: the website says "No major profile gaps detected." */
  checks: MobileJobMatchCheck[]
  /** A quiet line the website shows instead of a score, e.g. "Sea-going role. Your profile type is …". */
  notice: string | null
}

export type MobileJobSummary = {
  id: string
  title: string
  organization: MobileJobOrganization
  location: string | null
  /** Sea-going or shore-based. Jobs have no remote option. */
  domain: 'sea' | 'shore'
  /** As the website's search data has it: sea jobs are fixed-term contracts, shore jobs full time. */
  employmentType: 'contract' | 'full_time'
  rank: string | null
  /** The pay the employer advertises, as the website writes it (e.g. "USD 4,000–5,000 / month"). */
  salary: string | null
  urgent: boolean
  postedAt: string
  /** YYYY-MM-DD or null. */
  applyBy: string | null
  /** The job's page on the website (absolute). */
  url: string
  /** The list badge: null when the website's list shows none (no Maritime Passport, nothing comparable, Low match). */
  match: MobileJobMatch | null
}

export type MobileJobDetail = Omit<MobileJobSummary, 'match'> & {
  /** The job page's match: as the list's, but a Low match is shown too. Null when the website shows no match. */
  match: MobileJobMatch | null
  /** Null when the website shows no Maritime Match section and no notice. */
  matchDetail: MobileJobMatchDetail | null
  summary: string
  /** Plain text with line breaks. */
  description: string
  /** Plain text with line breaks. */
  requirements: string | null
  department: string | null
  vesselTypes: string[]
  regions: string[]
  experienceMinYears: number | null
  experienceMaxYears: number | null
  /** YYYY-MM-DD or null. */
  joiningFrom: string | null
  joiningUntil: string | null
  /** Required certificates. */
  certificates: string[]
  /** Visas and documents the poster listed (information only). */
  visas: string[]
  recruiterVerified: boolean
  /** Where the member applies: the job's page on the website (absolute). */
  applyUrl: string
}

/** GET /jobs/filters: the website's own Rank and Vessel type choices (its jobs filter panel). */
export type MobileJobFilters = {
  /** Every department's ranks, in the website's department then ladder order ("Other" left out). */
  ranks: { value: string; label: string; department: string }[]
  vesselTypes: { value: string; label: string }[]
}

const PAGE_SIZE = 20
/** The website's search box allows 120 characters. */
const QUERY_MAX = 120
/** A filter value longer than any rank key or vessel type name is refused before parsing. */
const FILTER_VALUE_MAX = 100

type Repository = Pick<JobsRepository, 'searchJobs' | 'getPublishedJob' | 'getCandidateProfile'>

function absolute(origin: string, path: string) {
  return new URL(path, origin).toString()
}

function organization(job: JobListing, origin: string): MobileJobOrganization {
  const logo = job.companyId && job.companyVerified
    ? organizationLogoUrl({ id: job.companyId, logoPath: job.companyLogoPath ?? null, verified: true })
    : null
  return {
    name: job.companyName,
    slug: job.companyId ? job.companySlug : null,
    logoUrl: logo ? absolute(origin, logo) : null,
    verified: job.companyVerified,
  }
}

/** The employer's minimum is not sent: "below this job's minimum match (70%)" loses the figure. */
function withoutMinimum(text: string) {
  return text.replace(/(minimum match)\s*\(\d+(?:\.\d+)?%\)/i, '$1')
}

function toMobileJobMatch(display: JobMatchDisplay): MobileJobMatch {
  return {
    score: display.score,
    label: withoutMinimum(display.text),
    band: display.band,
    showPercent: display.showPercent,
    eligible: display.ineligible === null,
  }
}

/** The list's badge: as the website's job card and phone row, only where `showInList`. */
export function mobileListMatch(match: JobMatchResult | null): MobileJobMatch | null {
  const display = jobMatchDisplay(match)
  return display?.showInList ? toMobileJobMatch(display) : null
}

/** The job page's match and its section, as /jobs/[id] shows them to a signed-in member. */
export function mobileDetailMatch(match: JobMatchResult | null): Pick<MobileJobDetail, 'match' | 'matchDetail'> {
  const display = jobMatchDisplay(match)
  const notice = match?.notice ?? null
  if (!match || (!display && !notice)) return { match: null, matchDetail: null }
  return {
    match: display ? toMobileJobMatch(display) : null,
    matchDetail: {
      // The website shows What matches and Check before applying only with a match; the notice either way.
      reasons: display ? [...match.reasons] : [],
      checks: display
        ? matchCheckItems(match).map(({ check, text }) => ({
          text: withoutMinimum(text),
          label: check?.label ?? null,
          required: check?.required ?? null,
          yours: check?.yours ?? null,
        }))
        : [],
      notice,
    },
  }
}

export function toMobileJobSummary(job: JobListing, origin: string, match: JobMatchResult | null = null): MobileJobSummary {
  return {
    id: job.id,
    title: job.title,
    organization: organization(job, origin),
    location: job.location,
    domain: job.domain,
    employmentType: job.domain === 'sea' ? 'contract' : 'full_time',
    rank: job.rank,
    salary: formatSalaryRange(job),
    urgent: job.urgent,
    postedAt: job.publishedAt ?? job.createdAt,
    applyBy: job.applyUntil,
    url: absolute(origin, jobPath(job.id)),
    match: mobileListMatch(match),
  }
}

export function toMobileJobDetail(job: JobListing, origin: string, match: JobMatchResult | null = null): MobileJobDetail {
  return {
    ...toMobileJobSummary(job, origin),
    ...mobileDetailMatch(match),
    summary: job.summary,
    description: job.description,
    requirements: job.requirements,
    department: job.department,
    vesselTypes: [...job.vesselTypes],
    regions: [...job.regions],
    experienceMinYears: job.experienceMinYears,
    experienceMaxYears: job.experienceMaxYears,
    joiningFrom: job.joiningFrom,
    joiningUntil: job.joiningUntil,
    certificates: [...job.certificateRequirements],
    visas: jobVisaNote(job),
    recruiterVerified: job.recruiterVerified,
    applyUrl: absolute(origin, jobPath(job.id)),
  }
}

/** The website's Rank (department by department) and Vessel type choices. */
export function mobileJobFilters(): MobileJobFilters {
  return {
    ranks: jobDepartments().flatMap((department) => rolesFor(department.key)
      .filter((role) => !role.other)
      .map((role) => ({ value: role.key, label: role.label, department: department.label }))),
    vesselTypes: VESSEL_TYPES.map((vessel) => ({ value: vessel, label: vessel })),
  }
}

/** Ties a cursor to the search and filters it was made for (no filters: no fingerprint, as before). */
export function jobsFilterFingerprint(filters: Pick<JobSearchFilters, 'query' | 'ranks' | 'vesselTypes'>): string | undefined {
  if (!filters.query && !filters.ranks.length && !filters.vesselTypes.length) return undefined
  const canonical = JSON.stringify([filters.query, [...filters.ranks].sort(), [...filters.vesselTypes].sort()])
  return createHash('sha256').update(canonical).digest('base64url').slice(0, 16)
}

const cursorToken = z.object({ v: z.literal(1), after: z.string().uuid(), f: z.string().regex(/^[A-Za-z0-9_-]{16}$/).optional() }).strict()
type CursorToken = z.infer<typeof cursorToken>

export function encodeJobsCursor(token: CursorToken) {
  return Buffer.from(JSON.stringify(token)).toString('base64url')
}

export function decodeJobsCursor(value: string): CursorToken | null {
  if (!value || value.length > 200) return null
  try {
    const parsed = cursorToken.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

const NOT_FOUND = 'This job isn’t available any more.'

export function createMobileJobs(dependencies: {
  repository: Repository
  /** The public website origin (absolute links). */
  siteOrigin: () => string
  /** Whether matching v2 is on for this member (the website's ranking switch for jobs). */
  matchingV2: (profileId: string) => Promise<boolean>
  /** Loads the ranks administrators added, as every website page does, before ranks are parsed or listed. */
  ensureRoleCatalog?: () => Promise<void>
  now?: () => Date
}) {
  const today = () => todayIsoDate(dependencies.now?.() ?? new Date())
  const ensureRoleCatalog = () => dependencies.ensureRoleCatalog?.() ?? Promise.resolve()

  /** The member's Maritime Passport and matching version, read as the website's job pages read them. */
  async function matchingFor(user: AwsVerifiedUser): Promise<{ profile: JobCandidateProfile | null; v2: boolean }> {
    const [profile, v2] = await Promise.all([
      dependencies.repository.getCandidateProfile(user.id),
      dependencies.matchingV2(user.id).catch(() => false),
    ])
    return { profile, v2 }
  }

  return {
    /** GET /api/mobile/v1/jobs[?q=<search>][&rank=…][&vesselType=…][&cursor=<token>]: open jobs, newest first. */
    async list(user: AwsVerifiedUser, request: Request) {
      const params = new URL(request.url).searchParams
      const q = (params.get('q') ?? '').trim()
      if (q.length > QUERY_MAX) return mobileError(400, 'invalid_request', 'Shorten your search and try again.')
      const rank = params.getAll('rank')
      const vessel = params.getAll('vesselType')
      if ([...rank, ...vessel].flatMap((value) => value.split(',')).some((value) => value.trim().length > FILTER_VALUE_MAX)) {
        return mobileError(400, 'invalid_request', 'Clear the filters and try again.')
      }
      const cursorParam = params.get('cursor')
      const token = cursorParam === null ? null : decodeJobsCursor(cursorParam)
      if (cursorParam !== null && !token) return mobileError(400, 'invalid_request', 'This page of jobs has expired. Pull to refresh.')

      await ensureRoleCatalog()
      // The website's own parser: a search and its Rank / Vessel type filters, newest first.
      const filters = parseJobSearchParams({ q, rank, vessel, sort: 'recent' })
      const fingerprint = jobsFilterFingerprint(filters)
      if (token && token.f !== fingerprint) {
        return mobileError(400, 'invalid_request', 'The filters changed. Pull to refresh.')
      }
      const [rows, matching] = await Promise.all([
        dependencies.repository.searchJobs(filters, PAGE_SIZE + 1, 0, undefined, {
          liveOnly: true,
          ...(token ? { afterJobId: token.after } : {}),
        }),
        matchingFor(user),
      ])
      const origin = dependencies.siteOrigin()
      const page = rows.slice(0, PAGE_SIZE)
      const last = page.at(-1)
      return mobileJson({
        jobs: page.map((job) => toMobileJobSummary(job, origin, memberJobMatch(job, matching.profile, matching.v2).match)),
        nextCursor: rows.length > PAGE_SIZE && last
          ? encodeJobsCursor({ v: 1, after: last.id, ...(fingerprint ? { f: fingerprint } : {}) })
          : null,
      })
    },

    /** GET /api/mobile/v1/jobs/:id: one open job, with the member's Maritime Match. */
    async byId(user: AwsVerifiedUser, id: string) {
      if (!isJobId(id)) return mobileError(404, 'not_found', NOT_FOUND)
      const job = await dependencies.repository.getPublishedJob(id)
      // The list shows open jobs only; a job past its apply-by date or joining window is not found here either.
      if (!job || jobClosedReason(job, today()) !== null) return mobileError(404, 'not_found', NOT_FOUND)
      await ensureRoleCatalog()
      const matching = await matchingFor(user)
      const match = memberJobMatch(job, matching.profile, matching.v2).match
      return mobileJson({ job: toMobileJobDetail(job, dependencies.siteOrigin(), match) })
    },

    /** GET /api/mobile/v1/jobs/filters: the Rank and Vessel type choices. */
    async filters() {
      await ensureRoleCatalog()
      return mobileJson(mobileJobFilters())
    },
  }
}
