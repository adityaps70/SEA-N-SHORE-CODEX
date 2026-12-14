import { z } from 'zod'
import { firstPlainIssue } from '@/lib/validation/plain-messages'
import { moderationRepository } from './repository'
import {
  MODERATION_TARGET_TYPES,
  allowedReportReasons,
  type ModerationReportReason,
  type ModerationTargetType,
} from './types'

/**
 * Reporting content, for a member already identified: the website's server action (actions.ts, cookie sign-in) and
 * the mobile API (bearer token) both run this, so both check, word and store reports the same way. Deliberately NOT
 * a 'use server' file: it takes the reporter's id, which must come from a verified sign-in.
 */
export type ModerationReportResult = { ok: true } | { ok: false; error: string }
export type ReportFailure = { ok: false; code: 'invalid' | 'self_report' | 'unavailable' | 'failed'; error: string }

const COPYRIGHT_DETAILS_ERROR = 'Please identify the copyrighted work, explain your rights or authority, and describe where the infringing material appears.'

const reportSchema = z.object({
  targetType: z.enum(MODERATION_TARGET_TYPES),
  targetId: z.string().uuid(),
  reason: z.string().trim().min(1).max(80),
  details: z.string().trim().max(4000).optional().default(''),
}).superRefine((value, context) => {
  const allowed = allowedReportReasons(value.targetType)
  if (!allowed.includes(value.reason as ModerationReportReason)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['reason'],
      message: 'Please choose a valid report reason.',
    })
    return
  }

  if (value.reason === 'copyright_infringement' && value.details.length < 50) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['details'],
      message: COPYRIGHT_DETAILS_ERROR,
    })
  }
})

export type ParsedReport = { targetType: ModerationTargetType; targetId: string; reason: ModerationReportReason; details: string }

export function parseReport(input: unknown): { ok: true; report: ParsedReport } | ReportFailure {
  const parsed = reportSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, code: 'invalid', error: firstPlainIssue(parsed.error, 'Please check this report and try again.') }
  }
  return { ok: true, report: { ...parsed.data, reason: parsed.data.reason as ModerationReportReason } }
}

type ReportRepository = Pick<typeof moderationRepository, 'reportContent'>

export async function submitReport(
  reporterId: string,
  report: ParsedReport,
  repository: ReportRepository = moderationRepository,
): Promise<{ ok: true } | ReportFailure> {
  try {
    await repository.reportContent({
      reporterId,
      targetType: report.targetType,
      targetId: report.targetId,
      reason: report.reason,
      details: report.details || null,
    })
    return { ok: true }
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'moderation_self_report_forbidden') {
      return { ok: false, code: 'self_report', error: 'You cannot report your own content.' }
    }
    if (code === 'moderation_target_unavailable') {
      return { ok: false, code: 'unavailable', error: 'This content is no longer available to report.' }
    }
    return { ok: false, code: 'failed', error: 'We could not submit this report. Please try again.' }
  }
}
