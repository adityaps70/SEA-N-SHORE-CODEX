import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedHiringJobSummary } from '@/features/jobs/hiring-repository'
import { formatLifecycleDate } from '@/features/jobs/job-lifecycle'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  listManagedJobs: vi.fn(),
  shareableJobIds: vi.fn(),
}))

vi.mock('next/navigation', () => ({ usePathname: () => '/hiring/jobs', useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/jobs/share/share-runtime', () => ({ jobShareService: { shareableJobIds: mocks.shareableJobIds } }))
vi.mock('@/features/jobs/share/components/job-share-button', () => ({ JobShareButton: () => null }))
// The lifecycle buttons and the phone menu call server actions; their own tests cover them.
vi.mock('@/features/jobs/components/hiring-job-lifecycle-actions', () => ({ HiringJobLifecycleActions: () => null }))
vi.mock('@/features/jobs/components/hiring-job-row-menu', () => ({ HiringJobRowMenu: () => null }))
vi.mock('@/features/jobs/hiring-repository', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/jobs/hiring-repository')>()
  return { ...original, hiringRepository: { listManagedJobs: mocks.listManagedJobs } }
})

import HiringJobsPage from './page'

/** Owner, 29 Dec 2026: Your jobs says when a live job is closed by a date, and links to it. Placeholder data only. */
function job(id: string, overrides: Partial<ManagedHiringJobSummary> = {}): ManagedHiringJobSummary {
  return {
    id, title: 'Second Officer', status: 'published', domain: 'sea', rank: 'Second Officer', vesselTypes: [], location: 'Singapore',
    urgent: false, applyUntil: '2026-12-31', publishedAt: '2026-12-01T00:00:00.000Z', applicantCount: 4, companyId: null,
    publisherName: 'Placeholder Recruiter', companySlug: null, companyLogoPath: null, companyLocation: null, companyVerified: false,
    joiningFrom: '2026-12-28', joiningUntil: null, createdAt: '2026-12-01T00:00:00.000Z', archivedAt: null, newApplicantCount: 0,
    moderationRemoved: false, canDelete: true, ...overrides,
  }
}

const closedByJoining = '22222222-2222-4222-8222-222222222222'
const closedByApply = '33333333-3333-4333-8333-333333333333'
const open = '44444444-4444-4444-8444-444444444444'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-29T09:00:00.000Z'))
  mocks.requireAwsUser.mockResolvedValue({ id: 'recruiter-1' })
  mocks.shareableJobIds.mockResolvedValue(new Set())
  mocks.listManagedJobs.mockResolvedValue([
    job(closedByJoining, { title: 'Second Officer' }),
    job(closedByApply, { title: 'Chief Cook', applyUntil: '2026-12-27', joiningFrom: '2027-01-15' }),
    job(open, { title: 'Bosun', applyUntil: '2027-01-05', joiningFrom: '2027-01-15' }),
  ])
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

function card(title: string) {
  return screen.getByRole('heading', { name: title, level: 2 }).closest('article')!
}

describe('Your jobs: live jobs closed by a date (point 1)', () => {
  it('says which date closed each one, with a link to change it, and keeps them under Live', async () => {
    render(await HiringJobsPage({ searchParams: Promise.resolve({}) }))

    const joining = within(card('Second Officer'))
    expect(joining.getByText(`Live, but closed to applications: the joining date (${formatLifecycleDate('2026-12-28')}) has passed.`)).toBeInTheDocument()
    expect(joining.getByRole('link', { name: 'Change the joining date' })).toHaveAttribute('href', `/hiring/jobs/${closedByJoining}/edit#hiring-job-joiningFrom`)

    const apply = within(card('Chief Cook'))
    expect(apply.getByText(`Live, but closed to applications: the last date to apply (${formatLifecycleDate('2026-12-27')}) has passed.`)).toBeInTheDocument()
    expect(apply.getByRole('link', { name: 'Change the last date to apply' })).toHaveAttribute('href', `/hiring/jobs/${closedByApply}/edit#hiring-job-applyUntil`)

    const live = within(card('Bosun'))
    expect(live.getByText('Visible in job search and accepting applications.')).toBeInTheDocument()
    expect(live.queryByRole('link', { name: /^Change the/ })).not.toBeInTheDocument()

    expect(screen.getByRole('link', { name: /^Live/ })).toHaveTextContent('Live 3')
  })

  it('offers sharing only for the job still taking applications', async () => {
    render(await HiringJobsPage({ searchParams: Promise.resolve({}) }))
    expect(mocks.shareableJobIds).toHaveBeenCalledWith('recruiter-1', [
      { id: closedByJoining, live: false },
      { id: closedByApply, live: false },
      { id: open, live: true },
    ])
  })
})
