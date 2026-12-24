import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  listHostedEvents: vi.fn(),
}))

vi.mock('next/navigation', () => ({ usePathname: () => '/events/hosting', useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/events/calendar-repository', () => ({ calendarEventRepository: { listHostedEvents: mocks.listHostedEvents } }))
vi.mock('@/features/events/components/event-nav', () => ({ EventNav: () => <nav aria-label="Events" /> }))
vi.mock('@/components/navigation/mobile-page-bar', () => ({ MobilePageBar: () => null }))

import HostingEventsPage from './page'

afterEach(() => cleanup())
beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: 'host-1' })
  mocks.listHostedEvents.mockResolvedValue([])
})

describe('/events/hosting', () => {
  it('confirms a deleted draft after the host is sent back here', async () => {
    render(await HostingEventsPage({ searchParams: Promise.resolve({ notice: 'draft-deleted' }) }))
    expect(screen.getByRole('status')).toHaveTextContent('Draft event deleted.')
  })

  it('shows no notice otherwise, including for an unknown one', async () => {
    render(await HostingEventsPage({ searchParams: Promise.resolve({}) }))
    expect(screen.queryByText('Draft event deleted.')).not.toBeInTheDocument()
    cleanup()
    render(await HostingEventsPage({ searchParams: Promise.resolve({ notice: 'constructor' }) }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})
