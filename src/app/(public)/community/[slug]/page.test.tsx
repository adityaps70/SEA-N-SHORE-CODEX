import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getVerifiedUser: vi.fn(),
  getPublicBySlug: vi.fn(),
  signedInPage: vi.fn(),
  signedInMetadata: vi.fn(),
  notFound: vi.fn(() => { throw new Error('NEXT_NOT_FOUND') }),
}))

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }))
vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.getVerifiedUser }))
vi.mock('@/features/community/repository', () => ({ communityRepository: { getPublicBySlug: mocks.getPublicBySlug } }))
vi.mock('./signed-in-page', () => ({ SignedInCommunityPage: mocks.signedInPage, signedInCommunityMetadata: mocks.signedInMetadata }))

import CommunityPage, { generateMetadata } from './page'

const params = Promise.resolve({ slug: 'sire-readiness' })
const group = {
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'sire-readiness',
  name: 'SIRE Readiness',
  description: 'Inspection preparation for tanker officers.',
  rules: 'No vetting reports or names of vessels.',
  coverUrl: null,
  iconUrl: null,
  icon: 'Ship',
  visibility: 'public',
  joinPolicy: 'open',
  memberCount: 42,
  ownerOrganization: { id: 'org-1', slug: 'harbour-line', name: 'Harbour Line Shipping' },
  category: { id: 'cat-1', slug: 'safety', name: 'Safety', icon: null, hidden: false },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getVerifiedUser.mockResolvedValue(null)
})
afterEach(cleanup)

describe('community page (SEO round 1, 6b)', () => {
  it('gives members the full signed-in page, unchanged', async () => {
    mocks.getVerifiedUser.mockResolvedValue({ id: 'member-1' })
    mocks.signedInPage.mockResolvedValue(<p>Member page</p>)
    mocks.signedInMetadata.mockResolvedValue({ title: 'Member title' })
    render(await CommunityPage({ params }))
    expect(screen.getByText('Member page')).toBeTruthy()
    expect(await generateMetadata({ params })).toEqual({ title: 'Member title' })
    expect(mocks.getPublicBySlug).not.toHaveBeenCalled()
  })

  it('shows visitors the about page only, with sign-in to join', async () => {
    mocks.getPublicBySlug.mockResolvedValue(group)
    render(await CommunityPage({ params }))
    expect(screen.getByRole('heading', { level: 1, name: 'SIRE Readiness' })).toBeTruthy()
    expect(screen.getByText('42 members')).toBeTruthy()
    expect(screen.getByText('Safety')).toBeTruthy()
    expect(screen.getByText('Inspection preparation for tanker officers.')).toBeTruthy()
    expect(screen.getByText('No vetting reports or names of vessels.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Harbour Line Shipping' }).getAttribute('href')).toBe('/organizations/harbour-line')
    expect(screen.getByRole('link', { name: 'Sign in to join' }).getAttribute('href')).toBe('/auth/sign-in?next=%2Fcommunity%2Fsire-readiness')
    expect(screen.getByRole('link', { name: 'Create a free account' }).getAttribute('href')).toBe('/auth/sign-up?next=%2Fcommunity%2Fsire-readiness')
    // No posts, members, moderators or tabs.
    expect(screen.queryByRole('heading', { name: 'Moderators' })).toBeNull()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('search')).toBeNull()
    expect(screen.getByText(/Posts and the member list are for Sea N Shore members/)).toBeTruthy()
  })

  it('is not found for visitors when the community is private, archived or missing', async () => {
    mocks.getPublicBySlug.mockResolvedValue(null)
    await expect(CommunityPage({ params })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(await generateMetadata({ params })).toEqual({ title: 'Group' })
  })

  it('gives search engines a canonical address and a description', async () => {
    mocks.getPublicBySlug.mockResolvedValue(group)
    const metadata = await generateMetadata({ params })
    expect(metadata.title).toBe('SIRE Readiness')
    expect(metadata.description).toBe('Inspection preparation for tanker officers.')
    expect(metadata.alternates?.canonical).toBe('/community/sire-readiness')
    mocks.getPublicBySlug.mockResolvedValue({ ...group, description: '' })
    expect((await generateMetadata({ params })).description).toBe('SIRE Readiness, a maritime community on Sea N Shore.')
  })
})
