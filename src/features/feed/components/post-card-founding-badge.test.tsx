import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedPost } from '../types'
import { PostCard } from './post-card'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/community/marine-engineers',
}))

vi.mock('../actions', () => ({
  loadReactionDetails: vi.fn(async () => ({ ok: true, page: { reactors: [], nextCursor: null } })),
  deletePost: vi.fn(async () => ({ ok: true })),
  repostPost: vi.fn(async () => ({ ok: true, postId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' })),
  setPostReaction: vi.fn(async () => ({ ok: true })),
  setPostSaved: vi.fn(async () => ({ ok: true })),
  setPostHidden: vi.fn(async () => ({ ok: true })),
  setCommentReaction: vi.fn(async () => ({ ok: true })),
  setPollVote: vi.fn(async () => ({ ok: true })),
  addComment: vi.fn(async () => ({ ok: true })),
}))

vi.mock('@/features/network/actions', () => ({
  followProfile: vi.fn(async () => ({ ok: true })),
  unfollowProfile: vi.fn(async () => ({ ok: true })),
}))

vi.mock('@/features/community/actions', () => ({ removeGroupPost: vi.fn(async () => ({ ok: true })) }))

function post(overrides: Partial<FeedPost> = {}): FeedPost {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    category: 'technical_discussion',
    body: 'Purifier vibration after the last overhaul: what would you check first?',
    postType: 'standard',
    createdAt: '2026-09-20T10:00:00.000Z',
    updatedAt: '2026-09-20T10:00:00.000Z',
    author: { id: '11111111-1111-4111-8111-111111111111', slug: 'member-a', fullName: 'Member A', avatarPath: null, headline: 'Second Engineer', rank: 'Second Engineer', currentCompany: null },
    media: null,
    poll: null,
    likeCount: 0,
    commentCount: 0,
    viewerLiked: false,
    viewerSaved: false,
    viewerOwns: false,
    viewerFollowsAuthor: false,
    group: { id: '22222222-2222-4222-8222-222222222222', slug: 'marine-engineers', name: 'Marine Engineers', visibility: 'public', iconUrl: null },
    comments: [],
    ...overrides,
  }
}

afterEach(() => cleanup())

const founder = { id: '33333333-3333-4333-8333-333333333333', slug: 'member-f', fullName: 'Member F', avatarPath: null, headline: 'Master', rank: 'Master', currentCompany: null, foundingMember: true }

describe('PostCard Founding Member badge (owner, 28 Dec 2026)', () => {
  it('shows next to the author name when the author holds it', () => {
    render(<PostCard post={post({ author: founder, group: null })} />)
    const badge = screen.getByRole('button', { name: 'Founding Member: what this means' })
    expect(badge.parentElement?.parentElement).toContainElement(screen.getByRole('link', { name: 'Member F' }))
  })

  it('shows nothing for other authors, or when the post is published as an organization', () => {
    const { rerender } = render(<PostCard post={post({ group: null })} />)
    expect(screen.queryByRole('button', { name: /Founding Member/ })).not.toBeInTheDocument()
    rerender(<PostCard post={post({ author: founder, group: null, organization: { id: '44444444-4444-4444-8444-444444444444', slug: 'org', name: 'Example Org', logoUrl: null } })} />)
    expect(screen.queryByRole('button', { name: /Founding Member/ })).not.toBeInTheDocument()
  })

  it('shows next to a comment author who holds it', () => {
    const comment = { id: '55555555-5555-4555-8555-555555555555', body: 'Check the bowl seals.', createdAt: '2026-09-20T11:00:00.000Z', author: founder, replies: [] }
    render(<PostCard post={post({ group: null, commentCount: 1, comments: [comment] })} />)
    const badges = screen.getAllByRole('button', { name: 'Founding Member: what this means' })
    expect(badges).toHaveLength(1)
    expect(badges[0]!.parentElement?.parentElement).toContainElement(screen.getByRole('link', { name: 'Member F' }))
  })
})
