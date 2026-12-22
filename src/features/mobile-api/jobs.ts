import { z } from 'zod'
import { jobClosedReason, todayIsoDate } from '@/features/jobs/job-lifecycle'
import { isJobId, jobPath } from '@/features/jobs/job-seo'
import type { JobsRepository } from '@/features/jobs/repository'
import { formatSalaryRange } from '@/features/jobs/salary'
import { parseJobSearchParams } from '@/features/jobs/search'
import type { JobListing } from '@/features/jobs/types'
import { jobVisaNote } from '@/features/jobs/visa-display'
import { organizationLogoUrl } from '@/features/organizations/organization-page-profile'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1): the Jobs tab. The app lists open jobs and shows one; applying is job-apply.ts (in the app with
 * the Maritime Passport), and `applyUrl` stays for app versions that open the website. Nothing here posts or edits a job.
 *
 * GET /jobs[?q=<search>][&cursor=<token>]  { jobs: MobileJobSummary[], nextCursor: string | null }
 * GET /jobs/:id                            { job: MobileJobDetail }
 *
 * Jobs are read with the website's own repository (features/jobs/repository): published, not deleted (a job removed
 * by moderation is closed), the owner's plan still showing it, the organization not closed, and still taking
 * applications (apply-by date and joining window not passed: the signed-out list's `liveOnly`). The list is newest
 * first, 20 a page; `nextCursor` is an opaque token holding the last job shown (a keyset position, so new jobs never
 * shift a page). A job the list would not show is 404 here too.
 *
 * Only the fields listed here leave the server: no applicant counts, match scores, minimum match, poster ids,
 * addresses or contact details. Description and requirements are plain text with line breaks, exactly as the
 * website shows them (no HTML or Markdown).
 */
export type MobileJobOrganization = {
  name: string
  /** The organization's page on the website, when posted as an organization. */
  slug: string | null
  /** Absolute. Only a verified organization's logo is public; others show initials. */
  logoUrl: string | null
  verified: boolean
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
}

export type MobileJobDetail = MobileJobSummary & {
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

const PAGE_SIZE = 20
/** The website's search box allows 120 characters. */
const QUERY_MAX = 120

type Repository = Pick<JobsRepository, 'searchJobs' | 'getPublishedJob'>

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

export function toMobileJobSummary(job: JobListing, origin: string): MobileJobSummary {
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
  }
}

export function toMobileJobDetail(job: JobListing, origin: string): MobileJobDetail {
  return {
    ...toMobileJobSummary(job, origin),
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

const cursorToken = z.object({ v: z.literal(1), after: z.string().uuid() }).strict()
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
  now?: () => Date
}) {
  const today = () => todayIsoDate(dependencies.now?.() ?? new Date())

  return {
    /** GET /api/mobile/v1/jobs[?q=<search>][&cursor=<token>]: open jobs, newest first. */
    async list(request: Request) {
      const params = new URL(request.url).searchParams
      const q = (params.get('q') ?? '').trim()
      if (q.length > QUERY_MAX) return mobileError(400, 'invalid_request', 'Shorten your search and try again.')
      const cursorParam = params.get('cursor')
      const token = cursorParam === null ? null : decodeJobsCursor(cursorParam)
      if (cursorParam !== null && !token) return mobileError(400, 'invalid_request', 'This page of jobs has expired. Pull to refresh.')

      // The website's own parser: a search, newest first, no other filter.
      const filters = parseJobSearchParams({ q, sort: 'recent' })
      const rows = await dependencies.repository.searchJobs(filters, PAGE_SIZE + 1, 0, undefined, {
        liveOnly: true,
        ...(token ? { afterJobId: token.after } : {}),
      })
      const origin = dependencies.siteOrigin()
      const page = rows.slice(0, PAGE_SIZE)
      const last = page.at(-1)
      return mobileJson({
        jobs: page.map((job) => toMobileJobSummary(job, origin)),
        nextCursor: rows.length > PAGE_SIZE && last ? encodeJobsCursor({ v: 1, after: last.id }) : null,
      })
    },

    /** GET /api/mobile/v1/jobs/:id: one open job. */
    async byId(id: string) {
      if (!isJobId(id)) return mobileError(404, 'not_found', NOT_FOUND)
      const job = await dependencies.repository.getPublishedJob(id)
      // The list shows open jobs only; a job past its apply-by date or joining window is not found here either.
      if (!job || jobClosedReason(job, today()) !== null) return mobileError(404, 'not_found', NOT_FOUND)
      return mobileJson({ job: toMobileJobDetail(job, dependencies.siteOrigin()) })
    },
  }
}
