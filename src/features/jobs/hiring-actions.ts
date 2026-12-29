'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { requireCapability } from '@/features/access/server'
import { assessPlatformText, automatedModerationDetails, moderationBlockMessage, type AutomatedModerationAssessment } from '@/features/moderation/automated'
import { moderationRepository } from '@/features/moderation/repository'
import { clearOrganizationPublicPage } from '@/features/organizations/public-page-refresh'
import { isOwnerSettableApplicationStatus, validateApplicationStatusChange } from './application-status'
import {
  hiringRepository,
  managedJobLifecycle,
  type HiringJobInput,
  type HiringJobStatus,
  type HiringJobUpdateInput,
  type ManagedHiringJobSummary,
} from './hiring-repository'
import {
  todayIsoDate,
  validateApplyUntilForStatus,
  validateJobTransition,
  type JobLifecycleAction,
} from './job-lifecycle'
import { JOB_APPLICATION_STATUSES, type JobApplicationStatus } from './types'
import { draftJobRoles, validateJobRoles, type JobRoleSelection } from '@/features/roles/job-role-input'
import { URGENT_LIMIT_MESSAGE } from './urgent'
import { jobDraftTitle, thingsToFix, validateJobPublish, type JobFormIssue } from './job-form-rules'
import { storedDraftText } from './job-draft-text'
import { firstPlainIssue } from '@/lib/validation/plain-messages'

const uuidSchema = z.string().uuid()
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter dates as full dates.').nullable()
const optionalText = (max: number) => z.string().trim().max(max).nullable()

const jobFieldsShape = {
  title: z.string().trim().min(2, 'Add a job title of at least 2 characters.').max(160),
  domain: z.enum(['sea', 'shore']),
  department: optionalText(120),
  rank: optionalText(120),
  vesselTypes: z.array(z.string().trim().min(1).max(120)).max(30),
  location: optionalText(160),
  regions: z.array(z.string().trim().min(1).max(160)).max(30),
  summary: z.string().trim().min(1, 'Add a short summary candidates will see first.').max(500),
  description: z.string().trim().min(1, 'Describe the role before saving.').max(12000),
  requirements: optionalText(8000),
  experienceMinYears: z.number().min(0).max(80).nullable(),
  experienceMaxYears: z.number().min(0).max(80).nullable(),
  joiningFrom: dateSchema,
  salaryMin: z.number().min(0).max(100000000).nullable(),
  salaryMax: z.number().min(0).max(100000000).nullable(),
  salaryCurrency: z.string().trim().min(3).max(8).nullable(),
  salaryPeriod: z.enum(['day', 'month', 'year']).nullable(),
  urgent: z.boolean(),
  easyApply: z.boolean(),
  applyUntil: dateSchema,
  certificates: z.array(z.string().trim().min(1).max(160)).max(50),
  visas: z.array(z.string().trim().min(1).max(160)).max(30),
  // Round 12: checked against the taxonomy in withJobRoles.
  departmentKey: z.string().trim().max(64).nullable().optional(),
  acceptedRoleKeys: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  roleOtherText: z.string().trim().max(100).nullable().optional(),
  minMatchToApply: z.number({ error: 'Set the minimum match to apply between 0 and 100 (0 turns it off).' })
    .int('Set the minimum match to apply as a whole number.')
    .min(0, 'Set the minimum match to apply between 0 and 100 (0 turns it off).')
    .max(100, 'Set the minimum match to apply between 0 and 100 (0 turns it off).')
    .optional(),
}

const jobFieldsSchema = z.object(jobFieldsShape).superRefine((value, context) => {
  if (value.salaryMin !== null && value.salaryMax !== null && value.salaryMin > value.salaryMax) {
    context.addIssue({ code: 'custom', path: ['salaryMax'], message: 'Maximum salary must be at least the minimum salary.' })
  }
  if (value.experienceMinYears !== null && value.experienceMaxYears !== null && value.experienceMinYears > value.experienceMaxYears) {
    context.addIssue({ code: 'custom', path: ['experienceMaxYears'], message: 'Maximum experience must be at least the minimum experience.' })
  }
})

/**
 * Hotfix P2: a draft only needs a title (or a rank to name it after, see jobDraftTitle). The summary and
 * description may still be empty and the ranges inconsistent; only what the database can't hold is refused.
 */
const draftJobFieldsSchema = z.object({
  ...jobFieldsShape,
  title: z.string().trim().max(160, 'Keep the job title to 160 characters or fewer.'),
  summary: z.string().trim().max(500, 'Keep the summary to 500 characters or fewer.'),
  description: z.string().trim().max(12000, 'Keep the description to 12,000 characters or fewer.'),
  minMatchToApply: z.number().optional(),
})

const createDraftJobSchema = z.union([
  z.object({ publisherType: z.literal('personal'), companyId: z.null(), status: z.literal('draft') }).and(draftJobFieldsSchema),
  z.object({ publisherType: z.literal('organization'), companyId: uuidSchema, status: z.literal('draft') }).and(draftJobFieldsSchema),
])

const createJobSchema = z.union([
  z.object({
    publisherType: z.literal('personal'),
    companyId: z.null(),
    status: z.enum(['draft', 'published', 'closed']),
  }).and(jobFieldsSchema),
  z.object({
    publisherType: z.literal('organization'),
    companyId: uuidSchema,
    status: z.enum(['draft', 'published', 'closed']),
  }).and(jobFieldsSchema),
])
const updateJobSchema = jobFieldsSchema
const saveIntentSchema = z.enum(['save', 'publish'])
const lifecycleActionSchema = z.enum(['publish', 'archive', 'republish'])
const lifecycleOptionsSchema = z.object({ applyUntil: dateSchema.optional() }).default({})
const applicationStatusSchema = z.enum(JOB_APPLICATION_STATUSES)
const statusNoteSchema = z.string().trim().max(1000, 'Keep the message to the applicant under 1,000 characters.').nullable()
const recruiterNoteSchema = z.string().trim().min(1, 'Add a note before saving.').max(4000)

/** `code: 'session_expired'` tells the form to keep its copy and send the member to sign in again. */
export type HiringActionFailure = { ok: false; error: string; code?: 'session_expired' }
export type HiringActionResult = { ok: true } | HiringActionFailure
export type HiringCreateResult = { ok: true; jobId: string } | HiringActionFailure
export type HiringJobSaveIntent = z.infer<typeof saveIntentSchema>
export type HiringLifecycleChange = z.infer<typeof lifecycleActionSchema>

class HiringValidationError extends Error {
  constructor(readonly userMessage: string) {
    super('hiring_validation_failed')
    this.name = 'HiringValidationError'
  }
}

function validationError(error: z.ZodError) {
  return firstPlainIssue(error, 'Please check the information and try again.')
}

/** requireAwsUser's AwsAuthenticationRequiredError, matched by name so the module's test doubles need not export it. */
function isSessionExpired(error: unknown) {
  return error instanceof Error && error.name === 'AwsAuthenticationRequiredError'
}

const SESSION_EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue; what you typed is kept on this device.'

function mutationFailure(error: unknown): HiringActionFailure {
  if (isSessionExpired(error)) return { ok: false, error: SESSION_EXPIRED_MESSAGE, code: 'session_expired' }
  return { ok: false, error: safeMutationError(error) }
}

/**
 * One problem as it is; several as "Before you publish: 2 things to fix. …". A problem shown on two fields (the
 * last date to apply after the joining date) is one problem here.
 */
function publishProblemsMessage(errors: JobFormIssue[]) {
  const messages = [...new Set(errors.map((issue) => issue.message))]
  if (messages.length === 1) return messages[0]!
  return `Before you publish: ${thingsToFix(messages.length)}. ${messages.join(' ')}`
}

function safeMutationError(error: unknown) {
  if (error instanceof HiringValidationError) return error.userMessage
  if (error instanceof Error && error.message === 'hiring_forbidden') {
    return 'You can’t manage this job. Only the person who posted it, or the organization’s owners, administrators and recruiters, can.'
  }
  if (error instanceof Error && error.message === 'capability_required') {
    return 'Creator Pro or Organization Pro with verified hiring access is required for job publishing.'
  }
  // Round H (H7): at most 2 live urgent jobs per organization.
  if (error instanceof Error && error.message === 'job_urgent_limit_reached') return URGENT_LIMIT_MESSAGE
  if (error instanceof Error && error.message === 'job_state_changed') {
    return 'This job was changed in another window. Refresh the page to see its current state, then try again.'
  }
  if (error instanceof Error && error.message === 'application_state_changed') {
    return 'This application was updated by someone else. Refresh the page to see its current status, then try again.'
  }
  if (error instanceof Error && error.message === 'application_status_not_allowed') {
    return 'That status change is not available for this application. Refresh the page and choose another status.'
  }
  return 'Something went wrong. Please try again.'
}

function databaseErrorField(error: unknown, field: string) {
  if (typeof error !== 'object' || error === null) return null
  const value = (error as Record<string, unknown>)[field]
  return typeof value === 'string' && value.trim() ? value : null
}

function logHiringMutationError(operation: string, error: unknown) {
  if (error instanceof HiringValidationError) return
  if (isSessionExpired(error)) return
  if (error instanceof Error && error.message === 'hiring_forbidden') return
  if (error instanceof Error && error.message === 'job_urgent_limit_reached') return

  console.error('hiring_mutation_failed', {
    operation,
    name: error instanceof Error ? error.name : null,
    message: error instanceof Error ? error.message : null,
    code: databaseErrorField(error, 'code'),
    constraint: databaseErrorField(error, 'constraint'),
    table: databaseErrorField(error, 'table'),
    column: databaseErrorField(error, 'column'),
  })
}

function allowAssessment(): AutomatedModerationAssessment {
  return { decision: 'allow', category: null, reason: null, ruleIds: [] } as AutomatedModerationAssessment
}

function assessJobContent(input: HiringJobUpdateInput, status: HiringJobStatus) {
  if (status !== 'published') return allowAssessment()
  return assessPlatformText([
    input.title,
    input.department,
    input.rank,
    input.roleOtherText,
    input.location,
    input.summary,
    input.description,
    input.requirements,
    ...input.vesselTypes,
    ...input.regions,
    ...input.certificates,
    ...input.visas,
  ])
}

async function flagAutomatedJobModeration(jobId: string, assessment: AutomatedModerationAssessment) {
  if (assessment.decision !== 'review' || !assessment.reason) return
  const details = automatedModerationDetails(assessment)
  if (!details) return
  try {
    await moderationRepository.flagContentAutomatically({
      targetType: 'job',
      targetId: jobId,
      reason: assessment.reason,
      details,
    })
  } catch (error) {
    console.error('hiring_automated_moderation_flag_failed', {
      jobId,
      message: error instanceof Error ? error.message : null,
    })
  }
}

/**
 * Validates the department, accepted ranks / roles and minimum match (round 12) and keeps the old
 * department / rank text columns in step with the picked labels. New jobs need a department and at
 * least one accepted rank; an edit that does not carry the fields leaves them as saved.
 */
function withJobRoles<T extends HiringJobUpdateInput>(input: T, requireDepartment: boolean): { ok: true; data: T } | { ok: false; error: string } {
  const submitted = input.departmentKey !== undefined || input.acceptedRoleKeys !== undefined
  if (!submitted && !requireDepartment) return { ok: true, data: input }
  const roles = validateJobRoles(input, { domain: input.domain, requireDepartment })
  if (!roles.ok) return roles
  return { ok: true, data: withRoleSelection(input, roles.data, requireDepartment) }
}

function withRoleSelection<T extends HiringJobUpdateInput>(input: T, selection: JobRoleSelection, requireDepartment: boolean): T {
  return {
    ...input,
    domain: selection.domain,
    department: selection.departmentLabel ?? input.department,
    rank: selection.rankLabel ?? input.rank,
    departmentKey: selection.departmentKey,
    acceptedRoleKeys: selection.acceptedRoleKeys,
    roleOtherText: selection.roleOtherText,
    minMatchToApply: input.minMatchToApply === undefined && !requireDepartment ? undefined : selection.minMatchToApply,
  }
}

/**
 * Hotfix P2: a draft as it can be stored: whatever role choice is valid so far, the title (or the
 * picked rank when it is empty), and the empty-text marker for a summary or description not written yet.
 */
function asStoredDraft<T extends HiringJobUpdateInput>(input: T): { ok: true; data: T } | { ok: false; error: string } {
  const roles = withRoleSelection(input, draftJobRoles(input, { domain: input.domain }), true)
  const title = jobDraftTitle(roles)
  if (title.length < 2) return { ok: false, error: 'Add a job title (or pick a rank) to save a draft.' }
  return {
    ok: true,
    data: { ...roles, title, summary: storedDraftText(roles.summary), description: storedDraftText(roles.description) },
  }
}

function refreshJobMutation(jobId: string, company: { companyId?: string | null; companySlug?: string | null } | null = null) {
  // Round ARCH (Phase 2): the company's public page lists its published jobs.
  if (company?.companyId || company?.companySlug) void clearOrganizationPublicPage({ slug: company.companySlug, companyId: company.companyId })
  revalidatePath('/hiring')
  revalidatePath('/hiring/jobs')
  revalidatePath(`/hiring/jobs/${jobId}/applicants`)
  revalidatePath('/jobs')
  revalidatePath(`/jobs/${jobId}`)
}

async function requirePublishCapability(userId: string, companyId: string | null) {
  if (companyId) {
    await requireCapability(userId, 'job.publish', { companyId })
  } else {
    await requireCapability(userId, 'job.publish')
  }
}

async function requireManagedJob(userId: string, jobId: string): Promise<ManagedHiringJobSummary> {
  const job = await hiringRepository.getManagedJob(userId, jobId)
  if (!job) throw new Error('hiring_forbidden')
  return job
}

export async function createHiringJob(input: HiringJobInput): Promise<HiringCreateResult> {
  const today = todayIsoDate()
  let jobInput: HiringJobInput
  if (input?.status === 'draft') {
    // Hotfix P2: "Save draft" needs only a title (or rank); the publish rules wait for Publish.
    const parsed = createDraftJobSchema.safeParse(input)
    if (!parsed.success) return { ok: false, error: validationError(parsed.error) }
    const draft = asStoredDraft(parsed.data)
    if (!draft.ok) return draft
    jobInput = draft.data
  } else {
    const parsed = createJobSchema.safeParse(input)
    if (!parsed.success) return { ok: false, error: validationError(parsed.error) }
    if (parsed.data.status === 'closed') return { ok: false, error: 'New jobs are saved as a draft or published. Archive a job after it has been live.' }
    const withRoles = withJobRoles(parsed.data, true)
    if (!withRoles.ok) return withRoles
    jobInput = withRoles.data
    // Round H (H7): the form's rules (description, salary, joining date, location) also hold on the server.
    // Warnings (rank vs experience) never block.
    const rules = validateJobPublish(jobInput, { today, savedJoiningFrom: null, checkApplyUntil: false })
    if (rules.errors.length) return { ok: false, error: publishProblemsMessage(rules.errors) }
  }

  if (jobInput.status === 'published') {
    const publish = validateJobTransition({
      status: 'draft',
      deleted: false,
      moderationRemoved: false,
      applyUntil: jobInput.applyUntil,
      joiningUntil: null,
      applicantCount: 0,
      canDelete: true,
    }, 'publish', { today })
    if (!publish.ok) return { ok: false, error: publish.message }
  } else {
    const dates = validateApplyUntilForStatus('draft', jobInput.applyUntil, today)
    if (!dates.ok) return { ok: false, error: dates.message }
  }

  const moderation = assessJobContent(jobInput, jobInput.status)
  if (moderation.decision === 'block') return { ok: false, error: moderationBlockMessage() }

  try {
    const user = await requireAwsUser()
    await requirePublishCapability(user.id, jobInput.publisherType === 'personal' ? null : jobInput.companyId)
    const jobId = await hiringRepository.createJob(user.id, { ...jobInput, joiningUntil: null })
    await flagAutomatedJobModeration(jobId, moderation)
    refreshJobMutation(jobId, jobInput.publisherType === 'organization' ? { companyId: jobInput.companyId } : null)
    return { ok: true, jobId }
  } catch (error) {
    logHiringMutationError('create_job', error)
    return mutationFailure(error)
  }
}

/**
 * Saves job details. With intent 'publish' a draft is published (or an archived job republished)
 * in the same save; the lifecycle rules in job-lifecycle.ts decide whether that is allowed.
 */
export async function updateHiringJob(
  jobId: string,
  input: HiringJobUpdateInput,
  intent: HiringJobSaveIntent = 'save',
): Promise<HiringActionResult> {
  const parsedJobId = uuidSchema.safeParse(jobId)
  // Hotfix P2: whether the full rules apply depends on the job's status, read below; the shapes and
  // limits every save needs are checked first.
  const parsedDraft = draftJobFieldsSchema.safeParse(input)
  const parsedIntent = saveIntentSchema.safeParse(intent)
  if (!parsedJobId.success) return { ok: false, error: 'This job link is not valid. Open the job again from Your jobs.' }
  if (!parsedDraft.success) return { ok: false, error: validationError(parsedDraft.error) }
  if (!parsedIntent.success) return { ok: false, error: 'Choose whether to save or publish the job.' }

  try {
    const user = await requireAwsUser()
    const job = await requireManagedJob(user.id, parsedJobId.data)
    const today = todayIsoDate()
    const staysDraft = job.status === 'draft' && parsedIntent.data === 'save'

    let jobInput: HiringJobUpdateInput
    if (staysDraft) {
      const draft = asStoredDraft(parsedDraft.data)
      if (!draft.ok) throw new HiringValidationError(draft.error)
      jobInput = draft.data
    } else {
      const parsed = updateJobSchema.safeParse(input)
      if (!parsed.success) throw new HiringValidationError(validationError(parsed.error))
      const withRoles = withJobRoles(parsed.data, false)
      if (!withRoles.ok) throw new HiringValidationError(withRoles.error)
      jobInput = withRoles.data
      // Round H (H7): an unchanged joining date that has since passed stays valid, so older jobs remain
      // editable. A draft being published is checked in full, like a new job (hotfix P2).
      const publishingDraft = job.status === 'draft'
      const rules = validateJobPublish(jobInput, {
        today,
        savedJoiningFrom: publishingDraft ? null : job.joiningFrom ?? null,
        // Owner, 29 Dec 2026: dates saved before the "no applying after the joining date" check stay editable.
        ...(publishingDraft ? {} : { savedApplyUntil: job.applyUntil }),
        joiningUntil: jobInput.joiningFrom === (job.joiningFrom ?? null) ? job.joiningUntil : null,
        live: job.status === 'published',
        requireDepartment: publishingDraft,
        checkApplyUntil: false,
      })
      if (rules.errors.length) throw new HiringValidationError(publishProblemsMessage(rules.errors))
    }

    let nextStatus: HiringJobStatus = job.status
    if (parsedIntent.data === 'publish' && job.status !== 'published') {
      const action: JobLifecycleAction = job.status === 'draft' ? 'publish' : 'republish'
      const transition = validateJobTransition(
        managedJobLifecycle(job),
        action,
        { today, applyUntil: jobInput.applyUntil },
      )
      if (!transition.ok) throw new HiringValidationError(transition.message)
      nextStatus = transition.to
    }

    const dates = validateApplyUntilForStatus(nextStatus, jobInput.applyUntil, today)
    if (!dates.ok) throw new HiringValidationError(dates.message)

    const moderation = assessJobContent(jobInput, nextStatus)
    if (moderation.decision === 'block') throw new HiringValidationError(moderationBlockMessage())

    await requirePublishCapability(user.id, job.companyId)
    // Owner, 2 Jan 2027: an older job may carry a joining-until date the form has no field for, and it ends the joining
    // window (job-lifecycle.ts isJoiningWindowOpen). Saving a new joining date clears it, so the job closes after the
    // date the employer sees, and a job that joining-until had closed opens again. An unchanged joining date keeps it.
    const joiningUntil = jobInput.joiningFrom === (job.joiningFrom ?? null) ? job.joiningUntil : null
    await hiringRepository.updateJob(user.id, parsedJobId.data, { ...jobInput, joiningUntil }, {
      expectedStatus: job.status,
      nextStatus,
    })
    await flagAutomatedJobModeration(parsedJobId.data, moderation)
    refreshJobMutation(parsedJobId.data, job)
    revalidatePath(`/hiring/jobs/${parsedJobId.data}/edit`)
    return { ok: true }
  } catch (error) {
    logHiringMutationError('update_job', error)
    return mutationFailure(error)
  }
}

/**
 * Publish a draft, archive a live job, or republish an archived job.
 * `options.applyUntil` sets a new apply-by date for publish/republish (null removes it).
 */
export async function changeHiringJobStatus(
  jobId: string,
  action: HiringLifecycleChange,
  options: { applyUntil?: string | null } = {},
): Promise<HiringActionResult> {
  const parsedJobId = uuidSchema.safeParse(jobId)
  const parsedAction = lifecycleActionSchema.safeParse(action)
  const parsedOptions = lifecycleOptionsSchema.safeParse(options)
  if (!parsedJobId.success) return { ok: false, error: 'This job link is not valid. Open the job again from Your jobs.' }
  if (!parsedAction.success) return { ok: false, error: 'Choose publish, archive or republish.' }
  if (!parsedOptions.success) return { ok: false, error: 'Enter the apply-by date as a full date.' }

  try {
    const user = await requireAwsUser()
    const job = await requireManagedJob(user.id, parsedJobId.data)
    const transition = validateJobTransition(managedJobLifecycle(job), parsedAction.data, {
      today: todayIsoDate(),
      applyUntil: parsedOptions.data.applyUntil,
    })
    if (!transition.ok) throw new HiringValidationError(transition.message)

    let moderation = allowAssessment()
    if (transition.to === 'published') {
      await requirePublishCapability(user.id, job.companyId)
      const details = await hiringRepository.getManagedEditableJob(user.id, parsedJobId.data)
      if (!details) throw new Error('hiring_forbidden')
      // Hotfix P2: drafts can be saved incomplete, so publishing from the jobs list runs the full checks.
      const publishingDraft = job.status === 'draft'
      // A new apply-by date chosen in the confirmation step is checked against the joining date too.
      const rules = validateJobPublish({ ...details, applyUntil: transition.applyUntil }, {
        today: todayIsoDate(),
        savedJoiningFrom: publishingDraft ? null : details.joiningFrom ?? null,
        ...(publishingDraft ? {} : { savedApplyUntil: details.applyUntil }),
        joiningUntil: details.joiningUntil ?? null,
        requireDepartment: publishingDraft,
        checkApplyUntil: false,
      })
      if (rules.errors.length) {
        throw new HiringValidationError(`${publishProblemsMessage(rules.errors)} Open the job with Edit to finish it.`)
      }
      moderation = assessJobContent(details, 'published')
      if (moderation.decision === 'block') throw new HiringValidationError(moderationBlockMessage())
    }

    await hiringRepository.changeJobStatus(user.id, parsedJobId.data, {
      from: job.status,
      to: transition.to,
      applyUntil: transition.applyUntil,
    })
    await flagAutomatedJobModeration(parsedJobId.data, moderation)
    refreshJobMutation(parsedJobId.data, job)
    revalidatePath(`/hiring/jobs/${parsedJobId.data}/edit`)
    return { ok: true }
  } catch (error) {
    logHiringMutationError(`job_${parsedAction.data}`, error)
    return { ok: false, error: safeMutationError(error) }
  }
}

/** Deletes a draft or archived job (soft delete: applications stay in the applicants' history). */
export async function deleteHiringJob(jobId: string): Promise<HiringActionResult> {
  const parsedJobId = uuidSchema.safeParse(jobId)
  if (!parsedJobId.success) return { ok: false, error: 'This job link is not valid. Open the job again from Your jobs.' }

  try {
    const user = await requireAwsUser()
    const job = await requireManagedJob(user.id, parsedJobId.data)
    const transition = validateJobTransition(managedJobLifecycle(job), 'delete', { today: todayIsoDate() })
    if (!transition.ok) throw new HiringValidationError(transition.message)

    await hiringRepository.deleteJob(user.id, parsedJobId.data, job.status)
    refreshJobMutation(parsedJobId.data, job)
    revalidatePath('/jobs/saved')
    revalidatePath('/jobs/applications')
    return { ok: true }
  } catch (error) {
    logHiringMutationError('delete_job', error)
    return { ok: false, error: safeMutationError(error) }
  }
}

export async function updateHiringApplicationStatus(
  applicationId: string,
  status: JobApplicationStatus,
  note: string | null,
): Promise<HiringActionResult> {
  const parsedApplicationId = uuidSchema.safeParse(applicationId)
  const parsedStatus = applicationStatusSchema.safeParse(status)
  const parsedNote = statusNoteSchema.safeParse(note)
  if (!parsedApplicationId.success) return { ok: false, error: 'This application link is not valid. Open it again from the applicants list.' }
  if (!parsedStatus.success || !isOwnerSettableApplicationStatus(parsedStatus.data)) {
    return { ok: false, error: 'Choose Reviewed, Shortlisted, Interview, Hired or Rejected.' }
  }
  if (!parsedNote.success) return { ok: false, error: validationError(parsedNote.error) }

  try {
    const user = await requireAwsUser()
    const publisher = await hiringRepository.getApplicationPublisherScope(user.id, parsedApplicationId.data)
    if (!publisher) throw new Error('hiring_forbidden')
    const change = validateApplicationStatusChange(publisher.status, parsedStatus.data)
    if (!change.ok) throw new HiringValidationError(change.message)
    if (publisher.companyId) {
      await requireCapability(user.id, 'job.manage_applicants', { companyId: publisher.companyId })
    } else {
      await requireCapability(user.id, 'job.manage_applicants')
    }
    await hiringRepository.updateApplicationStatus(user.id, parsedApplicationId.data, parsedStatus.data, parsedNote.data || null)
    revalidatePath('/hiring')
    revalidatePath('/hiring/jobs')
    revalidatePath(`/hiring/applicants/${parsedApplicationId.data}`)
    revalidatePath('/jobs/applications')
    revalidatePath('/activities')
    return { ok: true }
  } catch (error) {
    logHiringMutationError('update_application_status', error)
    return { ok: false, error: safeMutationError(error) }
  }
}

export async function saveHiringRecruiterNote(applicationId: string, note: string): Promise<HiringActionResult> {
  const parsedApplicationId = uuidSchema.safeParse(applicationId)
  const parsedNote = recruiterNoteSchema.safeParse(note)
  if (!parsedApplicationId.success) return { ok: false, error: 'This application link is not valid. Open it again from the applicants list.' }
  if (!parsedNote.success) return { ok: false, error: validationError(parsedNote.error) }

  try {
    const user = await requireAwsUser()
    const publisher = await hiringRepository.getApplicationPublisherScope(user.id, parsedApplicationId.data)
    if (!publisher) throw new Error('hiring_forbidden')
    if (publisher.companyId) {
      await requireCapability(user.id, 'job.manage_applicants', { companyId: publisher.companyId })
    } else {
      await requireCapability(user.id, 'job.manage_applicants')
    }
    await hiringRepository.saveRecruiterNote(user.id, parsedApplicationId.data, parsedNote.data)
    revalidatePath(`/hiring/applicants/${parsedApplicationId.data}`)
    return { ok: true }
  } catch (error) {
    logHiringMutationError('save_recruiter_note', error)
    return { ok: false, error: safeMutationError(error) }
  }
}
