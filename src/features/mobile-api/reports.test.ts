import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { parseReport, submitReport, type ReportFailure } from '@/features/moderation/report-content'
import { createMobileReports, mobileReportReasons } from './reports'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const targetId = '00000000-0000-4000-8000-0000000000a1'
const post = (body: unknown) => new Request('https://example.test/api/mobile/v1/reports', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

function setup(result: { ok: true } | ReportFailure = { ok: true }) {
  const submit = vi.fn(async () => result)
  return { reports: createMobileReports({ parse: parseReport, submit }), submit }
}

describe('mobile reports', () => {
  it('lists the website’s reasons and labels for each kind of content', () => {
    const reasons = mobileReportReasons()
    expect(reasons.message).toContainEqual({ value: 'harassment', label: 'Harassment or bullying' })
    expect(reasons.profile).toContainEqual({ value: 'impersonation', label: 'Impersonation' })
    expect(reasons.post.map((item) => item.value)).toContain('copyright_infringement')
    expect(reasons.message.map((item) => item.value)).not.toContain('recruitment_fee')
  })

  it('submits a report as the bearer member', async () => {
    const { reports, submit } = setup()
    const response = await reports.report(viewer, post({ targetType: 'message', targetId, reason: 'harassment', details: '  repeated  ' }))
    expect(response.status).toBe(200)
    expect(submit).toHaveBeenCalledWith(viewer.id, { targetType: 'message', targetId, reason: 'harassment', details: 'repeated' })
  })

  it('refuses reasons not allowed for that content, and copyright reports without details', async () => {
    const { reports, submit } = setup()
    expect((await reports.report(viewer, post({ targetType: 'message', targetId, reason: 'recruitment_fee' }))).status).toBe(400)
    const copyright = await reports.report(viewer, post({ targetType: 'post', targetId, reason: 'copyright_infringement', details: 'mine' }))
    expect(copyright.status).toBe(400)
    expect((await copyright.json()).error.message).toMatch(/copyrighted work/)
    expect((await reports.report(viewer, post({ targetType: 'everything', targetId, reason: 'spam' }))).status).toBe(400)
    expect(submit).not.toHaveBeenCalled()
  })

  it.each([
    ['self_report', 403, 'not_permitted'],
    ['unavailable', 404, 'not_found'],
    ['failed', 503, 'temporarily_unavailable'],
  ] as const)('answers %s as %i %s', async (code, status, mobileCode) => {
    const { reports } = setup({ ok: false, code, error: 'Website words.' })
    const response = await reports.report(viewer, post({ targetType: 'post', targetId, reason: 'spam' }))
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error: { code: mobileCode, message: 'Website words.' } })
  })
})

describe('shared report submission', () => {
  it('stores the report and maps the repository’s refusals to the website’s words', async () => {
    const repository = { reportContent: vi.fn(async () => undefined) }
    const report = { targetType: 'post' as const, targetId, reason: 'spam' as const, details: '' }
    expect(await submitReport(viewer.id, report, repository)).toEqual({ ok: true })
    expect(repository.reportContent).toHaveBeenCalledWith({ reporterId: viewer.id, targetType: 'post', targetId, reason: 'spam', details: null })

    repository.reportContent.mockRejectedValueOnce(new Error('moderation_self_report_forbidden'))
    expect(await submitReport(viewer.id, report, repository)).toEqual({ ok: false, code: 'self_report', error: 'You cannot report your own content.' })
    repository.reportContent.mockRejectedValueOnce(new Error('moderation_target_unavailable'))
    expect(await submitReport(viewer.id, report, repository)).toMatchObject({ code: 'unavailable' })
    repository.reportContent.mockRejectedValueOnce(new Error('boom'))
    expect(await submitReport(viewer.id, report, repository)).toMatchObject({ code: 'failed' })
  })
})
