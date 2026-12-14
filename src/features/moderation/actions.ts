'use server'

import { requireAwsUser } from '@/features/auth/aws-queries'
import { parseReport, submitReport, type ModerationReportResult } from './report-content'
import type { ModerationTargetType } from './types'

export type { ModerationReportResult } from './report-content'

/** Reports content as the signed-in member (report-content.ts holds the rules, shared with the mobile API). */
export async function reportContent(input: {
  targetType: ModerationTargetType
  targetId: string
  reason: string
  details?: string
}): Promise<ModerationReportResult> {
  const parsed = parseReport(input)
  if (!parsed.ok) return { ok: false, error: parsed.error }

  const user = await requireAwsUser()
  const result = await submitReport(user.id, parsed.report)
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}
