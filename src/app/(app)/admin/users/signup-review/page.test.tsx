import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ loadSignupReview: vi.fn(), get: vi.fn() }))

vi.mock('@/features/admin/admin-access', () => ({ requireAdminAccess: async () => ({ kind: 'platform', user: { id: 'admin-1' } }) }))
vi.mock('@/features/admin/signup-review', () => ({ SIGNUP_REVIEW_SCAN_LIMIT: 5000, loadSignupReview: mocks.loadSignupReview }))
vi.mock('@/features/site-settings/repository', () => ({ siteSettingsRepository: { get: mocks.get } }))

import AdminSignupReviewPage from './page'

const RULES = { blockedEmailDomains: ['duck.com'], reservedWords: ['qa'], spikeThresholdPerHour: 50, linkedWindowHours: 6 }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.get.mockResolvedValue(RULES)
  mocks.loadSignupReview.mockResolvedValue({
    scanned: 120,
    truncated: true,
    blockedEmail: [{ id: '11111111-1111-4111-8111-111111111111', fullName: 'Placeholder Relay', slug: 'placeholder-relay', isAdministrator: false }],
    reservedName: [],
  })
})
afterEach(() => cleanup())

describe('Admin › Users › Sign-up review (rule 8)', () => {
  it('shows a count per rule and links to each account, with the current rules', async () => {
    render(await AdminSignupReviewPage())
    expect(mocks.loadSignupReview).toHaveBeenCalledWith('admin-1', RULES)
    expect(screen.getByRole('heading', { name: 'Blocked email domain: 1 account' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Reserved word in the name or username: 0 accounts' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Placeholder Relay' })).toHaveAttribute('href', '/admin/users/11111111-1111-4111-8111-111111111111')
    expect(screen.getByText(/Only the newest 5,000 accounts were checked/)).toBeVisible()
    expect(screen.getByText('No names or usernames contain a reserved word.')).toBeVisible()
  })

  it('says so when the review cannot be loaded', async () => {
    mocks.get.mockRejectedValue(new Error('down'))
    render(await AdminSignupReviewPage())
    expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded')
  })
})
