import { describe, expect, it } from 'vitest'
import {
  formatLifecycleDate,
  jobClosedNotice,
  jobDateFieldAnchor,
  jobLastOpenDay,
  jobStatusPresentation,
  type JobLifecycleSnapshot,
} from './job-lifecycle'

/**
 * Owner, 29 Dec 2026: a live job with "Last date to apply" 31 Dec and "Joining date" 28 Dec closed on 29 Dec ("Joining
 * date passed" on the job page) while the employer's pages still said "Live. Visible in job search and accepting
 * applications." Placeholder data only.
 */
function live(overrides: Partial<JobLifecycleSnapshot> = {}): JobLifecycleSnapshot {
  return {
    status: 'published',
    deleted: false,
    moderationRemoved: false,
    applyUntil: null,
    joiningUntil: null,
    joiningFrom: null,
    applicantCount: 0,
    canDelete: true,
    ...overrides,
  }
}

describe('a live job closed by a date says so to the employer (point 1)', () => {
  it('writes dates as the rest of the hiring pages do (the lifecycle’s date format)', () => {
    expect(formatLifecycleDate('2026-12-28')).toBe(new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date('2026-12-28T00:00:00Z')))
  })

  it('names the passed joining date, with a way to that field, for the reported job on 29 Dec', () => {
    const presentation = jobStatusPresentation(live({ applyUntil: '2026-12-31', joiningFrom: '2026-12-28' }), '2026-12-29')
    expect(presentation).toMatchObject({
      key: 'expired',
      description: `Live, but closed to applications: the joining date (${formatLifecycleDate('2026-12-28')}) has passed.`,
      fix: { field: 'joiningFrom', label: 'Change the joining date' },
    })
    expect(presentation.description).not.toContain('accepting applications')
  })

  it('names a passed last date to apply when the joining date is still ahead (or not set)', () => {
    expect(jobStatusPresentation(live({ applyUntil: '2026-12-20', joiningFrom: '2027-01-10' }), '2026-12-29')).toMatchObject({
      key: 'expired',
      label: 'Applications closed',
      description: `Live, but closed to applications: the last date to apply (${formatLifecycleDate('2026-12-20')}) has passed.`,
      fix: { field: 'applyUntil', label: 'Change the last date to apply' },
    })
    expect(jobStatusPresentation(live({ applyUntil: '2026-12-20' }), '2026-12-29').fix).toEqual({ field: 'applyUntil', label: 'Change the last date to apply' })
  })

  it('uses the end of an older job’s joining window, and names the joining date when both dates have passed', () => {
    expect(jobClosedNotice({ applyUntil: null, joiningFrom: '2026-12-01', joiningUntil: '2026-12-27' }, '2026-12-29')).toMatchObject({
      reason: 'joining_passed', date: '2026-12-27', field: 'joiningFrom',
      message: `Live, but closed to applications: the joining date (${formatLifecycleDate('2026-12-27')}) has passed.`,
    })
    expect(jobClosedNotice({ applyUntil: '2026-12-20', joiningFrom: '2026-12-25' }, '2026-12-29')?.reason).toBe('joining_passed')
    expect(jobClosedNotice({ applyUntil: null, joiningFrom: '2026-12-01', joiningUntil: '2027-01-05' }, '2026-12-29')).toBeNull()
  })

  it('stays Live while both dates are today or later, and leaves drafts, archived and removed jobs as they were', () => {
    expect(jobStatusPresentation(live({ applyUntil: '2026-12-29', joiningFrom: '2026-12-29' }), '2026-12-29')).toMatchObject({
      key: 'live', description: 'Visible in job search and accepting applications.',
    })
    expect(jobStatusPresentation(live({ applyUntil: '2026-12-29' }), '2026-12-29').fix).toBeUndefined()
    expect(jobStatusPresentation(live({ status: 'draft', joiningFrom: '2026-12-01' }), '2026-12-29').key).toBe('draft')
    expect(jobStatusPresentation(live({ status: 'closed', joiningFrom: '2026-12-01' }), '2026-12-29').key).toBe('archived')
    expect(jobStatusPresentation(live({ status: 'closed', moderationRemoved: true, joiningFrom: '2026-12-01' }), '2026-12-29').key).toBe('removed')
  })

  it('links to the edit form’s own field ids', () => {
    expect(jobDateFieldAnchor('joiningFrom')).toBe('hiring-job-joiningFrom')
    expect(jobDateFieldAnchor('applyUntil')).toBe('hiring-job-applyUntil')
  })
})

describe('the last day a job takes applications (point 5)', () => {
  it('is the earlier of the last date to apply and the joining date, naming which', () => {
    expect(jobLastOpenDay({ applyUntil: '2026-12-31', joiningFrom: '2026-12-28' })).toEqual({ date: '2026-12-28', reason: 'joining_passed' })
    expect(jobLastOpenDay({ applyUntil: '2026-12-20', joiningFrom: '2026-12-28' })).toEqual({ date: '2026-12-20', reason: 'apply_by_passed' })
    expect(jobLastOpenDay({ applyUntil: '2026-12-28', joiningFrom: '2026-12-28' })).toEqual({ date: '2026-12-28', reason: 'joining_passed' })
    expect(jobLastOpenDay({ applyUntil: null, joiningFrom: '2026-12-01', joiningUntil: '2026-12-30' })).toEqual({ date: '2026-12-30', reason: 'joining_passed' })
    expect(jobLastOpenDay({ applyUntil: '2026-12-30', joiningFrom: null })).toEqual({ date: '2026-12-30', reason: 'apply_by_passed' })
    expect(jobLastOpenDay({ applyUntil: null, joiningFrom: null })).toBeNull()
  })
})
