import { describe, expect, it, vi } from 'vitest'
import { NOTIFICATION_FILTER_TYPES } from '@/features/notifications/filters'
import { IMPORTANT_TYPES } from '@/features/notifications/grouping'
import {
  JOB_CLOSING_SOON_FALLBACK,
  jobClosingSoonDedupeKey,
  jobClosingSoonMessage,
  jobClosingSoonPath,
} from './job-closing-soon-copy'
import { formatLifecycleDate } from './job-lifecycle'

/** Owner, 29 Dec 2026: the employer's in-app notice 2 days before a live job closes (point 5). Placeholder data only. */
const jobId = '22222222-2222-4222-8222-222222222222'
const RECIPIENT = '11111111-1111-4111-8111-111111111111'

describe('the job closing soon notice', () => {
  it('names the job, the last day and the date that closes it, and opens the edit form at that date', () => {
    const joining = { jobId, jobTitle: 'Second Officer', reason: 'joining_passed', lastDay: '2026-12-28' }
    expect(jobClosingSoonMessage(joining)).toBe(`Your job “Second Officer” closes to applications after ${formatLifecycleDate('2026-12-28')} (the joining date). Change the date to keep it open.`)
    expect(jobClosingSoonPath(joining)).toBe(`/hiring/jobs/${jobId}/edit#hiring-job-joiningFrom`)

    const apply = { jobId, jobTitle: 'Chief Cook', reason: 'apply_by_passed', lastDay: '2026-12-31' }
    expect(jobClosingSoonMessage(apply)).toBe(`Your job “Chief Cook” closes to applications after ${formatLifecycleDate('2026-12-31')} (the last date to apply). Change the date to keep it open.`)
    expect(jobClosingSoonPath(apply)).toBe(`/hiring/jobs/${jobId}/edit#hiring-job-applyUntil`)
  })

  it('falls back to plain words and Your jobs when the details are missing or unreadable', () => {
    for (const details of [null, {}, { jobId: 'not-a-job', reason: 'joining_passed', lastDay: '2026-12-28' }, { jobId, reason: 'other', lastDay: '2026-12-28' }]) {
      expect(jobClosingSoonMessage(details)).toBe(JOB_CLOSING_SOON_FALLBACK)
      expect(jobClosingSoonPath(details)).toBe('/hiring/jobs')
    }
  })

  it('is sent once per job, reason and date', () => {
    expect(jobClosingSoonDedupeKey(jobId, 'joining_passed', '2026-12-28')).toBe(`job_closing_soon:${jobId}:joining_passed:2026-12-28`)
  })

  it('shows on the notifications page with those words and link, under Jobs, marked important', async () => {
    const { createNotificationQueries } = await import('@/features/notifications/queries')
    const details = { jobId, jobTitle: 'Second Officer', reason: 'joining_passed', lastDay: '2026-12-28' }
    const queries = createNotificationQueries({
      requireUser: vi.fn(async () => ({ id: RECIPIENT })),
      repository: {
        listRecent: vi.fn(async () => [{
          id: '33333333-3333-4333-8333-333333333333', actor_id: null, notification_type: 'job_closing_soon', post_id: null, comment_id: null,
          reaction_type: null, created_at: '2026-12-26T10:00:00.000Z', read_at: null, details,
        }]),
        countUnread: vi.fn(async () => 1),
      } as never,
      getProfiles: vi.fn(async () => []) as never,
    })
    await expect(queries.getNotifications(10)).resolves.toEqual([
      expect.objectContaining({ type: 'job_closing_soon', actor: null, message: jobClosingSoonMessage(details), destination: jobClosingSoonPath(details) }),
    ])
    expect(NOTIFICATION_FILTER_TYPES.jobs).toContain('job_closing_soon')
    expect(IMPORTANT_TYPES.has('job_closing_soon')).toBe(true)
  })
})
