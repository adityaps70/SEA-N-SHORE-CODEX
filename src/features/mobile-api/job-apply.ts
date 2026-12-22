import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { JobApplicationCvReference } from '@/features/jobs/application-media'
import { JOB_APPLICATION_CV_NOT_PDF, MAX_JOB_APPLICATION_CV_BYTES } from '@/features/jobs/application-media-policy'
import { applyGateError, type ApplyGate } from '@/features/jobs/apply-gate'
import type { JobListing } from '@/features/jobs/types'
import type { OwnProfile } from '@/features/profiles/types'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): apply for a job in the app with the Maritime Passport (the member's Sea N Shore profile goes
 * with the application, as on the website), an optional message to the employer and an optional PDF CV. Every rule
 * is the website's applyToJob (features/jobs/actions.ts): the account may apply, the profile is complete, the job
 * still takes applications, the minimum match, the CV is a real PDF, one application per job.
 *
 * GET  /jobs/:id/application                 { application: { applied, canApply, reason, gaps, passport } }
 * POST /jobs/:id/cv-upload { fileName, mimeType, sizeBytes }   a link to upload a PDF CV to (10 MB)
 * POST /jobs/apply { jobId, coverNote?, cv? }  apply; the one path that carries the member's message (every id in the body)
 */

export type MobileJobApplication = {
  applied: boolean
  canApply: boolean
  /** Why not, in the website's words (closed, profile incomplete, below the minimum match…). */
  reason: string | null
  /** What the profile is missing for this job ("Rank", "Sea time"…), when that is the reason. */
  gaps: string[]
  /** What goes with the application. */
  passport: { fullName: string; headline: string | null; rank: string | null; avatarUrl: string | null } | null
}

export type MobileJobApplyDependencies = {
  canApplyAtAll: (profileId: string) => Promise<boolean>
  isMemberReady: (profileId: string) => Promise<boolean>
  getPublishedJob: (jobId: string) => Promise<JobListing | null>
  isAcceptingApplications: (jobId: string) => Promise<boolean>
  hasApplied: (jobId: string, profileId: string) => Promise<boolean>
  /** The website's minimum-match gate for this member and job. */
  gate: (job: JobListing, profileId: string) => Promise<ApplyGate>
  ownProfile: (user: AwsVerifiedUser) => Promise<OwnProfile | null>
  createCvUpload: (input: { profileId: string; jobId: string; fileName: string; mimeType: string; sizeBytes: number }) => Promise<JobApplicationCvReference & { uploadUrl: string }>
  verifyCv: (input: { profileId: string; jobId: string } & JobApplicationCvReference) => Promise<JobApplicationCvReference>
  removeCv: (storagePath: string) => Promise<void>
  createApplication: (jobId: string, profileId: string, cv: JobApplicationCvReference | null, coverNote: string | null, source: string) => Promise<unknown>
  metric: (name: string) => Promise<unknown>
}

const uuid = z.string().uuid()
const NOT_ALLOWED = 'Your account cannot apply for jobs right now.'
const NOT_READY = 'Complete your Sea N Shore profile before applying.'
const CLOSED = 'This job is no longer accepting applications.'
const CV_HINT = 'Attach a PDF CV up to 10 MB.'
const cvUploadBody = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(120),
  sizeBytes: z.number().int().positive(),
}).strict()
const applyBody = z.object({
  jobId: uuid,
  coverNote: z.string().max(4000).nullable().optional(),
  cv: z.object({
    storagePath: z.string().trim().min(1).max(1024),
    fileName: z.string().trim().min(1).max(255),
    mimeType: z.literal('application/pdf'),
    sizeBytes: z.number().int().positive(),
  }).strict().nullable().optional(),
}).strict()

function isUniqueViolation(error: unknown) {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === '23505')
}

export function createMobileJobApply(deps: MobileJobApplyDependencies) {
  /** The website's checks, in its order; null when the member may apply. */
  async function refusal(user: AwsVerifiedUser, job: JobListing | null): Promise<{ reason: string; gaps: string[]; gate?: ApplyGate } | null> {
    if (!await deps.canApplyAtAll(user.id)) return { reason: NOT_ALLOWED, gaps: [] }
    if (!await deps.isMemberReady(user.id)) return { reason: NOT_READY, gaps: [] }
    if (!job || !await deps.isAcceptingApplications(job.id)) return { reason: CLOSED, gaps: [] }
    const gate = await deps.gate(job, user.id)
    const message = applyGateError(gate)
    if (!message) return null
    return { reason: message, gaps: gate.status === 'incomplete' ? gate.gaps.map((gap) => gap.label) : [], gate }
  }

  return {
    async state(user: AwsVerifiedUser, jobId: string) {
      if (!uuid.safeParse(jobId).success) return mobileError(404, 'not_found', CLOSED)
      const job = await deps.getPublishedJob(jobId)
      if (!job) return mobileError(404, 'not_found', CLOSED)
      const [applied, profile] = await Promise.all([deps.hasApplied(jobId, user.id), deps.ownProfile(user)])
      const refused = applied ? null : await refusal(user, job)
      const application: MobileJobApplication = {
        applied,
        canApply: !applied && !refused,
        reason: refused?.reason ?? null,
        gaps: refused?.gaps ?? [],
        passport: profile
          ? { fullName: profile.fullName, headline: profile.headline ?? null, rank: profile.rank ?? null, avatarUrl: profile.avatarUrl ?? null }
          : null,
      }
      return mobileJson({ application })
    },

    async cvUpload(user: AwsVerifiedUser, jobId: string, request: Request) {
      if (!uuid.safeParse(jobId).success) return mobileError(404, 'not_found', CLOSED)
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = cvUploadBody.safeParse(body.body)
      if (!parsed.success || parsed.data.mimeType !== 'application/pdf' || parsed.data.sizeBytes > MAX_JOB_APPLICATION_CV_BYTES) {
        return mobileError(400, 'invalid_request', CV_HINT)
      }
      const refused = await refusal(user, await deps.getPublishedJob(jobId))
      if (refused) return mobileError(403, 'not_permitted', refused.reason)
      try {
        const upload = await deps.createCvUpload({ profileId: user.id, jobId, ...parsed.data })
        return mobileJson({ upload })
      } catch {
        return mobileError(400, 'invalid_request', CV_HINT)
      }
    },

    async apply(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = applyBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Invalid job.')
      const coverNote = parsed.data.coverNote?.trim() || null
      if (coverNote && coverNote.length > 2000) return mobileError(400, 'invalid_request', 'Keep your message to the employer under 2,000 characters.')
      const { jobId } = parsed.data

      const job = await deps.getPublishedJob(jobId)
      // As the website: these come before "already applied".
      if (!await deps.canApplyAtAll(user.id)) return mobileError(403, 'not_permitted', NOT_ALLOWED)
      if (!await deps.isMemberReady(user.id)) return mobileError(403, 'not_permitted', NOT_READY)
      if (!job || !await deps.isAcceptingApplications(jobId)) return mobileError(409, 'conflict', CLOSED)
      if (await deps.hasApplied(jobId, user.id)) return mobileJson({ applied: true, alreadyApplied: true })
      const gate = applyGateError(await deps.gate(job, user.id))
      if (gate) return mobileError(403, 'not_permitted', gate)

      let cv: JobApplicationCvReference | null = null
      if (parsed.data.cv) {
        try {
          cv = await deps.verifyCv({ profileId: user.id, jobId, ...parsed.data.cv })
        } catch (error) {
          return mobileError(400, 'invalid_request', error instanceof Error && error.message === JOB_APPLICATION_CV_NOT_PDF
            ? 'This file is not a real PDF. Save your CV as a PDF (File › Save as PDF) and attach it again.'
            : 'We could not verify your CV. Please attach the PDF again.')
        }
      }

      try {
        await deps.createApplication(jobId, user.id, cv, coverNote, 'job_page')
      } catch (error) {
        if (cv) await deps.removeCv(cv.storagePath).catch(() => undefined)
        if (isUniqueViolation(error)) return mobileJson({ applied: true, alreadyApplied: true })
        return mobileError(500, 'server_error', 'We could not submit your application. Please try again.')
      }
      // Counted as the website's job page (the application's source column and Admin › Ranking health know no "app" yet).
      void deps.metric('jobs.applications.job_page').catch(() => undefined)
      return mobileJson({ applied: true, alreadyApplied: false })
    },
  }
}
