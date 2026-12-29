import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CourseDraftInput } from '../course-repository'
import type { CoursePublisherOption } from '../publishers'

const mocks = vi.hoisted(() => ({
  createCourseDraft: vi.fn(),
  push: vi.fn(),
  setCourseAudience: vi.fn(),
  cancelCoursePublicReview: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push, refresh: vi.fn() }) }))
vi.mock('../course-actions', () => ({
  createCourseDraft: mocks.createCourseDraft,
  updateCourseDraft: vi.fn(),
  suggestCourseSlug: vi.fn(async () => ({ slug: '' })),
}))
vi.mock('../company-training/private-training-actions', () => ({
  setCourseAudience: mocks.setCourseAudience,
  cancelCoursePublicReview: mocks.cancelCoursePublicReview,
}))

import { CourseAudienceQuestion } from './course-audience-question'
import { CourseAudienceBadge } from './course-audience-badge'
import { CourseForm } from './course-form'
import { StaffOnlyPanel } from './staff-only-panel'

/** Private training 3c: "Who is this course for?" (no default, required), the Studio badge and the review request. */

const courseId = '33333333-3333-4333-8333-333333333333'
const initial: CourseDraftInput = {
  slug: 'placeholder-bridge-watch',
  title: 'Placeholder Bridge Watch Course',
  subtitle: null,
  description: 'A placeholder organization course used by automated tests of the course audience question only.',
  category: 'Deck',
  level: 'beginner',
  language: 'English',
  thumbnailPath: null,
  trailerPath: null,
  learningOutcomes: ['Keep a safe bridge watch'],
  requirements: [],
  targetAudience: [],
  accessType: 'free',
  priceMinor: 0,
  discountPriceMinor: null,
  currency: 'INR',
  certificateEnabled: false,
  courseFormat: 'recorded',
}

function organization(overrides: Partial<CoursePublisherOption> = {}): CoursePublisherOption {
  return {
    key: 'organization:44444444-4444-4444-8444-444444444444',
    kind: 'organization',
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Placeholder Marine Org',
    slug: 'placeholder-marine-org',
    verified: true,
    role: 'owner',
    canPublish: true,
    blocker: null,
    privateTraining: true,
    ...overrides,
  }
}

const personal: CoursePublisherOption = {
  key: 'personal:55555555-5555-4555-8555-555555555555',
  kind: 'personal',
  id: '55555555-5555-4555-8555-555555555555',
  name: 'Placeholder Trainer',
  slug: null,
  verified: true,
  role: null,
  canPublish: true,
  blocker: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.createCourseDraft.mockResolvedValue({ ok: true, courseId })
})

afterEach(() => cleanup())

describe('CourseAudienceQuestion', () => {
  it('has nothing selected, both answers required, and reports the choice', () => {
    const onChange = vi.fn()
    render(<CourseAudienceQuestion value={null} onChange={onChange} />)

    const group = screen.getByRole('group', { name: /Who is this course for\?/ })
    const staff = within(group).getByRole('radio', { name: /Only our staff/ })
    const everyone = within(group).getByRole('radio', { name: /Everyone on Sea N Shore/ })
    for (const radio of [staff, everyone]) {
      expect(radio).not.toBeChecked()
      expect(radio).toBeRequired()
    }
    fireEvent.click(everyone)
    expect(onChange).toHaveBeenCalledWith('everyone')
  })

  it('can keep "Only our staff" from being chosen while private training is off', () => {
    render(<CourseAudienceQuestion value={null} onChange={vi.fn()} staffDisabled />)
    expect(screen.getByRole('radio', { name: /Only our staff/ })).toBeDisabled()
    expect(screen.getByRole('radio', { name: /Everyone on Sea N Shore/ })).toBeEnabled()
  })
})

describe('creating an organization course with private training on', () => {
  it('asks the question with no default and won’t create the course without an answer', async () => {
    render(<CourseForm initialValue={initial} publisherOptions={[organization()]} />)

    expect(screen.getByRole('radio', { name: /Only our staff/ })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: /Everyone on Sea N Shore/ })).not.toBeChecked()
    fireEvent.submit(screen.getByRole('form', { name: 'New course details' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Choose who this course is for')
    expect(mocks.createCourseDraft).not.toHaveBeenCalled()
  })

  it('"Only our staff" makes the course free and is sent with the new course', async () => {
    render(<CourseForm initialValue={{ ...initial, accessType: 'paid', priceMinor: 99900 }} publisherOptions={[organization()]} />)

    fireEvent.click(screen.getByRole('radio', { name: /Only our staff/ }))
    expect(screen.getByLabelText('Access type')).toHaveValue('free')
    expect(screen.getByRole('option', { name: 'Paid' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Create draft course' }))

    await waitFor(() => expect(mocks.createCourseDraft).toHaveBeenCalledTimes(1))
    expect(mocks.createCourseDraft).toHaveBeenCalledWith(expect.objectContaining({
      publisherType: 'organization',
      audience: 'staff',
      accessType: 'free',
      priceMinor: 0,
    }))
  })

  it('is not asked for an organization without private training or a personal course', async () => {
    const { unmount } = render(<CourseForm initialValue={initial} publisherOptions={[organization({ privateTraining: false })]} />)
    expect(screen.queryByRole('group', { name: /Who is this course for\?/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create draft course' }))
    await waitFor(() => expect(mocks.createCourseDraft).toHaveBeenCalledTimes(1))
    expect(mocks.createCourseDraft.mock.calls[0]![0]).not.toHaveProperty('audience')
    unmount()

    render(<CourseForm initialValue={initial} publisherOptions={[personal, organization()]} />)
    expect(screen.queryByRole('group', { name: /Who is this course for\?/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /Placeholder Marine Org/ }))
    expect(screen.getByRole('group', { name: /Who is this course for\?/ })).toBeInTheDocument()
  })
})

describe('CourseAudienceBadge', () => {
  it('shows "Staff only" or "Everyone", and nothing when the question was never answered', () => {
    const { rerender, container } = render(<CourseAudienceBadge audience="staff" />)
    expect(screen.getByText('Staff only')).toBeInTheDocument()
    rerender(<CourseAudienceBadge audience="everyone" />)
    expect(screen.getByText('Everyone')).toBeInTheDocument()
    rerender(<CourseAudienceBadge audience={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('says when a staff-only course is waiting for review to become public', () => {
    render(<CourseAudienceBadge audience="staff" publicReviewRequested />)
    expect(screen.getByText('Waiting for Sea N Shore’s review to become public')).toBeInTheDocument()
  })
})

describe('the "Staff only" panel', () => {
  it('asks the question when it was never answered', () => {
    render(<StaffOnlyPanel courseId={courseId} initialAudience={null} privateTrainingOn />)
    expect(screen.getByRole('radio', { name: /Only our staff/ })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: /Everyone on Sea N Shore/ })).not.toBeChecked()
    expect(screen.getByText('Answer this before you send the course for review.')).toBeInTheDocument()
  })

  it('asks Sea N Shore’s review for a published course, shows the wait and lets them cancel the request', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    mocks.setCourseAudience.mockResolvedValue({ ok: true, staffOnly: true, audience: 'staff', publicReviewRequested: true, message: 'Sent to Sea N Shore.' })
    mocks.cancelCoursePublicReview.mockResolvedValue({ ok: true, message: 'Request cancelled. This course stays staff only.' })
    render(<StaffOnlyPanel courseId={courseId} initialAudience="staff" privateTrainingOn everPublished />)

    expect(screen.getByRole('radio', { name: /Only our staff/ })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: /Everyone on Sea N Shore/ }))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('stays staff only until Sea N Shore approves it'))
    expect(await screen.findByText('Waiting for Sea N Shore’s review to become public')).toBeInTheDocument()
    expect(mocks.setCourseAudience).toHaveBeenCalledWith(courseId, 'everyone')
    expect(screen.getByRole('radio', { name: /Only our staff/ })).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel the request' }))
    await waitFor(() => expect(screen.queryByText('Waiting for Sea N Shore’s review to become public')).not.toBeInTheDocument())
    expect(mocks.cancelCoursePublicReview).toHaveBeenCalledWith(courseId)
    confirm.mockRestore()
  })
})
