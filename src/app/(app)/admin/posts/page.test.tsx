import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AllPostsRow } from '@/features/admin/all-posts/repository'

const mocks = vi.hoisted(() => ({
  requireAdminAccess: vi.fn(),
  listPosts: vi.fn(),
  listPlaceOptions: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }))
vi.mock('@/features/admin/admin-access', () => ({ requireAdminAccess: mocks.requireAdminAccess }))
vi.mock('@/features/admin/all-posts/repository', () => ({
  allPostsRepository: { listPosts: mocks.listPosts, listPlaceOptions: mocks.listPlaceOptions },
}))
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
    expect(within(privateItem).getByText('2 reports · 1 open')).toBeInTheDocument()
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
