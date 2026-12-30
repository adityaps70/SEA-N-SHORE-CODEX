import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  giveIncludedCourseAction: vi.fn(),
  removeIncludedCourseAction: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('../included-courses-actions', () => ({
  giveIncludedCourseAction: mocks.giveIncludedCourseAction,
  removeIncludedCourseAction: mocks.removeIncludedCourseAction,
}))

import { GiveIncludedCourseForm, RemoveIncludedCourseButton } from './included-courses-controls'

/** The training manager's controls for our own courses given from the plan (owner, 30 Dec 2026). Placeholders only. */
const COMPANY = '22222222-2222-4222-8222-222222222222'
const PAID = '33333333-3333-4333-8333-333333333333'
const FREE = '44444444-4444-4444-8444-444444444444'
const A = '55555555-5555-4555-8555-555555555555'
const B = '66666666-6666-4666-8666-666666666666'
const courses = [
  { courseId: PAID, title: 'Placeholder Paid Course', paid: true, batches: null, givenTo: [A] },
  { courseId: FREE, title: 'Placeholder Free Course', paid: false, batches: null, givenTo: [] },
]
const staff = [
  { profileId: A, name: 'Placeholder Crew A', detail: 'Master · Placeholder Vessel' },
  { profileId: B, name: 'Placeholder Crew B', detail: null },
]

afterEach(() => cleanup())
beforeEach(() => vi.clearAllMocks())

describe('giving one of our courses to staff', () => {
  it('offers only staff who do not have the course from the organization yet, and gives it with no payment step', async () => {
    mocks.giveIncludedCourseAction.mockResolvedValue({ ok: true, message: 'Given to 1 person. They can open it now.' })
    render(<GiveIncludedCourseForm companyId={COMPANY} courses={courses} staff={staff} />)

    expect(screen.getByRole('option', { name: 'Placeholder Paid Course · paid course, free for your staff' })).toBeTruthy()
    expect(screen.queryByLabelText(/Placeholder Crew A/)).toBeNull()
    fireEvent.click(screen.getByLabelText(/Placeholder Crew B/))
    fireEvent.click(screen.getByRole('button', { name: 'Give to 1 staff' }))

    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Given to 1 person. They can open it now.'))
    expect(mocks.giveIncludedCourseAction).toHaveBeenCalledWith(COMPANY, { courseId: PAID, profileIds: [B], batchId: null })
    expect(mocks.refresh).toHaveBeenCalled()
    expect(screen.queryByText(/pay|checkout|invoice/i)).toBeNull()

    fireEvent.change(screen.getByLabelText('Course'), { target: { value: FREE } })
    expect(screen.getByLabelText(/Placeholder Crew A/)).toBeTruthy()
  })

  it('shows the server’s refusal', async () => {
    mocks.giveIncludedCourseAction.mockResolvedValue({ ok: false, error: 'This person already has this course from your organization.' })
    render(<GiveIncludedCourseForm companyId={COMPANY} courses={courses} staff={staff} />)
    fireEvent.click(screen.getByLabelText(/Placeholder Crew B/))
    fireEvent.click(screen.getByRole('button', { name: 'Give to 1 staff' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('This person already has this course from your organization.'))
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('says so when there is nothing to give', () => {
    render(<GiveIncludedCourseForm companyId={COMPANY} courses={[]} staff={staff} />)
    expect(screen.getByText('Sea N Shore has no public courses to give right now.')).toBeTruthy()
  })
})

describe('taking a course back', () => {
  it('asks first, and does nothing when the manager cancels', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    mocks.removeIncludedCourseAction.mockResolvedValue({ ok: true, message: 'Removed. Their progress and certificates are kept.' })
    render(<RemoveIncludedCourseButton companyId={COMPANY} seatId={A} courseTitle="Placeholder Paid Course" learnerName="Placeholder Crew A" />)

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(confirm).toHaveBeenCalledWith('Remove Placeholder Paid Course from Placeholder Crew A? If it is a paid course, they can no longer open it. Their progress and certificates stay.')
    expect(mocks.removeIncludedCourseAction).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Removed. Their progress and certificates are kept.'))
    expect(mocks.removeIncludedCourseAction).toHaveBeenCalledWith(COMPANY, A)
    confirm.mockRestore()
  })
})
