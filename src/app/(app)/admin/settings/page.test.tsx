import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ get: vi.fn(), getMemberNumbers: vi.fn() }))

// Round GP (Part C): a platform administrator.
vi.mock('@/features/admin/admin-access', () => ({ requireAdminAccess: async () => ({ kind: 'platform', user: { id: 'admin-1' } }) }))
vi.mock('@/features/site-settings/repository', () => ({ siteSettingsRepository: { get: mocks.get } }))
vi.mock('@/features/site-settings/queries', () => ({ getMemberNumbers: mocks.getMemberNumbers }))
vi.mock('@/features/site-settings/images', () => ({ signedAboutImageUrls: async () => ({ 'site/about/11111111-1111-4111-8111-111111111111.png': 'https://media.example.com/logo.png' }) }))
vi.mock('@/features/site-settings/admin-actions', () => ({
  saveGrievanceOfficerAction: vi.fn(),
  saveAboutPageAction: vi.fn(),
  saveSocialHandlesAction: vi.fn(),
  saveSignupProtectionAction: vi.fn(),
  saveOpportunitiesModeAction: vi.fn(),
  createSiteImageUploadAction: vi.fn(),
}))

import AdminSiteSettingsPage from './page'

const ABOUT = {
  founders: [],
  team: [],
  partners: [{ name: 'Placeholder Partner', logoPath: 'site/about/11111111-1111-4111-8111-111111111111.png', websiteUrl: null }],
  memberNumbers: { enabled: false, members: true, organizations: true, courses: true },
}

const SOCIALS = { instagram: 'placeholder.handle', linkedin: '', facebook: '', x: 'placeholder_x', youtube: '' }

const SIGNUP_PROTECTION = { blockedEmailDomains: ['duck.com', 'mailinator.com'], reservedWords: ['qa', 'sea n shore'], spikeThresholdPerHour: 50, linkedWindowHours: 6 }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.get.mockImplementation(async (key: string) => {
    if (key === 'about_page') return ABOUT
    if (key === 'social_handles') return SOCIALS
    if (key === 'signup_protection') return SIGNUP_PROTECTION
    if (key === 'opportunities') return { mode: 'off' }
    return { name: '', email: '', responseTime: '' }
  })
  mocks.getMemberNumbers.mockResolvedValue([{ key: 'members', value: 120, label: 'members' }])
})
afterEach(() => cleanup())

describe('Admin › Site settings (round H, H7)', () => {
  it('edits the Grievance Officer and the About page sections with labelled fields', async () => {
    render(await AdminSiteSettingsPage())
    expect(screen.getByRole('heading', { name: 'Grievance Officer (Contact page)' })).toBeVisible()
    for (const label of ['Name', 'Email address', 'Response time']) expect(screen.getAllByLabelText(label).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Save Grievance Officer' })).toBeEnabled()

    expect(screen.getByRole('heading', { name: 'Founders' })).toBeVisible()
    expect(screen.getAllByText('None yet. This section is hidden on the About page.')).toHaveLength(2)
    const partners = screen.getByRole('group', { name: 'Partners' })
    expect(within(partners).getByLabelText('Name')).toHaveValue('Placeholder Partner')
    expect(within(partners).getByLabelText('Logo')).toHaveAttribute('type', 'file')
    expect(within(partners).getByRole('button', { name: 'Remove Placeholder Partner' })).toBeEnabled()
    expect(screen.getByRole('checkbox', { name: /Show live member numbers/ })).not.toBeChecked()
    expect(screen.getByText(/currently 120/)).toBeInTheDocument()
  })

  it('edits the social handles shown on job share images (Round I, I1)', async () => {
    render(await AdminSiteSettingsPage())
    expect(screen.getByRole('heading', { name: 'Social handles (job share images)' })).toBeVisible()
    expect(screen.getByLabelText('Instagram')).toHaveValue('placeholder.handle')
    expect(screen.getByLabelText('X')).toHaveValue('placeholder_x')
    expect(screen.getByLabelText('LinkedIn')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Save social handles' })).toBeEnabled()
  })

  it('switches the Opportunities section: off, administrators only or on', async () => {
    render(await AdminSiteSettingsPage())
    expect(screen.getByRole('heading', { name: 'Opportunities section' })).toBeVisible()
    expect(screen.getByRole('radio', { name: /^Off/ })).toBeChecked()
    expect(screen.getByRole('radio', { name: /^Administrators only/ })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: /^On/ })).not.toBeChecked()
    expect(screen.getByRole('button', { name: 'Save Opportunities setting' })).toBeEnabled()
  })

  it('edits sign-up protection: one domain or word per line, the spike threshold and the linked window', async () => {
    render(await AdminSiteSettingsPage())
    expect(screen.getByRole('heading', { name: 'Sign-up protection' })).toBeVisible()
    expect(screen.getByLabelText('Blocked email domains')).toHaveValue('duck.com\nmailinator.com')
    expect(screen.getByLabelText('Reserved words')).toHaveValue('qa\nsea n shore')
    expect(screen.getByLabelText('Sign-up spike alert (accounts an hour)')).toHaveValue(50)
    expect(screen.getByLabelText('Linked accounts window (hours)')).toHaveValue(6)
    expect(screen.getByText(/privaterelay\.appleid\.com \(Sign in with Apple\) is never blocked/)).toBeVisible()
    expect(screen.getByText(/whole words only/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save sign-up protection' })).toBeEnabled()
  })

  it('refuses to show editable forms when the settings cannot be read', async () => {
    mocks.get.mockRejectedValue(new Error('relation does not exist'))
    render(await AdminSiteSettingsPage())
    expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded')
    expect(screen.queryByRole('button', { name: 'Save About page' })).not.toBeInTheDocument()
  })
})
