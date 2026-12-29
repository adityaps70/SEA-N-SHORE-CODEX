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

const badgeButton = () => screen.getByRole('button', { name: 'Founding Member' })

describe('FoundingMemberBadge (owner, 28-29 Dec 2026)', () => {
  it('is just a symbol: an amber circle with a crown, no words, never the verified tick', () => {
    render(<FoundingMemberBadge />)
    const button = badgeButton()
    expect(button).toHaveTextContent('')
    expect(button).toHaveClass('rounded-full', 'bg-amber-100', 'ring-amber-300')
    expect(button.className).not.toMatch(/ocean|teal/)
    expect(button.querySelector('svg')).toHaveClass('lucide-crown', 'text-amber-700')
    expect(button.querySelector('.lucide-badge-check')).toBeNull()
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('shows "Founding Member" and the note while hovered, and hides it again', () => {
    render(<FoundingMemberBadge />)
    fireEvent.mouseEnter(badgeButton().parentElement!)
    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent('Founding Member')
    expect(tip).toHaveTextContent(FOUNDING_MEMBER_BADGE_NOTE)
    expect(tip).toHaveTextContent('Not a verification')
    expect(badgeButton()).toHaveAttribute('aria-describedby', tip.id)
    fireEvent.mouseLeave(badgeButton().parentElement!)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('stays open after a click or tap until Escape or a tap elsewhere', () => {
    render(<FoundingMemberBadge />)
    fireEvent.click(badgeButton())
    expect(badgeButton()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('tooltip')).toHaveTextContent('Founding Member')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    fireEvent.click(badgeButton())
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('shows the words for keyboard users on focus', () => {
    render(<FoundingMemberBadge />)
    fireEvent.focus(badgeButton())
    expect(screen.getByRole('tooltip')).toHaveTextContent('Founding Member')
    fireEvent.blur(badgeButton())
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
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
