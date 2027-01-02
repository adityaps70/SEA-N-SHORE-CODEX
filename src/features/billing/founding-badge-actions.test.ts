import { beforeEach, describe, expect, it, vi } from 'vitest'

const setHidden = vi.fn()
const revalidatePath = vi.fn()

vi.mock('next/cache', () => ({ revalidatePath: (path: string) => revalidatePath(path) }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: vi.fn(async () => ({ id: '11111111-1111-4111-8111-111111111111' })) }))
vi.mock('./founding-badge-repository', async () => {
  class FoundingBadgeNotHeldError extends Error {
    constructor(message = 'Only a Founding Member can show or hide the Founding Member badge.') {
      super(message)
    }
  }
  return { FoundingBadgeNotHeldError, setFoundingBadgeHidden: (...args: unknown[]) => setHidden(...args) }
})

const { setFoundingBadgeHiddenAction } = await import('./founding-badge-actions')
const { FoundingBadgeNotHeldError } = await import('./founding-badge-repository')

beforeEach(() => {
  setHidden.mockReset()
  revalidatePath.mockReset()
})

describe('setFoundingBadgeHiddenAction', () => {
  it('hides the signed-in member’s own badge and refreshes the pages that show it', async () => {
    setHidden.mockResolvedValue({ holds: true, hidden: true })
    await expect(setFoundingBadgeHiddenAction(true)).resolves.toEqual({ ok: true, hidden: true })
    expect(setHidden).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', true)
    expect(revalidatePath).toHaveBeenCalledWith('/settings/billing')
  })

  it('refuses anything but true or false without touching the database', async () => {
    await expect(setFoundingBadgeHiddenAction('yes')).resolves.toEqual({ ok: false, error: 'Choose show or hide.' })
    expect(setHidden).not.toHaveBeenCalled()
  })

  it('says so when the member does not hold the badge, and hides other errors', async () => {
    setHidden.mockRejectedValueOnce(new FoundingBadgeNotHeldError())
    await expect(setFoundingBadgeHiddenAction(true)).resolves.toEqual({ ok: false, error: 'Only a Founding Member can show or hide the Founding Member badge.' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setHidden.mockRejectedValueOnce(new Error('connection reset'))
    await expect(setFoundingBadgeHiddenAction(false)).resolves.toEqual({ ok: false, error: 'Your choice could not be saved. Try again.' })
  })
})
