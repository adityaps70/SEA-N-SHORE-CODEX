import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FOUNDING_MEMBER_BADGE_NOTE, FoundingMemberBadge } from './founding-member-badge'
import { ProfileHeader } from '@/features/profiles/components/profile-header'
import { SearchPersonRow } from '@/app/(app)/search/search-result-rows'
import type { PublicProfile } from '@/features/profiles/types'
import type { NetworkProfile } from '@/features/network/types'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => '/search' }))
vi.mock('@/features/network/actions', () => ({
  followProfile: vi.fn(async () => ({ ok: true })),
  unfollowProfile: vi.fn(async () => ({ ok: true })),
  sendConnectionRequest: vi.fn(async () => ({ ok: true })),
}))

afterEach(() => cleanup())

const badgeButton = () => screen.getByRole('button', { name: 'Founding Member: what this means' })

describe('FoundingMemberBadge (owner, 28 Dec 2026)', () => {
  it('is an amber pill with a crown and the words, never the verified tick', () => {
    render(<FoundingMemberBadge />)
    const button = badgeButton()
    expect(button).toHaveTextContent('Founding Member')
    expect(button).toHaveClass('rounded-full', 'border-amber-300', 'bg-amber-50', 'text-amber-900')
    expect(button.className).not.toMatch(/ocean|teal/)
    expect(button.querySelector('svg')).toHaveClass('lucide-crown')
    expect(button.querySelector('.lucide-badge-check')).toBeNull()
    expect(screen.queryByRole('img', { name: /verified/i })).not.toBeInTheDocument()
  })

  it('opens a short note on tap that says it is not a verification, and closes again', () => {
    render(<FoundingMemberBadge />)
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    expect(badgeButton()).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(badgeButton())
    expect(badgeButton()).toHaveAttribute('aria-expanded', 'true')
    const note = screen.getByRole('note')
    expect(note).toHaveTextContent(FOUNDING_MEMBER_BADGE_NOTE)
    expect(note).toHaveTextContent('not a verification')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    fireEvent.click(badgeButton())
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })
})

const profile: PublicProfile = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'member-a',
  profileType: 'seafarer',
  fullName: 'Member A',
  avatarPath: null,
  coverPath: null,
  location: null,
  headline: 'Chief Officer',
  summary: null,
  rank: 'Chief Officer',
  currentCompany: null,
  currentVessel: null,
  sailingExperienceYears: null,
  vesselTypes: [],
  tradingAreas: [],
  shoreCareerPreference: false,
  availability: null,
  skills: [],
} as unknown as PublicProfile

describe('where the badge shows', () => {
  it('profile header: next to the name only when set', () => {
    const { rerender } = render(<ProfileHeader profile={profile} foundingMember />)
    expect(badgeButton().closest('div')).toContainElement(screen.getByRole('heading', { level: 1, name: 'Member A' }))
    rerender(<ProfileHeader profile={profile} />)
    expect(screen.queryByRole('button', { name: /Founding Member/ })).not.toBeInTheDocument()
  })

  it('search people row: next to the name, outside the profile link', () => {
    const person = { ...profile, relationship: { following: false, connection: { kind: 'none', connectionId: null } } } as unknown as NetworkProfile
    const { rerender } = render(<ul><SearchPersonRow profile={{ ...person, foundingMember: true }} /></ul>)
    const button = badgeButton()
    expect(button.closest('a')).toBeNull()
    rerender(<ul><SearchPersonRow profile={person} /></ul>)
    expect(screen.queryByRole('button', { name: /Founding Member/ })).not.toBeInTheDocument()
  })
})
