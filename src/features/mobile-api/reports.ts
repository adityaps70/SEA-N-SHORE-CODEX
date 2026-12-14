import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { ParsedReport, ReportFailure } from '@/features/moderation/report-content'
import { MODERATION_TARGET_TYPES, REPORT_REASON_LABELS, allowedReportReasons } from '@/features/moderation/types'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): reporting a post, comment, profile, message or other content (App Store 1.2, Play UGC), with
 * the website's own rules (features/moderation/report-content.ts): the reasons allowed for each kind of content, the
 * copyright details rule, no reporting your own content, and only content the member can still see.
 *
 * GET  /reports/reasons  the reasons, with their labels, for each kind of content
 * POST /reports { targetType, targetId, reason, details? }
 */
export function mobileReportReasons() {
  return Object.fromEntries(MODERATION_TARGET_TYPES.map((targetType) => [
    targetType,
    allowedReportReasons(targetType).map((reason) => ({ value: reason, label: REPORT_REASON_LABELS[reason] })),
  ]))
}

export function createMobileReports(deps: {
  parse: (input: unknown) => { ok: true; report: ParsedReport } | ReportFailure
  submit: (reporterId: string, report: ParsedReport) => Promise<{ ok: true } | ReportFailure>
}) {
  return {
    reasons() {
      return mobileJson({ reasons: mobileReportReasons() })
    },

    async report(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = deps.parse(body.body)
      if (!parsed.ok) return mobileError(400, 'invalid_request', parsed.error)
      const result = await deps.submit(user.id, parsed.report)
      if (result.ok) return mobileJson({ ok: true })
      switch (result.code) {
        case 'self_report': return mobileError(403, 'not_permitted', result.error)
        case 'unavailable': return mobileError(404, 'not_found', result.error)
        case 'invalid': return mobileError(400, 'invalid_request', result.error)
        default: return mobileError(503, 'temporarily_unavailable', result.error)
      }
    },
  }
}
