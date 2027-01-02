import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OwnProfile } from '@/features/profiles/types'
import { PostComposer, withConvertibleVideoType } from './post-composer'

/** iPhone videos in the composer (Dec 2026): only with `videoConversion` (FEED_VIDEO_CONVERSION_ENABLED on the server). */
const mocks = vi.hoisted(() => ({
  createPostMediaUploads: vi.fn(),
  uploadPostMediaFile: vi.fn(async () => undefined),
  uploadVideoPoster: vi.fn(async () => undefined),
  readVideoDetails: vi.fn(async () => ({ durationSeconds: 42.5, width: 1080, height: 1920 }) as { durationSeconds: number; width: number; height: number } | null),
}))

vi.mock('@/lib/images/downscale-image', () => ({ downscaleImage: vi.fn(async (file: File) => file), imageReencodeErrorMessage: () => 'x' }))
vi.mock('../video-details', () => ({ readVideoDetails: mocks.readVideoDetails }))
vi.mock('../video-poster', () => ({ uploadVideoPoster: mocks.uploadVideoPoster }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('../actions', () => ({
  createPost: vi.fn(async () => ({ ok: true })),
  createPostMediaUploads: mocks.createPostMediaUploads,
  createPostVideoPosterUpload: vi.fn(),
  discardPendingPostMedia: vi.fn(async () => ({ ok: true })),
}))
vi.mock('../organization-post-actions', () => ({ loadPostingOrganizations: vi.fn(async () => ({ ok: true, organizations: [] })) }))
vi.mock('./upload-post-media', () => ({ uploadPostMediaFile: mocks.uploadPostMediaFile }))

const profile = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'member-a',
  profileType: 'seafarer',
  fullName: 'Member A',
  avatarPath: null,
  location: null,
  headline: null,
  summary: null,
  rank: null,
  currentCompany: null,
  currentVessel: null,
  sailingExperienceYears: null,
  vesselTypes: [],
  tradingAreas: [],
  shoreCareerPreference: false,
  availability: null,
  skills: [],
  contactVisibility: 'members',
  onboardingCompletedAt: '2026-09-02T10:00:00.000Z',
} as unknown as OwnProfile
const postId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const objectId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const MB = 1024 * 1024

function fileWithSize(name: string, type: string, size: number) {
  const file = new File(['x'], name, { type })
  Object.defineProperty(file, 'size', { configurable: true, value: size })
  return file
}
const photoVideoInput = () => screen.getByLabelText('Photo / Video') as HTMLInputElement
async function openComposer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /start a post/i }))
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  mocks.createPostMediaUploads.mockImplementation(async ({ files }: { files: Array<{ mimeType: string; size: number }> }) => ({
    ok: true,
    uploads: files.map((file) => ({ postId, storagePath: `${profile.id}/${postId}/${objectId}.mov`, mimeType: file.mimeType, size: file.size, uploadUrl: 'https://s3.example/upload' })),
  }))
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn((file: File) => `blob:${file.name}`) })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
})
afterEach(() => cleanup())

describe('PostComposer: iPhone videos', () => {
  it('switch off: today’s picker types and hint, and no phone hint', async () => {
    const user = userEvent.setup()
    render(<PostComposer profile={profile} />)
    await openComposer(user)
    expect(photoVideoInput()).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp,video/mp4,video/webm')
    expect(screen.getByText('Up to 10 photos · MP4 or WebM video, up to 100 MB')).toBeInTheDocument()
    expect(screen.queryByTestId('composer-media-hint-phone')).not.toBeInTheDocument()
  })

  it('switch on: accepts MOV and shows the formats on desktop and on phones', async () => {
    const user = userEvent.setup()
    render(<PostComposer profile={profile} videoConversion />)
    await openComposer(user)
    const hint = 'Up to 10 photos · MP4 or WebM video up to 100 MB · iPhone (MOV) video up to 200 MB · videos up to 3 minutes'
    expect(photoVideoInput()).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.mov')
    expect(screen.getAllByText(hint)).toHaveLength(2)
    expect(screen.getByTestId('composer-media-hint-phone')).toHaveTextContent(hint)
  })

  it('switch on: uploads a MOV with what the browser read, and stores its poster next to the MP4 it becomes', async () => {
    const user = userEvent.setup()
    render(<PostComposer profile={profile} videoConversion />)
    await openComposer(user)
    await user.upload(photoVideoInput(), fileWithSize('IMG_0042.MOV', 'video/quicktime', 150 * MB))

    await waitFor(() => expect(mocks.uploadPostMediaFile).toHaveBeenCalledTimes(1))
    expect(mocks.createPostMediaUploads).toHaveBeenCalledWith({
      files: [{ mimeType: 'video/quicktime', size: 150 * MB, fileName: 'IMG_0042.MOV', pageCount: null, durationSeconds: 42.5, width: 1080, height: 1920 }],
    })
    await waitFor(() => expect(mocks.uploadVideoPoster).toHaveBeenCalledWith(expect.objectContaining({ videoStoragePath: `${profile.id}/${postId}/${objectId}.mp4` })))
    // No "record at 720p" tip: an iPhone video is converted to 720p anyway.
    expect(screen.queryByText(/Recording at 720p/)).not.toBeInTheDocument()
  })

  it('switch on: refuses a MOV over 200 MB or over 3 minutes before asking for an upload link', async () => {
    const user = userEvent.setup()
    render(<PostComposer profile={profile} videoConversion />)
    await openComposer(user)
    await user.upload(photoVideoInput(), fileWithSize('big.mov', 'video/quicktime', 200 * MB + 1))
    expect(await screen.findByRole('alert')).toHaveTextContent('iPhone (MOV) videos must be 200 MB or smaller. MP4 and WebM videos must be 100 MB or smaller.')

    mocks.readVideoDetails.mockResolvedValueOnce({ durationSeconds: 200, width: 1080, height: 1920 })
    await user.upload(photoVideoInput(), fileWithSize('long.mov', 'video/quicktime', 50 * MB))
    expect(await screen.findByText('Videos can be up to 3 minutes long. Trim this one and try again.')).toBeInTheDocument()
    expect(mocks.createPostMediaUploads).not.toHaveBeenCalled()
  })

  it('switch off: a MOV is refused with today’s words', async () => {
    const user = userEvent.setup({ applyAccept: false })
    render(<PostComposer profile={profile} />)
    await openComposer(user)
    await user.upload(photoVideoInput(), fileWithSize('IMG_0042.MOV', 'video/quicktime', 10 * MB))
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a JPEG, PNG, WebP, MP4, WebM, or PDF file.')
    expect(mocks.createPostMediaUploads).not.toHaveBeenCalled()
  })

  it('gives a typeless .mov the QuickTime type only while the switch is on', () => {
    const typeless = new File(['x'], 'clip.MOV', { type: '' })
    expect(withConvertibleVideoType(typeless, false)).toBe(typeless)
    expect(withConvertibleVideoType(typeless, true).type).toBe('video/quicktime')
    const mp4 = new File(['x'], 'clip.mp4', { type: 'video/mp4' })
    expect(withConvertibleVideoType(mp4, true)).toBe(mp4)
  })
})
