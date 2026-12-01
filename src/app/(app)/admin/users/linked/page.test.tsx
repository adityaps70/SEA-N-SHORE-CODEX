import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ listGroups: vi.fn(), get: vi.fn(), allowed: true }))

vi.mock('@/features/admin/admin-access', () => ({
  requireAdminAccess: async () => {
    if (!mocks.allowed) (await import('next/navigation')).notFound()
    return { kind: 'platform', user: { id: 'admin-1' } }
  },
}))
vi.mock('@/features/admin/linked-accounts', () => ({
  LINKED_ACCOUNTS_LOOKBACK_DAYS: 30,
  LINKED_ACCOUNTS_MAX_GROUPS: 100,
  linkedAccountsRepository: { listGroups: mocks.listGroups },
}))
vi.mock('@/features/site-settings/repository', () => ({ siteSettingsRepository: { get: mocks.get } }))
vi.mock('@/features/admin/bulk-suspend-actions', () => ({ bulkSuspendAccountsAction: vi.fn() }))

import AdminLinkedAccountsPage from './page'

const MEMBER = '11111111-1111-4111-8111-111111111111'
const ADMIN = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.allowed = true
  mocks.get.mockResolvedValue({ blockedEmailDomains: [], reservedWords: [], spikeThresholdPerHour: 50, linkedWindowHours: 4 })
  mocks.listGroups.mockResolvedValue([{
    label: 'a1b2c3',
    size: 2,
    newestCreatedAt: '2026-11-30T11:00:00.000Z',
    accounts: [
      { id: MEMBER, fullName: 'Placeholder Member', slug: 'placeholder-member', status: 'active', isAdministrator: false, createdAt: '2026-11-30T10:00:00.000Z' },
      { id: ADMIN, fullName: 'Placeholder Admin', slug: null, status: 'active', isAdministrator: true, createdAt: '2026-11-30T11:00:00.000Z' },
    ],
  }])
})
afterEach(() => cleanup())

describe('Admin › Users › Possibly linked accounts (rules 6 and 7)', () => {
  it('lists groups with an opaque label and links to each account, using the configured window', async () => {
    render(await AdminLinkedAccountsPage())
    expect(mocks.listGroups).toHaveBeenCalledWith('admin-1', { windowHours: 4 })
    expect(screen.getByRole('heading', { name: 'Possibly linked accounts' })).toBeVisible()
    expect(screen.getByText(/within 4 hours of each other/)).toBeVisible()
    expect(screen.getByText('Group a1b2c3')).toBeVisible()
    expect(screen.getByText('2 accounts')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Placeholder Member' })).toHaveAttribute('href', `/admin/users/${MEMBER}`)
  })

  it('suspends only selected, non-administrator accounts, with a reason', async () => {
    render(await AdminLinkedAccountsPage())
    const button = screen.getByRole('button', { name: 'Suspend selected (0)' })
    expect(button).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'Select Placeholder Admin' })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Placeholder Member' }))
    expect(screen.getByRole('button', { name: 'Suspend selected (1)' })).toBeEnabled()
    expect(screen.getByLabelText('Reason (goes into the audit log)')).toBeRequired()
  })

  it('says when there is nothing to review, and is hidden from anyone but platform administrators', async () => {
    mocks.listGroups.mockResolvedValue([])
    render(await AdminLinkedAccountsPage())
    expect(screen.getByText('No possibly linked accounts.')).toBeVisible()
    mocks.allowed = false
    await expect(AdminLinkedAccountsPage()).rejects.toThrow()
  })
})
