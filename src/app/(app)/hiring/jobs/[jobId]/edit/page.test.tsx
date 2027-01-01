import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HiringEditableJob, ManagedHiringJobSummary } from '@/features/jobs/hiring-repository'
import { formatLifecycleDate } from '@/features/jobs/job-lifecycle'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  listManagedJobs: vi.fn(),
  getEditableJob: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

vi.mock('next/navigation', () => ({ notFound: mocks.notFound, usePathname: () => '/hiring/jobs', useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/jobs/extra-ranks-repository', () => ({ loadSharedExtraRanks: vi.fn(async () => ({})) }))
// The form and the lifecycle buttons call server actions; their own tests cover them.
vi.mock('@/features/jobs/components/hiring-job-form', () => ({ HiringJobForm: () => <form aria-label="Job details" /> }))
vi.mock('@/features/jobs/components/hiring-job-lifecycle-actions', () => ({ HiringJobLifecycleActions: () => null }))
vi.mock('@/features/jobs/hiring-repository', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/jobs/hiring-repository')>()
  return { ...original, hiringRepository: { listManagedJobs: mocks.listManagedJobs, getEditableJob: mocks.getEditableJob } }
})

import EditHiringJobPage from './page'

/**
 * Owner, 29 Dec 2026: the reported job (Last date to apply 31 Dec, Joining date 28 Dec) closed on 29 Dec, but this
 * page still said "Live. Visible in job search and accepting applications." Placeholder data only.
 */
const jobId = '22222222-2222-4222-8222-222222222222'

function summary(overrides: Partial<ManagedHiringJobSummary> = {}): ManagedHiringJobSummary {
  return {
    id: jobId, title: 'Second Officer', status: 'published', domain: 'sea', rank: 'Second Officer', vesselTypes: [], location: 'Singapore',
    urgent: false, applyUntil: '2026-12-31', publishedAt: '2026-12-01T00:00:00.000Z', applicantCount: 4, companyId: null,
    publisherName: 'Placeholder Recruiter', companySlug: null, companyLogoPath: null, companyLocation: null, companyVerified: false,
    joiningFrom: '2026-12-28', joiningUntil: null, createdAt: '2026-12-01T00:00:00.000Z', archivedAt: null, newApplicantCount: 0,
    moderationRemoved: false, canDelete: true, ...overrides,
  }
}

async function renderPage() {
  render(await EditHiringJobPage({ params: Promise.resolve({ jobId }), searchParams: Promise.resolve({}) }))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-29T09:00:00.000Z'))
  mocks.requireAwsUser.mockResolvedValue({ id: 'recruiter-1' })
  mocks.getEditableJob.mockResolvedValue({ id: jobId, companyId: null, status: 'published', title: 'Second Officer' } as HiringEditableJob)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('Edit vacancy: job status (point 1)', () => {
  it('says the live job is closed because its joining date has passed, with a link to that date', async () => {
    mocks.listManagedJobs.mockResolvedValue([summary()])
    await renderPage()
    expect(screen.getByTestId('job-status-description')).toHaveTextContent(`Live, but closed to applications: the joining date (${formatLifecycleDate('2026-12-28')}) has passed.`)
    expect(screen.queryByText('Visible in job search and accepting applications.')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Change the joining date' })).toHaveAttribute('href', `/hiring/jobs/${jobId}/edit#hiring-job-joiningFrom`)
  })

  it('names the last date to apply when that is what passed', async () => {
    mocks.listManagedJobs.mockResolvedValue([summary({ applyUntil: '2026-12-27', joiningFrom: '2027-01-15' })])
    await renderPage()
    expect(screen.getByTestId('job-status-description')).toHaveTextContent(`Live, but closed to applications: the last date to apply (${formatLifecycleDate('2026-12-27')}) has passed.`)
    expect(screen.getByRole('link', { name: 'Change the last date to apply' })).toHaveAttribute('href', `/hiring/jobs/${jobId}/edit#hiring-job-applyUntil`)
  })

  it('stays Live, with no date link, while both dates are ahead', async () => {
    mocks.listManagedJobs.mockResolvedValue([summary({ applyUntil: '2027-01-05', joiningFrom: '2027-01-15' })])
    await renderPage()
    expect(screen.getByTestId('job-status-description')).toHaveTextContent('Visible in job search and accepting applications.')
    expect(screen.queryByRole('link', { name: /^Change the/ })).not.toBeInTheDocument()
  })
})
