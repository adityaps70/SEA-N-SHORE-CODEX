import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import NetworkPage from './page'
import { getNetworkHub, getPeopleSuggestions, isPeopleRankingEnabled } from '@/features/network/queries'

const profile = {
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'capt-meera-nair',
  profileType: 'seafarer',
  fullName: 'Capt. Meera Nair',
  avatarPath: null,
  location: 'Mumbai, India',
  headline: 'Master Mariner | Tanker Operations',
  summary: 'Experienced tanker professional.',
  rank: 'Master',
  currentCompany: 'Ocean Example',
  currentVessel: null,
  sailingExperienceYears: 18,
  vesselTypes: ['Oil Tanker'],
  tradingAreas: ['Worldwide'],
  shoreCareerPreference: false,
  availability: null,
  skills: ['Navigation'],
  relationship: { following: true, connection: { kind: 'connected', connectionId: '33333333-3333-4333-8333-333333333333' } },
  relationshipSince: '2026-09-09T10:00:00.000Z',
}

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/network' }))

vi.mock('@/features/network/queries', () => ({
  getNetworkHub: vi.fn(async (tab: string, ...args: string[]) => ({
    tab,
    profiles: tab === 'requests' ? [] : [profile],
    receivedRequests: tab === 'requests' ? [profile] : [],
    sentRequests: [],
    incomingRequestCount: tab === 'requests' ? 1 : 0,
    totalCount: 1,
    followView: args[1] ?? 'following',
  })),
  isPeopleRankingEnabled: vi.fn(async () => false),
  getPeopleSuggestions: vi.fn(async () => []),
}))

vi.mock('@/features/network/components/network-profile-card', () => ({
  NetworkProfileCard: ({ profile: item }: { profile: typeof profile }) => <div>Discover card {item.fullName}</div>,
}))

vi.mock('@/features/network/components/network-person-list-row', () => ({
  NetworkPersonListRow: ({ profile: item, kind }: { profile: typeof profile; kind: string }) => <div>{kind} row {item.fullName}</div>,
}))

vi.mock('@/features/network/components/network-invitation-row', () => ({
  NetworkInvitationRow: ({ profile: item }: { profile: typeof profile }) => <div>Phone invitation {item.fullName}</div>,
}))

vi.mock('@/features/network/components/manage-network-row', () => ({
  ManageNetworkRow: ({ incomingRequestCount }: { incomingRequestCount: number }) => (
    <button type="button">Manage my network ({incomingRequestCount})</button>
  ),
}))

vi.mock('@/features/network/components/connection-request-card', () => ({
  ConnectionRequestCard: ({ profile: item, direction }: { profile: typeof profile; direction: string }) => <div>{direction} request {item.fullName}</div>,
}))

afterEach(() => cleanup())

describe('Maritime Network page', () => {
  it('renders Discover as a LinkedIn-style people-you-may-know grid within the existing Sea N Shore shell', async () => {
    render(await NetworkPage({ searchParams: Promise.resolve({ tab: 'discover' }) }))

    expect(screen.getByRole('heading', { name: 'People worth knowing at sea and ashore.' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'My Network' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'People you may know' })).toBeInTheDocument()
    const discoverCard = screen.getByText('Discover card Capt. Meera Nair')
    expect(discoverCard).toBeInTheDocument()
    expect(discoverCard.parentElement).toHaveClass('xl:grid-cols-4')
  })

  it('on phones leads Discover with Manage my network and invitations, then a 2-column suggestion grid', async () => {
    render(await NetworkPage({ searchParams: Promise.resolve({ tab: 'discover' }) }))

    expect(screen.getByRole('button', { name: /Manage my network/ })).toBeInTheDocument()
    // The desktop tab row stays, hidden below md where Manage my network replaces it.
    expect(screen.getByRole('navigation', { name: 'My Network' }).parentElement).toHaveClass('max-md:hidden')

    const invitations = screen.getByRole('region', { name: 'Invitations (1)' })
    expect(invitations).toHaveClass('md:hidden')
    expect(invitations).toHaveTextContent('Phone invitation Capt. Meera Nair')
    expect(screen.getByRole('link', { name: 'Show all' })).toHaveAttribute('href', '/network?tab=requests')

    const grid = screen.getByTestId('network-suggestion-grid')
    expect(grid).toHaveClass('max-md:grid-cols-2', 'max-md:gap-2')
    // The page intro is hidden on phones.
    expect(screen.getByRole('heading', { name: 'People worth knowing at sea and ashore.' }).closest('.max-md\\:hidden')).not.toBeNull()
  })

  it('groups Discover by why people are suggested when the new People you may know is on (round G)', async () => {
    vi.mocked(isPeopleRankingEnabled).mockResolvedValueOnce(true)
    vi.mocked(getPeopleSuggestions).mockImplementation(async (_limit, section) => (section === 'mutual' ? [profile] as never : []))
    render(await NetworkPage({ searchParams: Promise.resolve({ tab: 'discover' }) }))

    expect(screen.getByRole('heading', { name: 'Mutual connections' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See all: Mutual connections' })).toHaveAttribute('href', '/network?tab=discover&section=mutual')
    expect(screen.queryByRole('heading', { name: 'Shipmates' })).not.toBeInTheDocument()
    // Round H (H7): the only suggested person is already under Mutual connections, so More people you may know is hidden.
    expect(screen.queryByRole('heading', { name: 'More people you may know' })).not.toBeInTheDocument()
    expect(screen.getAllByText('Discover card Capt. Meera Nair')).toHaveLength(1)
    expect(screen.getByText(/Already following someone\? See them under/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Following' })).toHaveAttribute('href', '/network?tab=following')
    vi.mocked(getPeopleSuggestions).mockReset()
  })

  it('shows each person once across Discover sections and More people you may know (round H, H7)', async () => {
    const other = { ...profile, id: '44444444-4444-4444-8444-444444444444', slug: 'placeholder-member', fullName: 'Placeholder Member' }
    const third = { ...profile, id: '55555555-5555-4555-8555-555555555555', slug: 'placeholder-officer', fullName: 'Placeholder Officer' }
    vi.mocked(isPeopleRankingEnabled).mockResolvedValueOnce(true)
    vi.mocked(getNetworkHub).mockImplementationOnce(async (tab) => ({
      tab, profiles: [profile, other, third], receivedRequests: [], sentRequests: [], incomingRequestCount: 0, totalCount: 3,
    }) as never)
    vi.mocked(getPeopleSuggestions).mockImplementation(async (_limit, section) => (
      section === 'mutual' ? [profile] as never : section === 'similar' ? [profile, other] as never : []
    ))
    render(await NetworkPage({ searchParams: Promise.resolve({ tab: 'discover' }) }))

    expect(screen.getByRole('heading', { name: 'Mutual connections' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Similar rank' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'More people you may know' })).toBeInTheDocument()
    expect(screen.getAllByText('Discover card Capt. Meera Nair')).toHaveLength(1)
    expect(screen.getAllByText('Discover card Placeholder Member')).toHaveLength(1)
    expect(screen.getAllByText('Discover card Placeholder Officer')).toHaveLength(1)
    vi.mocked(getPeopleSuggestions).mockReset()
  })

  it('hides the connections search hint on phones', async () => {
    render(await NetworkPage({ searchParams: Promise.resolve({ tab: 'connections' }) }))
    expect(screen.getByText('Search also matches rank, company & location')).toHaveClass('max-md:hidden')
    expect(screen.queryByRole('button', { name: /Manage my network/ })).not.toBeInTheDocument()
  })

  it('renders Connections as a searchable recently-added list with a connection count', async () => {
    render(await NetworkPage({ searchParams: Promise.resolve({ tab: 'connections' }) }))

    expect(screen.getByRole('heading', { name: '1 connection' })).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: 'Search connections' })).toBeInTheDocument()
    expect(screen.getByText('Sort by:')).toBeInTheDocument()
    expect(screen.getAllByText('Recently added').length).toBeGreaterThan(0)
    expect(screen.getByText('connection row Capt. Meera Nair')).toBeInTheDocument()
  })

  it('renders Following with LinkedIn-style Following and Followers sub-tabs', async () => {
    render(await NetworkPage({ searchParams: Promise.resolve({ tab: 'following', view: 'following' }) }))

    expect(screen.getByRole('heading', { name: 'Your Network' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Following' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Followers' })).toBeInTheDocument()
    expect(screen.getByText('You are following 1 person in your maritime network.')).toBeInTheDocument()
    expect(screen.getByText('following row Capt. Meera Nair')).toBeInTheDocument()
  })

  it('renders Requests as an invitations surface with Received and Sent views', async () => {
    render(await NetworkPage({ searchParams: Promise.resolve({ tab: 'requests', view: 'received' }) }))

    expect(screen.getByRole('heading', { name: 'Invitations' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Received/ })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: /Sent/ })).toBeInTheDocument()
    expect(screen.getByText('incoming request Capt. Meera Nair')).toBeInTheDocument()
  })
})
