import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  deleteDraftEvent: vi.fn(),
  deleteMediaObject: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/lib/aws/storage', () => ({ deleteMediaObject: mocks.deleteMediaObject }))
vi.mock('./draft-delete-repository', async (importOriginal) => {
  const original = await importOriginal<typeof import('./draft-delete-repository')>()
  return { ...original, eventDraftDeleteRepository: { deleteDraftEvent: mocks.deleteDraftEvent } }
})

import { deleteDraftEventAction } from './draft-delete-actions'
import { EventDraftDeleteError } from './draft-delete-repository'

const EVENT_ID = '00000000-0000-4000-8000-000000000010'
const BANNER = 'events/00000000-0000-4000-8000-000000000001/banners/00000000-0000-4000-8000-000000000002.jpg'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: 'user-1' })
  mocks.deleteDraftEvent.mockResolvedValue({ bannerPath: null })
  mocks.deleteMediaObject.mockResolvedValue(undefined)
})

describe('deleteDraftEventAction', () => {
  it('checks the session, deletes as the signed-in member and refreshes Hosting and the event pages', async () => {
    await expect(deleteDraftEventAction(EVENT_ID)).resolves.toEqual({ ok: true })
    expect(mocks.requireAwsUser).toHaveBeenCalledTimes(1)
    expect(mocks.deleteDraftEvent).toHaveBeenCalledWith('user-1', EVENT_ID)
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/hosting')
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/events/${EVENT_ID}`)
    expect(mocks.deleteMediaObject).not.toHaveBeenCalled()
  })

  it('deletes the banner file after the event is gone, and still succeeds if that fails', async () => {
    mocks.deleteDraftEvent.mockResolvedValue({ bannerPath: BANNER })
    mocks.deleteMediaObject.mockRejectedValue(new Error('s3 unavailable'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(deleteDraftEventAction(EVENT_ID)).resolves.toEqual({ ok: true })
    expect(mocks.deleteMediaObject).toHaveBeenCalledWith(BANNER)
    expect(mocks.deleteDraftEvent.mock.invocationCallOrder[0]).toBeLessThan(mocks.deleteMediaObject.mock.invocationCallOrder[0]!)
    log.mockRestore()
  })

  it('refuses an invalid id without touching the database', async () => {
    await expect(deleteDraftEventAction('not-an-id')).resolves.toEqual({ ok: false, error: 'Invalid event.' })
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
    expect(mocks.deleteDraftEvent).not.toHaveBeenCalled()
  })

  it('refuses a signed-out request', async () => {
    mocks.requireAwsUser.mockRejectedValue(Object.assign(new Error('auth'), { name: 'AwsAuthenticationRequiredError' }))
    await expect(deleteDraftEventAction(EVENT_ID)).resolves.toEqual({ ok: false, error: 'Your session has expired. Sign in again to delete this draft.' })
    expect(mocks.deleteDraftEvent).not.toHaveBeenCalled()
  })

  it.each([
    ['event_forbidden', 'Only the host or an organization event manager can delete this draft.'],
    ['event_not_draft', 'Only a draft event can be deleted. You can cancel a published event instead.'],
    ['event_has_registrations', 'People have registered for this event, so it can’t be deleted. You can cancel it instead.'],
    ['event_has_payments', 'This event has payment records, so it can’t be deleted. You can cancel it instead.'],
    ['event_changed', 'This event changed while you were deleting it. Open it again to check.'],
  ] as const)('explains a %s refusal and deletes no file', async (code, message) => {
    mocks.deleteDraftEvent.mockRejectedValue(new EventDraftDeleteError(code))
    await expect(deleteDraftEventAction(EVENT_ID)).resolves.toEqual({ ok: false, error: message })
    expect(mocks.deleteMediaObject).not.toHaveBeenCalled()
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })
})
