import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  acceptStaffConsentAction: vi.fn(),
  startStaffCourseAction: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }) }))
vi.mock('../staff-course-actions', () => ({ acceptStaffConsentAction: mocks.acceptStaffConsentAction, startStaffCourseAction: mocks.startStaffCourseAction }))
vi.mock('../crew-actions', () => ({}))
vi.mock('../seat-actions', () => ({}))

import type { StaffTraining } from '../staff-courses-repository'
import { CompanyTrainingCard, staffClassDates } from './company-training-card'

const COMPANY = '22222222-2222-4222-8222-222222222222'
const COURSE = '33333333-3333-4333-8333-333333333333'
const base: StaffTraining = {
  companyId: COMPANY, companyName: 'Placeholder Marine Org', companySlug: 'placeholder-marine-org', sharing: 'active', open: true,
  needsNewConsent: false, canAcceptNewConsent: false,
  courses: [
    { courseId: COURSE, slug: 'placeholder-course', title: 'Placeholder Safety Course', state: 'not_started', batchMode: 'self_paced', batch: null },
    { courseId: '44444444-4444-4444-8444-444444444444', slug: 'placeholder-done', title: 'Placeholder Done Course', state: 'completed', batchMode: 'self_paced', batch: null },
  ],
}

afterEach(() => cleanup())
beforeEach(() => vi.clearAllMocks())

function group() {
  return screen.getByRole('group', { name: 'Staff courses from Placeholder Marine Org' })
}

describe('My Learning: staff courses (private training)', () => {
  it('lists the courses; Start opens the player, a finished one offers Review', async () => {
    mocks.startStaffCourseAction.mockResolvedValue({ ok: true, message: 'Course added to My Learning.', href: '/learn/courses/placeholder-course/learn' })
    render(<CompanyTrainingCard invitations={[]} sharing={[]} training={[base]} />)
    expect(within(group()).getByRole('link', { name: /Review/ }).getAttribute('href')).toBe('/learn/courses/placeholder-done/learn')
    fireEvent.click(within(group()).getByRole('button', { name: 'Start' }))
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/learn/courses/placeholder-course/learn'))
    expect(mocks.startStaffCourseAction).toHaveBeenCalledWith(COURSE)
  })

  it('asks staff on the first terms to accept the updated ones, with the approved lists, before showing courses', async () => {
    mocks.acceptStaffConsentAction.mockResolvedValue({ ok: true, message: 'Thank you. You can open its staff courses now.' })
    render(<CompanyTrainingCard invitations={[]} sharing={[]} training={[{ ...base, needsNewConsent: true, canAcceptNewConsent: true }]} />)
    expect(within(group()).queryByRole('button', { name: 'Start' })).toBeNull()
    expect(within(group()).getByText('Your progress, completion and best quiz score in those courses')).toBeTruthy()
    expect(within(group()).getByText('Your quiz answers, messages, posts and the rest of your profile')).toBeTruthy()
    fireEvent.click(within(group()).getByRole('button', { name: 'Accept and continue' }))
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
    expect(mocks.acceptStaffConsentAction).toHaveBeenCalledWith(COMPANY)
  })

  it('tells someone who stopped sharing under the first terms to ask for a new invitation', () => {
    render(<CompanyTrainingCard invitations={[]} sharing={[]} training={[{ ...base, sharing: 'withdrawn', needsNewConsent: true }]} />)
    expect(within(group()).getByText('To open these courses, ask Placeholder Marine Org to invite you again.')).toBeTruthy()
    expect(within(group()).queryByRole('button')).toBeNull()
  })

  it('shows a closed training as closed', () => {
    render(<CompanyTrainingCard invitations={[]} sharing={[]} training={[{ ...base, open: false, courses: [] }]} />)
    expect(within(group()).getByText('This training is closed.')).toBeTruthy()
  })

  it('live classes: before a manager adds them, staff see that they will be added to a class, and no Start', () => {
    const waiting: StaffTraining = {
      ...base,
      courses: [{ courseId: COURSE, slug: 'placeholder-live', title: 'Placeholder Live Course', state: 'not_started', batchMode: 'batches', batch: null }],
    }
    render(<CompanyTrainingCard invitations={[]} sharing={[]} training={[waiting]} />)
    expect(within(group()).getByText('Your training manager will add you to a class.')).toBeTruthy()
    expect(within(group()).queryByRole('button')).toBeNull()
    expect(within(group()).queryByRole('link')).toBeNull()
  })

  it('live classes: once in a class, staff see the class name and dates and Continue', () => {
    const enrolled: StaffTraining = {
      ...base,
      courses: [{
        courseId: COURSE, slug: 'placeholder-live', title: 'Placeholder Live Course', state: 'in_progress', batchMode: 'batches',
        batch: { title: 'Placeholder January class', startsAt: '2027-01-11T04:30:00.000Z', endsAt: '2027-01-22T12:30:00.000Z', timeZone: 'Asia/Kolkata' },
      }],
    }
    render(<CompanyTrainingCard invitations={[]} sharing={[]} training={[enrolled]} />)
    expect(within(group()).getByText('Class: Placeholder January class · 11 Jan 2027 – 22 Jan 2027')).toBeTruthy()
    expect(within(group()).getByRole('link', { name: /Continue/ }).getAttribute('href')).toBe('/learn/courses/placeholder-live/learn')
    expect(within(group()).queryByText('Your training manager will add you to a class.')).toBeNull()
    expect(within(group()).queryByRole('button')).toBeNull()
  })

  it('shows a class without an end date as "From …", in the class time zone', () => {
    expect(staffClassDates({ startsAt: '2027-01-10T20:00:00.000Z', endsAt: null, timeZone: 'Asia/Kolkata' })).toBe('From 11 Jan 2027')
  })

  it('shows "Not sharing" for a company the member stopped sharing with', () => {
    render(<CompanyTrainingCard invitations={[]} training={[]} sharing={[{ companyId: COMPANY, companyName: 'Placeholder Marine Org', companySlug: 'placeholder-marine-org', status: 'withdrawn', consentedAt: '2026-12-01T00:00:00.000Z', withdrawnAt: '2026-12-02T00:00:00.000Z', courses: 0 }]} />)
    expect(screen.getByText('Not sharing. It sees "Not sharing" instead of your progress.')).toBeTruthy()
  })
})
