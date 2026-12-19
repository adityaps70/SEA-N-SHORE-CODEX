import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/components/brand/wordmark', () => ({ Wordmark: () => <div>Sea N Shore</div> }))
vi.mock('@/features/auth/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/features/messaging/components/messaging-unread-badge', () => ({ MessagingUnreadBadge: () => null }))
vi.mock('@/features/notifications/components/notification-bell', () => ({ NotificationBell: () => <button type="button">Notifications</button> }))
vi.mock('./active-nav-link', () => ({
  ActiveNavLink: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href} {...props}>{children}</a>,
}))

import { AppHeader } from './app-header'
import { MobileAppHeader } from './mobile-app-header'

afterEach(() => cleanup())

describe('Settings navigation', () => {
  it('offers Settings, Profile and Sign out from the desktop account menu for every signed-in user', () => {
    render(<AppHeader unreadCount={0} messagingUnreadCount={0} viewer={{ name: 'Aditya Pratap Singh' }} />)

    const trigger = screen.getByRole('button', { name: 'Account menu' })
    // The profile page's initials rule (owner, 19 Dec): the first two words, as the profile page shows them.
    expect(trigger).toHaveTextContent('AP')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    fireEvent.click(trigger)

    expect(screen.getByRole('menuitem', { name: /Profile/ })).toHaveAttribute('href', '/profile')
    expect(screen.getByRole('menuitem', { name: /Settings/ })).toHaveAttribute('href', '/settings')
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument()
  })

  it('names each account menu item by its label and keeps the description as its description (Round H, H8)', () => {
    render(<AppHeader unreadCount={0} messagingUnreadCount={0} viewer={{ name: 'Placeholder Member' }} canAccessAdmin />)
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }))

    expect(screen.getByRole('menuitem', { name: 'Profile' })).toHaveAccessibleDescription('View and edit your Maritime Passport')
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toHaveAccessibleDescription('Account, privacy, activity and data')
    expect(screen.getByRole('menuitem', { name: 'Admin' })).toHaveAccessibleDescription('Platform administration')
    expect(screen.getByRole('menuitem', { name: 'Organizations' })).toHaveAttribute('href', '/organizations')
  })

  it('offers Settings, Help, Plans & billing and Sign out from the phone side drawer for every signed-in user', () => {
    render(<MobileAppHeader />)

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const drawer = screen.getByRole('dialog')

    expect(within(drawer).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings')
    expect(within(drawer).getByRole('link', { name: 'Help' })).toHaveAttribute('href', '/help')
    expect(within(drawer).getByRole('link', { name: 'Plans & billing' })).toHaveAttribute('href', '/settings/billing')
    expect(within(drawer).getByRole('button', { name: 'Sign out' })).toHaveAttribute('type', 'submit')
  })
})
