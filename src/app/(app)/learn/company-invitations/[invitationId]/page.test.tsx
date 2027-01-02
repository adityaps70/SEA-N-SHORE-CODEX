import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The invitation page shows the sharing terms of the version it will record (owner review of the private training
 * release, 2 Jan 2027): v1 while the organization's private training is off or past its end date, v2 only while it is
 * open, and sends that same version with the answer. Placeholder data only.
 */
const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(async () => ({ id: '00000000-0000-4000-8000-0000000000a1' })),
  invitationForMember: vi.fn(),
}))

vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/learning/company-training/crew-repository', () => ({ crewRepository: { invitationForMember: mocks.invitationForMember } }))
vi.mock('@/components/navigation/mobile-page-bar', () => ({ MobilePageBar: () => null }))
vi.mock('@/features/organizations/components/organization-logo', () => ({ OrganizationLogo: () => null }))
vi.mock('@/features/learning/company-training/components/training-controls', () => ({
  InvitationResponse: ({ consentVersion, children }: { consentVersion: string; children?: ReactNode }) => (
    <div data-testid="answer" data-consent-version={consentVersion}>{children}</div>
  ),
}))

import CompanyInvitationPage from './page'

const ID = '11111111-1111-4111-8111-111111111111'
const found = (consentVersion: 'company-training-v1' | 'company-training-v2') => ({
  invitation: { id: ID, companyId: '22222222-2222-4222-8222-222222222222', companyName: 'Placeholder Shipping', companySlug: 'placeholder-shipping', companyLogoPath: null, inviterName: null, expiresAt: '2027-02-01T00:00:00.000Z' },
  status: 'pending' as const,
  open: true,
  consentVersion,
  tags: { vessel: null, rank: null },
})

async function renderPage() {
  render(await CompanyInvitationPage({ params: Promise.resolve({ invitationId: ID }) }))
}

describe('crew training invitation page: consent version', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => cleanup())

  it('private training off: shows the v1 terms word for word and sends v1 with the answer', async () => {
    mocks.invitationForMember.mockResolvedValue(found('company-training-v1'))
    await renderPage()
    expect(screen.getByTestId('answer').getAttribute('data-consent-version')).toBe('company-training-v1')
    expect(screen.getByText('Your progress and completion in those courses')).toBeTruthy()
    expect(screen.getByText('Placeholder Shipping will see your progress and certificates for the courses it assigns you, and nothing else. You can stop sharing at any time from My Learning.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/quiz score|for its own staff|due dates/)
  })

  it('private training open: shows the v2 terms and sends v2 with the answer', async () => {
    mocks.invitationForMember.mockResolvedValue(found('company-training-v2'))
    await renderPage()
    expect(screen.getByTestId('answer').getAttribute('data-consent-version')).toBe('company-training-v2')
    expect(screen.getByText('Your progress, completion and best quiz score in those courses')).toBeTruthy()
    expect(document.body.textContent).toContain('publishes for its own staff')
  })
})
