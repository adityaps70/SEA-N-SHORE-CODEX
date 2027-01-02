import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createHiringJob: vi.fn(),
  updateHiringJob: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }) }))
vi.mock('../hiring-actions', () => ({ createHiringJob: mocks.createHiringJob, updateHiringJob: mocks.updateHiringJob }))

import { HiringJobForm } from './hiring-job-form'
import { JobDateFixLink } from './job-date-fix-link'
import type { HiringEditableJob } from '../hiring-repository'
import { APPLY_AFTER_JOINING_MESSAGE, JOINING_DATE_HINT, joiningPassedWarning } from '../job-form-rules'

/** Owner, 29 Dec 2026: the job form's joining date and last date to apply. Placeholder data only. */
function isoDate(offsetDays: number) {
  return new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

const description = 'Second Officer for a product tanker on a six-month contract: navigation watch, passage planning, cargo duties and drills.'
const publisher = { key: 'personal', kind: 'personal' as const, id: 'user-1', name: 'Placeholder Recruiter', canPublish: true, blocker: null, role: null, verified: true }

function liveJob(overrides: Partial<HiringEditableJob> = {}): HiringEditableJob {
  return {
    id: 'job-1', companyId: null, status: 'published', title: 'Second Officer', domain: 'sea', department: 'Deck officers', rank: 'Second Officer',
    vesselTypes: [], location: 'Singapore', regions: [], summary: 'Product tanker, six months.', description, requirements: null,
    experienceMinYears: null, experienceMaxYears: null, joiningFrom: isoDate(20), joiningUntil: null, salaryMin: null, salaryMax: null,
    salaryCurrency: 'USD', salaryPeriod: 'month', urgent: false, easyApply: true, applyUntil: isoDate(10), certificates: [], visas: [],
    departmentKey: 'deck_officers', acceptedRoleKeys: ['second_officer'], roleOtherText: null, minMatchToApply: 70, ...overrides,
  }
}

const joiningInput = () => document.querySelector<HTMLInputElement>('input[name="joiningFrom"]')!
const applyInput = () => document.querySelector<HTMLInputElement>('input[name="applyUntil"]')!
const issue = (field: 'joiningFrom' | 'applyUntil') => document.getElementById(`hiring-job-${field}-issue`)

beforeEach(() => {
  window.localStorage.clear()
  mocks.createHiringJob.mockResolvedValue({ ok: true, jobId: 'job-1' })
  mocks.updateHiringJob.mockResolvedValue({ ok: true })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('the hint under Joining date (point 4)', () => {
  it('says when applications close, and is read with the field', () => {
    render(<HiringJobForm mode="create" publisherOptions={[publisher]} />)
    expect(screen.getByText(JOINING_DATE_HINT)).toBeVisible()
    expect(joiningInput()).toHaveAccessibleDescription(JOINING_DATE_HINT)
  })
})

describe('a last date to apply after the joining date (point 2)', () => {
  it('blocks publishing a new job and says so next to both dates', async () => {
    render(<HiringJobForm mode="create" publisherOptions={[publisher]} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Department' }), { target: { value: 'deck_officers' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Second Officer' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Job title' }), { target: { value: 'Second Officer' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Summary' }), { target: { value: 'Product tanker.' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: description } })
    fireEvent.change(joiningInput(), { target: { value: isoDate(20) } })
    fireEvent.change(applyInput(), { target: { value: isoDate(25) } })
    fireEvent.click(screen.getByRole('button', { name: 'Publish job' }))

    await waitFor(() => expect(issue('joiningFrom')).toHaveTextContent(APPLY_AFTER_JOINING_MESSAGE))
    expect(issue('applyUntil')).toHaveTextContent(APPLY_AFTER_JOINING_MESSAGE)
    expect(joiningInput()).toHaveAttribute('aria-invalid', 'true')
    expect(applyInput()).toHaveAttribute('aria-invalid', 'true')
    expect(mocks.createHiringJob).not.toHaveBeenCalled()

    fireEvent.change(applyInput(), { target: { value: isoDate(20) } })
    fireEvent.click(screen.getByRole('button', { name: 'Publish job' }))
    await waitFor(() => expect(mocks.createHiringJob).toHaveBeenCalledTimes(1))
  })

  it('blocks saving a live job when a date is changed so that people could apply after joining', async () => {
    render(<HiringJobForm mode="edit" jobId="job-1" initial={liveJob()} />)
    fireEvent.change(applyInput(), { target: { value: isoDate(22) } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(issue('applyUntil')).toHaveTextContent(APPLY_AFTER_JOINING_MESSAGE))
    expect(issue('joiningFrom')).toHaveTextContent(APPLY_AFTER_JOINING_MESSAGE)
    expect(mocks.updateHiringJob).not.toHaveBeenCalled()
  })
})

describe('a live job whose joining date has passed (point 3)', () => {
  it('warns next to the date and when saving, and still saves other edits', async () => {
    const joining = isoDate(-1)
    render(<HiringJobForm mode="edit" jobId="job-1" initial={liveJob({ joiningFrom: joining, applyUntil: isoDate(2) })} />)
    expect(issue('joiningFrom')).toHaveTextContent(`Check: ${joiningPassedWarning(joining)}`)
    expect(issue('applyUntil')).toHaveTextContent(`Check: ${APPLY_AFTER_JOINING_MESSAGE}`)
    expect(joiningInput()).not.toHaveAttribute('aria-invalid')

    fireEvent.change(screen.getByRole('textbox', { name: 'Summary' }), { target: { value: 'Product tanker, seven months.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(mocks.updateHiringJob).toHaveBeenCalledTimes(1))
    expect(mocks.updateHiringJob.mock.calls[0]![1]).toMatchObject({ summary: 'Product tanker, seven months.', joiningFrom: joining })
    expect(await screen.findByRole('status')).toHaveTextContent(`Changes saved. ${joiningPassedWarning(joining)}`)
  })
})

describe('opening the form at a date field (point 1)', () => {
  it('focuses the field named in the address, as the "Change the joining date" link opens it', async () => {
    window.history.replaceState(null, '', '/hiring/jobs/job-1/edit#hiring-job-joiningFrom')
    render(<HiringJobForm mode="edit" jobId="job-1" initial={liveJob()} />)
    await waitFor(() => expect(joiningInput()).toHaveFocus())
  })

  it('the link goes to the edit form at the field, and focuses it straight away on the edit page', () => {
    render(
      <>
        <JobDateFixLink jobId="job-1" field="applyUntil" label="Change the last date to apply" />
        <HiringJobForm mode="edit" jobId="job-1" initial={liveJob()} />
      </>,
    )
    const link = screen.getByRole('link', { name: 'Change the last date to apply' })
    expect(link).toHaveAttribute('href', '/hiring/jobs/job-1/edit#hiring-job-applyUntil')
    fireEvent.click(link)
    expect(applyInput()).toHaveFocus()
    expect(window.location.hash).toBe('#hiring-job-applyUntil')
  })
})
