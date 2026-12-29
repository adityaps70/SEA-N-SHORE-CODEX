import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  headMediaObject: vi.fn(),
  verifyStoredUploadSignature: vi.fn(),
  enqueueRendition: vi.fn(),
  assertVideoHoursRoom: vi.fn(),
}))

vi.mock('@/lib/aws/storage', () => ({
  createMediaReadUrl: vi.fn(),
  createMediaUploadUrl: vi.fn(),
  deleteMediaObject: vi.fn(),
  headMediaObject: mocks.headMediaObject,
}))
vi.mock('@/lib/media-cdn/prepare-media', () => ({ prepareMediaForCdn: vi.fn() }))
vi.mock('@/lib/db/client', () => ({ query: vi.fn() }))
vi.mock('@/lib/uploads/verify-stored-upload', () => ({ verifyStoredUploadSignature: mocks.verifyStoredUploadSignature }))
vi.mock('./media-renditions', () => ({ enqueueRendition: mocks.enqueueRendition }))
vi.mock('./company-training/private-training-usage', () => ({ privateTrainingUsage: { assertVideoHoursRoom: mocks.assertVideoHoursRoom } }))

import { VideoHoursLimitError } from './company-training/private-training-rules'
import { verifyLearningMediaObject } from './media'

/**
 * Private training, part 4: every new course video (lesson video or trailer) passes the organization's video hours
 * check on the server before it is read, checked or queued for conversion. Files already in the course never do.
 */
const userId = '11111111-1111-4111-8111-111111111111'
const courseId = '33333333-3333-4333-8333-333333333333'
const lessonVideo = `learning/${userId}/${courseId}/lesson_video/77777777-7777-4777-8777-777777777777.mp4`
const trailer = `learning/${userId}/${courseId}/course_trailer/77777777-7777-4777-8777-777777777778.mp4`

describe('the video hours check on new course videos', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.headMediaObject.mockResolvedValue({ contentType: 'video/mp4', contentLength: 1024 })
    mocks.verifyStoredUploadSignature.mockResolvedValue('ok')
    mocks.enqueueRendition.mockResolvedValue(undefined)
    mocks.assertVideoHoursRoom.mockResolvedValue(undefined)
  })

  it('checks a new lesson video with its stated length, then queues it', async () => {
    await verifyLearningMediaObject({ userId, courseId, kind: 'lesson_video', storagePath: lessonVideo, durationSeconds: 420 })
    expect(mocks.assertVideoHoursRoom).toHaveBeenCalledWith(courseId, 420)
    expect(mocks.enqueueRendition).toHaveBeenCalledTimes(1)
  })

  it('checks a new trailer without a length', async () => {
    await verifyLearningMediaObject({ userId, courseId, kind: 'course_trailer', storagePath: trailer })
    expect(mocks.assertVideoHoursRoom).toHaveBeenCalledWith(courseId, null)
  })

  it('refuses before reading, checking or queueing the file', async () => {
    mocks.assertVideoHoursRoom.mockRejectedValue(new VideoHoursLimitError(7200, 2))
    await expect(verifyLearningMediaObject({ userId, courseId, kind: 'lesson_video', storagePath: lessonVideo })).rejects.toBeInstanceOf(VideoHoursLimitError)
    expect(mocks.headMediaObject).not.toHaveBeenCalled()
    expect(mocks.verifyStoredUploadSignature).not.toHaveBeenCalled()
    expect(mocks.enqueueRendition).not.toHaveBeenCalled()
  })

  it('never checks a video already in the course, so existing videos keep working', async () => {
    mocks.assertVideoHoursRoom.mockRejectedValue(new VideoHoursLimitError(7200, 2))
    await expect(verifyLearningMediaObject({ userId, courseId, kind: 'lesson_video', storagePath: lessonVideo, alreadyAttached: true })).resolves.toBeTruthy()
    expect(mocks.assertVideoHoursRoom).not.toHaveBeenCalled()
  })

  it('never checks other kinds of file', async () => {
    const pdf = `learning/${userId}/${courseId}/lesson_document/77777777-7777-4777-8777-777777777779.pdf`
    mocks.headMediaObject.mockResolvedValue({ contentType: 'application/pdf', contentLength: 1024 })
    await verifyLearningMediaObject({ userId, courseId, kind: 'lesson_document', storagePath: pdf })
    expect(mocks.assertVideoHoursRoom).not.toHaveBeenCalled()
  })
})
