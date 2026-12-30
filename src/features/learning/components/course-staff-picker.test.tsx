import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), addStaffToCourse: vi.fn() }))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }))
vi.mock('../course-roster-actions', () => ({ addStaffToCourse: mocks.addStaffToCourse }))

import type { StaffCandidate } from '../course-roster-repository'
import { CourseStaffPicker, staffAddedText } from './course-staff-picker'

const COURSE = '22222222-2222-4222-8222-222222222222'
const BATCH = '33333333-3333-4333-8333-333333333333'
const OTHER_BATCH = '44444444-4444-4444-8444-444444444444'

const people: StaffCandidate[] = [
  { profileId: '90000000-0000-4000-8000-000000000001', name: 'Placeholder Crew One', vessel: 'MT Placeholder', rank: 'Master', sharing: 'active' },
  { profileId: '90000000-0000-4000-8000-000000000002', name: 'Placeholder Crew Two', vessel: null, rank: null, sharing: 'withdrawn' },
  { profileId: '90000000-0000-4000-8000-000000000003', name: 'Placeholder Crew Three', vessel: null, rank: 'Bosun', sharing: 'active' },
]

afterEach(() => cleanup())
beforeEach(() => vi.clearAllMocks())

function picker() {
  return screen.getByRole('region', { name: 'Add from staff list' })
}

describe('Add from staff list (private training)', () => {
  it('lists staff with their tags and "Not sharing", selects several and adds them to the batch in one go', async () => {
    mocks.addStaffToCourse.mockResolvedValue({ ok: true, outcome: { added: 2, alreadyEnrolled: 0, notStaff: 0 } })
    render(
      <CourseStaffPicker
        courseId={COURSE} candidates={people} more={false} waitingForConsent={0} search="" searchPath="/learn/studio/x"
        batch={{ id: BATCH, title: 'Placeholder January class', closedLabel: null, seatsLeft: 5 }}
      />,
    )
    expect(within(picker()).getByText(/Adding to/).textContent).toBe('Adding to Placeholder January class · 5 seats left')
    expect(within(picker()).getByText('MT Placeholder · Master')).toBeTruthy()
    expect(within(picker()).getByText('Not sharing')).toBeTruthy()
    const add = within(picker()).getByRole('button', { name: 'Add selected' }) as HTMLButtonElement
    expect(add.disabled).toBe(true)

    fireEvent.click(within(picker()).getByRole('checkbox', { name: /Placeholder Crew One/ }))
    fireEvent.click(within(picker()).getByRole('checkbox', { name: /Placeholder Crew Two/ }))
    fireEvent.click(within(picker()).getByRole('button', { name: 'Add 2 people' }))
    await waitFor(() => expect(mocks.addStaffToCourse).toHaveBeenCalledWith(COURSE, BATCH, [people[0]!.profileId, people[1]!.profileId]))
    await waitFor(() => expect(within(picker()).getByRole('status').textContent).toBe('Added 2 people.'))
    expect(mocks.refresh).toHaveBeenCalled()
  })

  it('"Select all shown" selects and clears every listed person', () => {
    render(<CourseStaffPicker courseId={COURSE} candidates={people} more={false} waitingForConsent={0} search="" searchPath="/x" />)
    fireEvent.click(within(picker()).getByRole('checkbox', { name: 'Select all shown (3)' }))
    expect(within(picker()).getByRole('button', { name: 'Add 3 people' })).toBeTruthy()
    fireEvent.click(within(picker()).getByRole('checkbox', { name: 'Select all shown (3)' }))
    expect(within(picker()).getByRole('button', { name: 'Add selected' })).toBeTruthy()
  })

  it('will not add more people than the batch has seats left', () => {
    render(
      <CourseStaffPicker
        courseId={COURSE} candidates={people} more={false} waitingForConsent={0} search="" searchPath="/x"
        batch={{ id: BATCH, title: 'Placeholder class', closedLabel: null, seatsLeft: 1 }}
      />,
    )
    fireEvent.click(within(picker()).getByRole('checkbox', { name: 'Select all shown (3)' }))
    expect((within(picker()).getByRole('button', { name: 'Add 3 people' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(picker()).getByText('This batch has 1 seat left. Select fewer people or raise the seat limit.')).toBeTruthy()
    expect(mocks.addStaffToCourse).not.toHaveBeenCalled()
  })

  it('on the Learners page, asks for a batch, skips closed ones, and sends the chosen one', async () => {
    mocks.addStaffToCourse.mockResolvedValue({ ok: true, outcome: { added: 1, alreadyEnrolled: 1, notStaff: 1 } })
    render(
      <CourseStaffPicker
        courseId={COURSE} candidates={people} more={false} waitingForConsent={0} search="" searchPath="/x"
        batches={[
          { id: OTHER_BATCH, title: 'Placeholder full class', closedLabel: 'Full', seatsLeft: 0 },
          { id: BATCH, title: 'Placeholder open class', closedLabel: null, seatsLeft: null },
        ]}
      />,
    )
    const select = within(picker()).getByRole('combobox', { name: 'Batch' }) as HTMLSelectElement
    expect(select.value).toBe(BATCH)
    expect((within(select).getByRole('option', { name: 'Placeholder full class (Full)' }) as HTMLOptionElement).disabled).toBe(true)
    fireEvent.click(within(picker()).getByRole('checkbox', { name: /Placeholder Crew Three/ }))
    fireEvent.click(within(picker()).getByRole('button', { name: 'Add 1 person' }))
    await waitFor(() => expect(mocks.addStaffToCourse).toHaveBeenCalledWith(COURSE, BATCH, [people[2]!.profileId]))
    await waitFor(() => expect(within(picker()).getByRole('status').textContent).toBe(
      'Added 1 person. 1 person was already on the course. 1 person could not be added: only people on your staff list who accepted the sharing terms can join.',
    ))
  })

  it('a self-paced course sends no batch; a refusal is shown as an alert', async () => {
    mocks.addStaffToCourse.mockResolvedValue({ ok: false, error: 'Only people on your staff list who accepted the sharing terms can join this course.' })
    render(<CourseStaffPicker courseId={COURSE} candidates={people} more={false} waitingForConsent={0} search="" searchPath="/x" />)
    expect(within(picker()).queryByRole('combobox')).toBeNull()
    fireEvent.click(within(picker()).getByRole('checkbox', { name: /Placeholder Crew One/ }))
    fireEvent.click(within(picker()).getByRole('button', { name: 'Add 1 person' }))
    await waitFor(() => expect(within(picker()).getByRole('alert').textContent).toBe('Only people on your staff list who accepted the sharing terms can join this course.'))
    expect(mocks.addStaffToCourse).toHaveBeenCalledWith(COURSE, null, [people[0]!.profileId])
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('searches on the server, keeping the batch filter, and explains who is missing', () => {
    render(
      <CourseStaffPicker
        courseId={COURSE} candidates={[]} more={false} waitingForConsent={2} search="Placeholder" searchPath="/learn/studio/courses/x/learners"
        keepParams={{ batch: BATCH }}
      />,
    )
    const form = within(picker()).getByRole('search') as HTMLFormElement
    expect(form.getAttribute('action')).toBe('/learn/studio/courses/x/learners')
    expect(form.getAttribute('method')).toBe('get')
    expect((form.querySelector('input[name="batch"]') as HTMLInputElement).value).toBe(BATCH)
    expect((within(form).getByRole('searchbox', { name: 'Search the staff list' }) as HTMLInputElement).value).toBe('Placeholder')
    expect(within(picker()).getByText('No one on your staff list matches this search.')).toBeTruthy()
    expect(within(picker()).getByText('2 people on your staff list have not accepted the sharing terms yet. They appear here once they do.')).toBeTruthy()
  })

  it('says when only the first matches are shown', () => {
    render(<CourseStaffPicker courseId={COURSE} candidates={people} more waitingForConsent={0} search="" searchPath="/x" />)
    expect(within(picker()).getByText('Showing the first 3. Search to find others.')).toBeTruthy()
  })

  it('words the outcome', () => {
    expect(staffAddedText({ added: 0, alreadyEnrolled: 2, notStaff: 0 })).toBe('Added 0 people. 2 people were already on the course.')
  })
})
