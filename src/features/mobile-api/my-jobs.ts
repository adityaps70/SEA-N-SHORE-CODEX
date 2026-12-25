import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { canWithdrawApplication } from '@/features/jobs/application-status'
import type { JobsRepository } from '@/features/jobs/repository'
import { parseJobSearchParams } from '@/features/jobs/search'
import {
  JOB_APPLICATION_STATUS_LABELS,
  type JobAlert,
  type JobApplication,
  type JobApplicationStatus,
  type JobSearchFilters,
} from '@/features/jobs/types'
import { roleByKey } from '@/features/roles/taxonomy'
import { mobileError, mobileJson, readMobileJsonBody } from './http'
import { toMobileJobSummary } from './jobs'

/**
 * Mobile app (API v1, batch 5): the website's "My jobs" pages (/jobs/saved, /jobs/applications, /jobs/alerts) and the
 * job page's Save button, for the member signed in with the bearer token. Each one is the website's own repository
 * call (features/jobs/repository.ts) with the member's id, as the website's server actions (features/jobs/actions.ts)
 * make it; nothing here reads the website's cookie session.
 *
 * GET  /jobs/saved                           { jobs: MobileJobSummary[] }  open saved jobs, latest saved first (100)
 * GET  /jobs/:id/save                        { saved }
 * POST /jobs/:id/save { saved: boolean }     { saved }   saving needs a published job; unsaving always works
 * GET  /jobs/applications                    { applications: MobileJobApplication[] }  each with `recruiter` (parity A3)
 * POST /jobs/applications/:id/withdraw       { withdrawn: true, jobId }  only while Applied, Under review,
 *                                            Shortlisted or Interview; otherwise 409 conflict
 * GET  /jobs/alerts                          { alerts: MobileJobAlert[] }
 * POST /jobs/alerts { action: 'create', name, queryString, frequency }   { alerts }  (201)
 * POST /jobs/alerts { action: 'delete', alertId }                        { alerts }
 *
 * An alert's `queryString` is the jobs search as the website writes it in its address (q, mode, rank, vessel, region,
 * certificate, experience, joining, salaryMin, salaryMax, verified, urgent, easyApply, postedWithin, sort), read with the
 * website's own parser. The website has no way to edit an alert: the member deletes it and creates a new one.
 * Reporting a job is POST /reports { targetType: 'job', targetId, reason } (features/mobile-api/reports.ts), the
 * report flow the website's job page uses.
 */
export type MobileJobApplication = {
  id: string
  status: JobApplicationStatus
  /** The applicant-facing label ("Not selected" for rejected). */
  statusLabel: string
  appliedAt: string
  updatedAt: string
  /** The member's own message to the employer. */
  coverNote: string | null
  canWithdraw: boolean
  job: {
    id: string
    title: string
    companyName: string
    location: string | null
    /** open: the job page opens; closed: no longer taking applications; removed: the employer removed it. */
    state: 'open' | 'closed' | 'removed'
  }
  /** The application's timeline, oldest first, with the employer's note where they left one for the applicant. */
  events: Array<{ id: string; status: JobApplicationStatus; statusLabel: string; note: string | null; createdAt: string }>
  /**
   * Parity part A3: "Message recruiter", as the website's applications page offers it (app/(app)/jobs/applications/page.tsx
   * recruiterContacts). `canMessage` is true only for an accepted connection; otherwise the website shows "Connect first"
   * and "You can message accepted connections only." Null when the job has no recruiter profile.
   */
  recruiter: { profileId: string; canMessage: boolean } | null
}

export type MobileJobAlert = {
  id: string
  name: string
  /** The website's one-line description ("For You · Chief Officer · Bulk carrier"). */
  summary: string
  frequency: JobAlert['frequency']
  enabled: boolean
  createdAt: string
  filters: Omit<JobSearchFilters, 'postedSince'>
}

type Repository = Pick<
  JobsRepository,
  | 'getPublishedJob'
  | 'isJobSaved'
  | 'saveJob'
  | 'unsaveJob'
  | 'listSavedJobs'
  | 'listApplications'
  | 'withdrawApplication'
  | 'listJobAlerts'
  | 'createJobAlert'
  | 'deleteJobAlert'
>

const uuid = z.string().uuid()
const savedBody = z.object({ saved: z.boolean() }).strict()
/** The website's own limits (features/jobs/actions.ts alertSchema). */
const createAlertBody = z.object({
  action: z.literal('create'),
  name: z.string().trim().min(2).max(120),
  queryString: z.string().max(3000),
  frequency: z.enum(['instant', 'daily', 'weekly']),
}).strict()
const deleteAlertBody = z.object({ action: z.literal('delete'), alertId: z.string().uuid() }).strict()
const alertBody = z.discriminatedUnion('action', [createAlertBody, deleteAlertBody])

const JOB_UNAVAILABLE = 'This job isn’t available any more.'
const APPLICATION_UNAVAILABLE = 'This application can no longer be withdrawn.'
const SAVED_LIMIT = 100

/** The website's alert line (app/(app)/jobs/alerts/page.tsx describeFilters). */
export function describeJobAlertFilters(filters: Pick<JobSearchFilters, 'mode' | 'ranks' | 'vesselTypes' | 'regions' | 'query'>) {
  return [
    filters.mode === 'for-you' ? 'For You' : filters.mode,
    filters.ranks[0] ? roleByKey(filters.ranks[0])?.label ?? filters.ranks[0] : null,
    filters.vesselTypes[0],
    filters.regions[0],
    filters.query,
  ].filter(Boolean).join(' · ')
}

function toMobileJobAlert(alert: JobAlert): MobileJobAlert {
  // postedSince is internal to alert delivery; it never leaves the server.
  const filters = { ...alert.filters }
  delete filters.postedSince
  return {
    id: alert.id,
    name: alert.name,
    summary: describeJobAlertFilters(alert.filters),
    frequency: alert.frequency,
    enabled: alert.enabled,
    createdAt: alert.createdAt,
    filters,
  }
}

export function createMobileMyJobs(deps: {
  repository: Repository
  /** The public website origin (absolute links). */
  siteOrigin: () => string
  /** Whether the member and this person are accepted connections (getRelationshipStateFor(user, id), no cookie session). */
  isConnected: (user: AwsVerifiedUser, profileId: string) => Promise<boolean>
}) {
  /** The website's recruiterContacts: one read per recruiter, false when it fails. */
  async function recruiterContacts(user: AwsVerifiedUser, applications: JobApplication[]) {
    const ids = [...new Set(applications.map((application) => application.job.recruiterProfileId).filter((id): id is string => Boolean(id)))]
    const entries = await Promise.all(ids.map(async (id) => [id, await deps.isConnected(user, id).catch(() => false)] as const))
    return new Map(entries)
  }

  function toMobileApplication(application: JobApplication, contacts: ReadonlyMap<string, boolean>): MobileJobApplication {
    const job = application.job
    const recruiterId = job.recruiterProfileId ?? null
    return {
      id: application.id,
      status: application.status,
      statusLabel: JOB_APPLICATION_STATUS_LABELS[application.status],
      appliedAt: application.appliedAt,
      updatedAt: application.updatedAt,
      coverNote: application.coverNote ?? null,
      canWithdraw: canWithdrawApplication(application.status),
      job: {
        id: job.id,
        title: job.title,
        companyName: job.companyName,
        location: job.location ?? null,
        state: job.state ?? 'open',
      },
      events: (application.events ?? []).map((event) => ({
        id: event.id,
        status: event.status,
        statusLabel: JOB_APPLICATION_STATUS_LABELS[event.status],
        note: event.note ?? null,
        createdAt: event.createdAt,
      })),
      recruiter: recruiterId ? { profileId: recruiterId, canMessage: contacts.get(recruiterId) ?? false } : null,
    }
  }

  async function alertsFor(user: AwsVerifiedUser) {
    return (await deps.repository.listJobAlerts(user.id)).map(toMobileJobAlert)
  }

  return {
    /** GET /api/mobile/v1/jobs/saved */
    async saved(user: AwsVerifiedUser) {
      const jobs = await deps.repository.listSavedJobs(user.id, SAVED_LIMIT)
      const origin = deps.siteOrigin()
      return mobileJson({ jobs: jobs.map((job) => toMobileJobSummary(job, origin)) })
    },

    /** GET /api/mobile/v1/jobs/:id/save */
    async saveState(user: AwsVerifiedUser, jobId: string) {
      if (!uuid.safeParse(jobId).success) return mobileError(404, 'not_found', JOB_UNAVAILABLE)
      return mobileJson({ saved: await deps.repository.isJobSaved(jobId, user.id) })
    },

    /** POST /api/mobile/v1/jobs/:id/save { saved } */
    async save(user: AwsVerifiedUser, jobId: string, request: Request) {
      if (!uuid.safeParse(jobId).success) return mobileError(404, 'not_found', JOB_UNAVAILABLE)
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = savedBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Send { saved: true } or { saved: false }.')
      if (parsed.data.saved) {
        // Only a job the website shows can be saved; unsaving always works, so a closed job can leave the list.
        if (!await deps.repository.getPublishedJob(jobId)) return mobileError(404, 'not_found', JOB_UNAVAILABLE)
        await deps.repository.saveJob(jobId, user.id)
      } else {
        await deps.repository.unsaveJob(jobId, user.id)
      }
      return mobileJson({ saved: parsed.data.saved })
    },

    /** GET /api/mobile/v1/jobs/applications */
    async applications(user: AwsVerifiedUser) {
      const applications = await deps.repository.listApplications(user.id)
      const contacts = await recruiterContacts(user, applications)
      return mobileJson({ applications: applications.map((application) => toMobileApplication(application, contacts)) })
    },

    /** POST /api/mobile/v1/jobs/applications/:id/withdraw */
    async withdraw(user: AwsVerifiedUser, applicationId: string) {
      if (!uuid.safeParse(applicationId).success) return mobileError(404, 'not_found', APPLICATION_UNAVAILABLE)
      // Scoped to this applicant and to the open stages in one statement (the website's repository call).
      const withdrawn = await deps.repository.withdrawApplication(applicationId, user.id)
      if (!withdrawn) return mobileError(409, 'conflict', APPLICATION_UNAVAILABLE)
      return mobileJson({ withdrawn: true, jobId: withdrawn.jobId })
    },

    /** GET /api/mobile/v1/jobs/alerts */
    async alerts(user: AwsVerifiedUser) {
      return mobileJson({ alerts: await alertsFor(user) })
    },

    /** POST /api/mobile/v1/jobs/alerts { action: 'create' | 'delete', … } */
    async changeAlert(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = alertBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Check the alert name and frequency.')
      if (parsed.data.action === 'delete') {
        await deps.repository.deleteJobAlert(parsed.data.alertId, user.id)
        return mobileJson({ alerts: await alertsFor(user) })
      }
      const filters = parseJobSearchParams(Object.fromEntries(new URLSearchParams(parsed.data.queryString).entries()))
      await deps.repository.createJobAlert(user.id, parsed.data.name, filters, parsed.data.frequency)
      return mobileJson({ alerts: await alertsFor(user) }, { status: 201 })
    },
  }
}
