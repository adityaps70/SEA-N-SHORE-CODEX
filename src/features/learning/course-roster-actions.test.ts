import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  canUsePlatformAdminAuthority: vi.fn(),
  enrolByEmail: vi.fn(),
  addStaff: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/admin/mfa-gate', () => ({ canUsePlatformAdminAuthority: mocks.canUsePlatformAdminAuthority }))
vi.mock('./course-roster-repository', async () => {
  class StaffRosterError extends Error {
    constructor(readonly code: string, readonly seatsLeft: number | null = null) {
      super(code)
    }
  }
  return { StaffRosterError, courseRosterRepository: { enrolByEmail: mocks.enrolByEmail, addStaff: mocks.addStaff } }
})

const { StaffRosterError } = await import('./course-roster-repository')
const { addStaffToCourse, enrolLearnerByEmail } = await import('./course-roster-actions')

const COURSE = '22222222-2222-4222-8222-222222222222'
const BATCH = '33333333-3333-4333-8333-333333333333'
const PERSON = '90000000-0000-4000-8000-000000000001'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: 'manager-1' })
  mocks.canUsePlatformAdminAuthority.mockResolvedValue(false)
})

describe('roster actions on a staff-only course (private training)', () => {
  it('explains that only eligible staff can join, by email', async () => {
    mocks.enrolByEmail.mockRejectedValue(new StaffRosterError('not_staff'))
    expect(await enrolLearnerByEmail(COURSE, 'crew-001@example.test', BATCH)).toEqual({
      ok: false, error: 'Only people on your staff list who accepted the sharing terms can join this course.',
    })
  })

  it('adds staff from the list into the batch, for the signed-in manager', async () => {
    mocks.addStaff.mockResolvedValue({ added: 1, alreadyEnrolled: 0, notStaff: 0 })
    expect(await addStaffToCourse(COURSE, BATCH, [PERSON])).toEqual({ ok: true, outcome: { added: 1, alreadyEnrolled: 0, notStaff: 0 } })
    expect(mocks.addStaff).toHaveBeenCalledWith({ actorId: 'manager-1', courseId: COURSE, allCourses: false, batchId: BATCH }, [PERSON])
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/learn/studio/courses/${COURSE}/batches/${BATCH}`)
  })

  it('says how many seats are left when too many are chosen', async () => {
    mocks.addStaff.mockRejectedValue(new StaffRosterError('seats', 2))
    expect(await addStaffToCourse(COURSE, BATCH, [PERSON])).toEqual({ ok: false, error: 'This batch has only 2 seats left. Select fewer people or raise the seat limit.' })
  })

  it('checks the input before signing in or reading anything', async () => {
    expect((await addStaffToCourse(COURSE, BATCH, [])).ok).toBe(false)
    expect((await addStaffToCourse(COURSE, BATCH, ['not-a-person'])).ok).toBe(false)
    expect((await addStaffToCourse(COURSE, BATCH, Array.from({ length: 101 }, () => PERSON))).ok).toBe(false)
    expect((await addStaffToCourse('nope', null, [PERSON])).ok).toBe(false)
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
    expect(mocks.addStaff).not.toHaveBeenCalled()
  })
})
