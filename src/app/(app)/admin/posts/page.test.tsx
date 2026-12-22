import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AllPostsMediaView } from '@/features/admin/all-posts/media'
import type { AllPostsMediaItem, AllPostsRow } from '@/features/admin/all-posts/repository'

const mocks = vi.hoisted(() => ({
  requireAdminAccess: vi.fn(),
  listPosts: vi.fn(),
  listPlaceOptions: vi.fn(),
  signAllPostsMedia: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }))
vi.mock('@/features/admin/admin-access', () => ({ requireAdminAccess: mocks.requireAdminAccess }))
vi.mock('@/features/admin/all-posts/repository', () => ({
  allPostsRepository: { listPosts: mocks.listPosts, listPlaceOptions: mocks.listPlaceOptions },
}))
vi.mock('@/features/admin/all-posts/media', () => ({ signAllPostsMedia: mocks.signAllPostsMedia }))
vi.mock('@/features/admin/components/all-posts-remove-panel', () => ({
  AllPostsRemovePanel: ({ postId }: { postId: string }) => <div data-testid="remove-panel">{postId}</div>,
}))

import AdminAllPostsPage from './page'

const adminUser = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'placeholder-sub', email: 'admin@example.com' }

function row(overrides: Partial<AllPostsRow> & { id: string }): AllPostsRow {
  return {
    body: 'Placeholder post text.',
    postType: 'standard',
    category: 'technical_discussion',
    createdAt: '2026-12-01T03:00:00.000000Z',
    repostOfPostId: null,
    author: { id: '22222222-2222-4222-8222-222222222222', fullName: 'Placeholder Member', slug: 'placeholder-member', email: 'member@placeholder.example', loadTest: false, testAccount: false },
    community: null,
    organization: null,
    jobShare: null,
    country: 'IN',
    reports: { total: 0, open: 0 },
    counts: { reactions: 0, comments: 0 },
    media: [],
    poll: null,
    repostOf: null,
    ...overrides,
  }
}

const homePost = row({ id: 'a0000000-0000-4000-8000-000000000001' })
const privatePost = row({
  id: 'a0000000-0000-4000-8000-000000000002',
  community: { id: 'c0000000-0000-4000-8000-000000000001', name: 'Placeholder Private Engineers', slug: 'placeholder-private', isPrivate: true, archived: false },
  country: 'PH',
  reports: { total: 2, open: 1 },
})
const orgJobShare = row({
  id: 'a0000000-0000-4000-8000-000000000003',
  organization: { id: 'd0000000-0000-4000-8000-000000000001', name: 'Placeholder Manila Shipping', slug: 'placeholder-manila' },
  jobShare: { jobId: 'e0000000-0000-4000-8000-000000000001', title: 'Placeholder Second Engineer' },
})
const testAuthorPost = row({
  id: 'a0000000-0000-4000-8000-000000000004',
  postType: 'poll',
  author: { id: '33333333-3333-4333-8333-333333333333', fullName: 'E2E Placeholder Tester', slug: 'e2e-placeholder-tester', email: null, loadTest: false, testAccount: false },
})
const flaggedTestPost = row({
  id: 'a0000000-0000-4000-8000-000000000005',
  author: { id: '44444444-4444-4444-8444-444444444444', fullName: 'Placeholder Tutorial', slug: 'placeholder-tutorial', email: null, loadTest: false, testAccount: true },
})
const loadTestPost = row({
  id: 'a0000000-0000-4000-8000-000000000006',
  author: { id: '55555555-5555-4555-8555-555555555555', fullName: 'Placeholder Load', slug: 'placeholder-load', email: null, loadTest: true, testAccount: false },
})
const nextCursor = { createdAt: '2026-11-30T10:00:00.000000Z', id: 'a0000000-0000-4000-8000-000000000006' }

afterEach(() => cleanup())

describe('/admin/posts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdminAccess.mockResolvedValue({ kind: 'platform', user: adminUser })
    mocks.listPosts.mockResolvedValue({ posts: [homePost, privatePost, orgJobShare, testAuthorPost, flaggedTestPost, loadTestPost], nextCursor, scope: { kind: 'platform' } })
    mocks.listPlaceOptions.mockResolvedValue({ communities: [], organizations: [] })
    mocks.signAllPostsMedia.mockResolvedValue(new Map())
  })

  it('checks admin access (platform, or Moderation for a country admin), then lists posts newest first with the filters from the address', async () => {
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({ country: 'PH', contact: '1' }) }))

    expect(mocks.requireAdminAccess).toHaveBeenCalledWith('moderation')
    expect(screen.getByRole('link', { name: 'Deleted content' })).toHaveAttribute('href', '/admin/deleted-content')
    expect(mocks.listPosts).toHaveBeenCalledWith(adminUser.id, expect.objectContaining({ country: 'PH', hasContact: true }), { cursor: null })
    expect(mocks.listPlaceOptions).toHaveBeenCalledWith(adminUser.id)
    expect(screen.getByRole('heading', { name: 'All posts' })).toBeInTheDocument()
    expect(screen.getByText('6 posts on this page')).toBeInTheDocument()
    expect(screen.getByRole('form', { name: 'Filter posts' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Clear filters' })).toBeInTheDocument()
  })

  it('shows the author, the time in India, where it was posted, and the quick actions', async () => {
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({}) }))

    const home = screen.getAllByRole('article')[0]!
    expect(within(home).getByText('Placeholder Member')).toBeInTheDocument()
    expect(within(home).getByText('Home feed')).toBeInTheDocument()
    expect(within(home).getByText('India')).toBeInTheDocument()
    const time = within(home).getByText(/IST$/)
    expect(time).toHaveAttribute('dateTime', homePost.createdAt)
    expect(time.textContent).toMatch(/1 Dec 2026.*8:30/)

    const items = screen.getAllByRole('listitem')
    expect(within(items[0]!).getByRole('link', { name: /Open post/ })).toHaveAttribute('href', `/posts/${homePost.id}`)
    expect(within(items[0]!).getByRole('link', { name: /View author/ })).toHaveAttribute('href', `/admin/users/${homePost.author.id}`)
    expect(within(items[0]!).getByTestId('remove-panel')).toHaveTextContent(homePost.id)

    const privateItem = items[1]!
    expect(within(privateItem).getByText('Community: Placeholder Private Engineers')).toBeInTheDocument()
    expect(within(privateItem).getByText('Private community')).toBeInTheDocument()
    expect(within(privateItem).getByText('Reported · 1 open')).toBeInTheDocument()
    expect(within(privateItem).getByText('0 reactions · 0 comments · 2 reports')).toBeInTheDocument()
    expect(within(privateItem).getByRole('link', { name: 'Reports' })).toHaveAttribute('href', '/admin/moderation?status=open&type=post')

    const share = items[2]!
    expect(within(share).getByText('Organization: Placeholder Manila Shipping')).toBeInTheDocument()
    expect(within(share).getByText('Job share: Placeholder Second Engineer')).toBeInTheDocument()
    expect(within(share).queryByText('Home feed')).not.toBeInTheDocument()
  })

  it('marks test accounts: the name or email guess, the test-account flag and load-test accounts', async () => {
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({}) }))
    const items = screen.getAllByRole('listitem')
    expect(within(items[0]!).queryByText('Test account')).not.toBeInTheDocument()
    expect(within(items[3]!).getByText('Test account')).toBeInTheDocument()
    expect(within(items[3]!).getByText('Poll')).toBeInTheDocument()
    expect(within(items[4]!).getByText('Test account')).toBeInTheDocument()
    expect(within(items[5]!).getByText('Test account')).toBeInTheDocument()
    expect(screen.getAllByText('Test account')).toHaveLength(3)
  })

  it('pages with a keyset cursor: older posts, and back to the newest', async () => {
    const { unmount } = render(await AdminAllPostsPage({ searchParams: Promise.resolve({ reported: 'yes' }) }))
    expect(screen.getByRole('link', { name: 'Older posts' })).toHaveAttribute('href', `/admin/posts?reported=yes&after=${encodeURIComponent(`${nextCursor.createdAt}_${nextCursor.id}`)}`)
    expect(screen.queryByRole('link', { name: 'Back to newest' })).not.toBeInTheDocument()
    unmount()

    mocks.listPosts.mockResolvedValueOnce({ posts: [homePost], nextCursor: null, scope: { kind: 'platform' } })
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({ reported: 'yes', after: `${nextCursor.createdAt}_${nextCursor.id}` }) }))
    expect(mocks.listPosts).toHaveBeenLastCalledWith(adminUser.id, expect.objectContaining({ reported: 'yes' }), { cursor: nextCursor })
    expect(screen.getByRole('link', { name: 'Back to newest' })).toHaveAttribute('href', '/admin/posts?reported=yes')
    expect(screen.queryByRole('link', { name: 'Older posts' })).not.toBeInTheDocument()
  })

  it('says so when nothing matches', async () => {
    mocks.listPosts.mockResolvedValueOnce({ posts: [], nextCursor: null, scope: { kind: 'platform' } })
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({ type: 'poll' }) }))
    expect(screen.getByText('No posts match these filters')).toBeInTheDocument()
    expect(screen.getByText('Change or clear the filters to see more posts.')).toBeInTheDocument()
  })

  it('a country admin with Moderation "act" sees their countries\u2019 posts and may remove them', async () => {
    mocks.requireAdminAccess.mockResolvedValueOnce({ kind: 'country', user: adminUser, countries: ['PH'], permissions: { moderation: 'act' } })
    mocks.listPosts.mockResolvedValueOnce({ posts: [privatePost], nextCursor: null, scope: { kind: 'country', countries: ['PH'], level: 'act' } })
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({}) }))

    expect(mocks.listPosts).toHaveBeenCalledWith(adminUser.id, expect.anything(), { cursor: null })
    expect(screen.getByText(/Every live post from your countries \(Philippines\)/)).toBeInTheDocument()
    expect(screen.getByTestId('remove-panel')).toHaveTextContent(privatePost.id)
    // Deleted content is a platform page; a country admin does not get the button.
    expect(screen.queryByRole('link', { name: 'Deleted content' })).not.toBeInTheDocument()
  })

  it('a country admin with Moderation "view" sees the posts without the remove panel', async () => {
    mocks.requireAdminAccess.mockResolvedValueOnce({ kind: 'country', user: adminUser, countries: ['PH'], permissions: { moderation: 'view' } })
    mocks.listPosts.mockResolvedValueOnce({ posts: [privatePost], nextCursor: null, scope: { kind: 'country', countries: ['PH'], level: 'view' } })
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({}) }))

    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.queryByTestId('remove-panel')).not.toBeInTheDocument()
    expect(screen.getByText(/removing them needs Moderation "act"/)).toBeInTheDocument()
  })

  it('a country admin without Moderation gets the not-found page', async () => {
    mocks.requireAdminAccess.mockResolvedValueOnce({ kind: 'country', user: adminUser, countries: ['PH'], permissions: { organizations: 'act' } })
    await expect(AdminAllPostsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mocks.listPosts).not.toHaveBeenCalled()
  })

  it('passes on the not-found answer the admin gate gives everyone else', async () => {
    mocks.requireAdminAccess.mockRejectedValueOnce(new Error('NEXT_NOT_FOUND'))
    await expect(AdminAllPostsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mocks.listPosts).not.toHaveBeenCalled()
  })
})

describe('/admin/posts: what each post contains (owner, 17 Dec)', () => {
  const photo: AllPostsMediaItem = { id: 'f0000000-0000-4000-8000-000000000001', storagePath: 'p/1/photo.jpg', mimeType: 'image/jpeg', altText: 'Placeholder deck photo', fileName: null, pageCount: null }
  const photo2: AllPostsMediaItem = { id: 'f0000000-0000-4000-8000-000000000002', storagePath: 'p/1/photo2.png', mimeType: 'image/png', altText: null, fileName: null, pageCount: null }
  const video: AllPostsMediaItem = { id: 'f0000000-0000-4000-8000-000000000003', storagePath: 'p/1/video.mp4', mimeType: 'video/mp4', altText: null, fileName: null, pageCount: null }
  const pdf: AllPostsMediaItem = { id: 'f0000000-0000-4000-8000-000000000004', storagePath: 'p/1/doc.pdf', mimeType: 'application/pdf', altText: null, fileName: 'Placeholder checklist.pdf', pageCount: 3 }
  const sourcePhoto: AllPostsMediaItem = { id: 'f0000000-0000-4000-8000-000000000005', storagePath: 'p/2/photo.webp', mimeType: 'image/webp', altText: null, fileName: null, pageCount: null }
  const views = new Map<string, AllPostsMediaView>([
    [photo.id, { kind: 'image', id: photo.id, thumbnailUrl: '/m/i/one/768.webp?sig=1', fullUrl: 'https://media.placeholder.example/photo.jpg?sig=1', altText: photo.altText }],
    [photo2.id, { kind: 'image', id: photo2.id, thumbnailUrl: null, fullUrl: null, altText: null }],
    [video.id, { kind: 'video', id: video.id, url: '/m/f/two/file.mp4?sig=2', posterUrl: 'https://media.placeholder.example/video.poster.jpg?sig=2', mimeType: 'video/mp4' }],
    [pdf.id, { kind: 'document', id: pdf.id, url: 'https://media.placeholder.example/doc.pdf?sig=3', fileName: pdf.fileName, mimeType: pdf.mimeType, pageCount: 3 }],
    [sourcePhoto.id, { kind: 'image', id: sourcePhoto.id, thumbnailUrl: '/m/i/three/768.webp?sig=4', fullUrl: 'https://media.placeholder.example/source.webp?sig=4', altText: null }],
  ])

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdminAccess.mockResolvedValue({ kind: 'platform', user: adminUser })
    mocks.listPlaceOptions.mockResolvedValue({ communities: [], organizations: [] })
    mocks.signAllPostsMedia.mockResolvedValue(views)
  })

  it('signs the files of the listed posts and their reposted originals, after the access checks, and shows them', async () => {
    const withMedia = row({ id: 'a0000000-0000-4000-8000-000000000011', media: [photo, photo2, video, pdf], counts: { reactions: 12, comments: 3 } })
    const repost = row({
      id: 'a0000000-0000-4000-8000-000000000012',
      postType: 'repost',
      body: '',
      repostOfPostId: 'a0000000-0000-4000-8000-000000000099',
      repostOf: {
        id: 'a0000000-0000-4000-8000-000000000099', removed: false, body: 'Placeholder original text.', createdAt: '2026-11-30T03:00:00.000000Z',
        author: { fullName: 'Placeholder Original Author', slug: 'placeholder-original' },
        community: { name: 'Placeholder Private Engineers', isPrivate: true }, organization: null, media: [sourcePhoto], poll: null,
      },
    })
    mocks.listPosts.mockResolvedValue({ posts: [withMedia, repost], nextCursor: null, scope: { kind: 'platform' } })
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({}) }))

    expect(mocks.signAllPostsMedia).toHaveBeenCalledWith([photo, photo2, video, pdf, sourcePhoto])
    expect(mocks.requireAdminAccess.mock.invocationCallOrder[0]!).toBeLessThan(mocks.signAllPostsMedia.mock.invocationCallOrder[0]!)

    const [first, second] = screen.getAllByRole('article')
    // Photos: the thumbnail, uncropped, opening the original full size; a photo that could not be signed says so.
    const image = within(first!).getByRole('img', { name: 'Placeholder deck photo' })
    expect(image).toHaveAttribute('src', '/m/i/one/768.webp?sig=1')
    expect(image.className).toContain('object-contain')
    expect(image.className).toContain('h-auto')
    expect(image.className).not.toContain('object-cover')
    expect(within(first!).getByRole('link', { name: 'Open photo 1 full size' })).toHaveAttribute('href', 'https://media.placeholder.example/photo.jpg?sig=1')
    expect(within(first!).getByRole('link', { name: 'Open photo 1 full size' })).toHaveAttribute('target', '_blank')
    expect(within(first!).getByText('Photo unavailable')).toBeInTheDocument()
    // Video: poster frame and an inline player.
    const player = within(first!).getByLabelText('Video 1 in this post')
    expect(player.tagName).toBe('VIDEO')
    expect(player).toHaveAttribute('poster', 'https://media.placeholder.example/video.poster.jpg?sig=2')
    expect(player).toHaveAttribute('controls')
    expect(player.querySelector('source')).toHaveAttribute('src', '/m/f/two/file.mp4?sig=2')
    // Document: name, type, pages and an open link.
    expect(within(first!).getByText('Placeholder checklist.pdf')).toBeInTheDocument()
    expect(within(first!).getByText('PDF · 3 pages')).toBeInTheDocument()
    expect(within(first!).getByRole('link', { name: 'Open' })).toHaveAttribute('href', 'https://media.placeholder.example/doc.pdf?sig=3')
    expect(within(first!).getByText('12 reactions · 3 comments · 0 reports')).toBeInTheDocument()

    // The reposted original, inside the repost, with its own photo.
    const original = within(second!).getByRole('region', { name: 'Reposted post' })
    expect(within(original).getByText('Placeholder Original Author')).toBeInTheDocument()
    expect(within(original).getByText(/Community: Placeholder Private Engineers \(private\)/)).toBeInTheDocument()
    expect(within(original).getByText('Placeholder original text.')).toBeInTheDocument()
    expect(within(original).getByRole('img', { name: 'Photo 1 in this post' })).toHaveAttribute('src', '/m/i/three/768.webp?sig=4')
    expect(within(second!).getByText('Repost without a comment.')).toBeInTheDocument()
  })

  it('a removed or missing original says so and shows none of it', async () => {
    const removed = row({
      id: 'a0000000-0000-4000-8000-000000000013', postType: 'repost', body: '', repostOfPostId: 'a0000000-0000-4000-8000-000000000098',
      repostOf: { id: 'a0000000-0000-4000-8000-000000000098', removed: true, body: '', createdAt: '2026-11-30T03:00:00.000000Z', author: { fullName: 'Placeholder Hidden Author', slug: null }, community: null, organization: null, media: [], poll: null },
    })
    const missing = row({ id: 'a0000000-0000-4000-8000-000000000014', postType: 'repost', body: '', repostOfPostId: null, repostOf: null })
    mocks.listPosts.mockResolvedValue({ posts: [removed, missing], nextCursor: null, scope: { kind: 'platform' } })
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getByText('The original post was removed.')).toBeInTheDocument()
    expect(screen.queryByText('Placeholder Hidden Author')).not.toBeInTheDocument()
    expect(screen.getByText('The original post no longer exists.')).toBeInTheDocument()
  })

  it('shows a poll\u2019s question and options with their votes', async () => {
    const poll = row({
      id: 'a0000000-0000-4000-8000-000000000015', postType: 'poll', body: 'Placeholder poll question?',
      poll: { totalVotes: 4, options: [{ id: 'o1', label: 'Placeholder yes', votes: 3 }, { id: 'o2', label: 'Placeholder no', votes: 1 }] },
    })
    mocks.listPosts.mockResolvedValue({ posts: [poll], nextCursor: null, scope: { kind: 'platform' } })
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getByText('Placeholder poll question?')).toBeInTheDocument()
    expect(screen.getByText('Poll · 4 votes')).toBeInTheDocument()
    expect(screen.getByText('Placeholder yes')).toBeInTheDocument()
    expect(screen.getByText('3 votes · 75%')).toBeInTheDocument()
    expect(screen.getByText('1 vote · 25%')).toBeInTheDocument()
  })

  it('shows the full text with "Show more", and lists the links in it', async () => {
    const long = `${'Placeholder line of a long post. '.repeat(30)}\nVisit https://placeholder.example/jobs?id=7, or www.placeholder-ship.in.`
    mocks.listPosts.mockResolvedValue({ posts: [row({ id: 'a0000000-0000-4000-8000-000000000016', body: long })], nextCursor: null, scope: { kind: 'platform' } })
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({}) }))

    const text = screen.getByText(/Visit https:\/\/placeholder\.example/)
    expect(text.textContent).toBe(long)
    expect(text.className).toContain('line-clamp-8')
    const more = screen.getByRole('button', { name: 'Show more' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(more)
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
    expect(text.className).not.toContain('line-clamp-8')

    expect(screen.getByText('2 links in this post')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'placeholder.example' })).toHaveAttribute('href', 'https://placeholder.example/jobs?id=7')
    expect(screen.getByRole('link', { name: 'placeholder-ship.in' })).toHaveAttribute('href', 'https://www.placeholder-ship.in')
    expect(screen.getByRole('link', { name: 'placeholder.example' })).toHaveAttribute('rel', 'noopener noreferrer nofollow')
  })

  it('short text has no "Show more"', async () => {
    mocks.listPosts.mockResolvedValue({ posts: [row({ id: 'a0000000-0000-4000-8000-000000000017' })], nextCursor: null, scope: { kind: 'platform' } })
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({}) }))
    expect(screen.getByText('Placeholder post text.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument()
  })

  it('passes the "Has photos or videos" filter from the address', async () => {
    mocks.listPosts.mockResolvedValue({ posts: [], nextCursor: null, scope: { kind: 'platform' } })
    render(await AdminAllPostsPage({ searchParams: Promise.resolve({ media: '1' }) }))
    expect(mocks.listPosts).toHaveBeenCalledWith(adminUser.id, expect.objectContaining({ hasMedia: true }), { cursor: null })
    expect(screen.getByRole('checkbox', { name: 'Has photos or videos' })).toBeChecked()
  })
})
