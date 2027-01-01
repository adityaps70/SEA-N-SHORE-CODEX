import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  assign: vi.fn(),
  unassign: vi.fn(),
  setPlatformCoursesCompany: vi.fn(),
  setIncludesPlatformCourses: vi.fn(),
  adminActionMfaMissing: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))
vi.mock('./training-repository', () => ({ trainingRepository: { companySlug: vi.fn(async () => 'placeholder-org') } }))
vi.mock('./included-courses-repository', async () => {
  const actual = await vi.importActual<typeof import('./included-courses-repository')>('./included-courses-repository')
  return {
    IncludedAdminError: actual.IncludedAdminError,
    includedCoursesRepository: {
      assign: mocks.assign,
      unassign: mocks.unassign,
      setPlatformCoursesCompany: mocks.setPlatformCoursesCompany,
      setIncludesPlatformCourses: mocks.setIncludesPlatformCourses,
    },
  }
})
vi.mock('@/features/admin/mfa-gate', () => ({ ADMIN_MFA_REQUIRED_MESSAGE: 'Set up two-step sign-in first.', adminActionMfaMissing: mocks.adminActionMfaMissing }))
vi.mock('@/features/admin/auto-pay-status-check', () => ({ checkAutoPayStatus: vi.fn() }))

import { setIncludedPlatformCourses, setPlatformCoursesOrganization } from '@/features/admin/private-training-admin-actions'
import { giveIncludedCourseAction, removeIncludedCourseAction } from './included-courses-actions'
import { IncludedAdminError } from './included-courses-repository'
import { IncludedCourseError } from './included-courses-rules'
import { SeatError } from './seat-rules'

/** The server actions for our own courses given from the plan (owner, 30 Dec 2026). Placeholder ids only. */
const COMPANY = '22222222-2222-4222-8222-222222222222'
const COURSE = '33333333-3333-4333-8333-333333333333'
const A = '55555555-5555-4555-8555-555555555555'
const B = '66666666-6666-4666-8666-666666666666'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: 'manager-1' })
  mocks.adminActionMfaMissing.mockResolvedValue(false)
})

describe('giving a course (training managers)', () => {
  it('refuses bad input before signing in or touching anything', async () => {
    expect(await giveIncludedCourseAction(COMPANY, { courseId: 'nope', profileIds: [A] })).toEqual({ ok: false, error: 'Choose a course and at least one staff member.' })
    expect(await giveIncludedCourseAction(COMPANY, { courseId: COURSE, profileIds: [] })).toEqual({ ok: false, error: 'Choose a course and at least one staff member.' })
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
    expect(mocks.assign).not.toHaveBeenCalled()
  })

  it('reports who was given it, who already had it, and who was skipped and why', async () => {
    mocks.assign.mockResolvedValue([
      { profileId: A, ok: true, seatId: 's1', enrollmentId: 'e1', alreadyHad: false },
      { profileId: B, ok: true, seatId: 's2', enrollmentId: null, alreadyHad: true },
      { profileId: 'x', ok: false, code: 'included_learner_not_staff' },
    ])
    const result = await giveIncludedCourseAction(COMPANY, { courseId: COURSE, profileIds: [A, B] })
    expect(mocks.assign).toHaveBeenCalledWith({ actorId: 'manager-1' }, COMPANY, { courseId: COURSE, profileIds: [A, B], batchId: null })
    expect(result).toEqual({
      ok: true,
      message: 'Given to 1 person. They can open it now. 1 person already had the course. Their own access is unchanged; your report shows their progress from today. 1 person skipped: This person is not on your staff list, or has not accepted the current sharing terms yet.',
    })
  })

  it('answers in plain words when our courses are not included or the person may not manage training', async () => {
    mocks.assign.mockRejectedValueOnce(new IncludedCourseError('included_off'))
    expect(await giveIncludedCourseAction(COMPANY, { courseId: COURSE, profileIds: [A] })).toEqual({ ok: false, error: 'Sea N Shore’s courses are not included in your plan right now. Contact Sea N Shore to include them.' })
    mocks.assign.mockRejectedValueOnce(new SeatError('company_training_not_allowed'))
    expect(await giveIncludedCourseAction(COMPANY, { courseId: COURSE, profileIds: [A] })).toEqual({ ok: false, error: 'Only the owner, administrators and learning managers of this organization can manage its training.' })
  })

  it('takes a course back', async () => {
    mocks.unassign.mockResolvedValue({ courseId: COURSE })
    expect(await removeIncludedCourseAction(COMPANY, A)).toEqual({ ok: true, message: 'Removed. Their progress and certificates are kept.' })
    mocks.unassign.mockRejectedValueOnce(new IncludedCourseError('included_seat_not_found'))
    expect(await removeIncludedCourseAction(COMPANY, A)).toEqual({ ok: false, error: 'We could not find this course for this person. Refresh the page and try again.' })
  })
})

describe('the platform administrator’s controls', () => {
  it('need the admin second factor before anything changes', async () => {
    mocks.adminActionMfaMissing.mockResolvedValue(true)
    expect(await setPlatformCoursesOrganization(COMPANY, 'set')).toEqual({ ok: false, error: 'Set up two-step sign-in first.' })
    expect(await setIncludedPlatformCourses(COMPANY, true)).toEqual({ ok: false, error: 'Set up two-step sign-in first.' })
    expect(mocks.setPlatformCoursesCompany).not.toHaveBeenCalled()
    expect(mocks.setIncludesPlatformCourses).not.toHaveBeenCalled()
  })

  it('sets and clears our own organization, and refuses anyone who is not an administrator', async () => {
    mocks.setPlatformCoursesCompany.mockResolvedValue({ changed: true })
    expect(await setPlatformCoursesOrganization(COMPANY, 'set')).toEqual({ ok: true, message: 'Saved. This organization’s public courses are the ones included.' })
    expect(mocks.setPlatformCoursesCompany).toHaveBeenLastCalledWith('manager-1', COMPANY)
    expect(await setPlatformCoursesOrganization(COMPANY, 'clear')).toEqual({ ok: true, message: 'Cleared. No courses are included for any organization.' })
    expect(mocks.setPlatformCoursesCompany).toHaveBeenLastCalledWith('manager-1', null)
    mocks.setPlatformCoursesCompany.mockRejectedValueOnce(new IncludedAdminError('admin_forbidden'))
    expect(await setPlatformCoursesOrganization(COMPANY, 'set')).toEqual({ ok: false, error: 'Only Sea N Shore administrators can change this.' })
  })

  it('switches our courses on and off for one organization', async () => {
    mocks.setIncludesPlatformCourses.mockResolvedValue({ changed: true })
    expect(await setIncludedPlatformCourses(COMPANY, true)).toEqual({ ok: true, message: 'Sea N Shore’s courses are included for this organization’s staff while private training is on.' })
    expect(await setIncludedPlatformCourses(COMPANY, false)).toEqual({ ok: true, message: 'Sea N Shore’s courses are no longer included. Staff can no longer open the paid ones; progress and certificates are kept.' })
    mocks.setIncludesPlatformCourses.mockRejectedValueOnce(new IncludedAdminError('private_training_not_set_up'))
    expect(await setIncludedPlatformCourses(COMPANY, true)).toEqual({ ok: false, error: 'Switch private training on for this organization first.' })
  })
})
