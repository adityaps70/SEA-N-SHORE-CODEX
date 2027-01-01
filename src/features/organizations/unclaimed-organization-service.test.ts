import { describe, expect, it, vi } from 'vitest'
import { UnclaimedOrganizationError } from './unclaimed-organization-repository'
import { createUnclaimedOrganizationFor } from './unclaimed-organization-service'

const USER = '00000000-0000-4000-8000-000000000001'
const organization = { id: '00000000-0000-4000-8000-0000000000a1', slug: 'example-shipping-abc123', name: 'Example Shipping', logoUrl: null, verified: false, unclaimed: true }
const input = { name: '  Example   Shipping ', organizationType: 'ship_manager', location: 'Kochi, India', website: 'example.test', country: 'in' }

function repository(create: (userId: string, data: unknown) => Promise<typeof organization> = async () => organization) {
  return { createUnclaimedOrganization: vi.fn(create) }
}

describe('createUnclaimedOrganizationFor (the website’s "Add your organization", for a member the caller identified)', () => {
  it('checks the form with the website’s schema and adds the page for that member', async () => {
    const repo = repository()
    await expect(createUnclaimedOrganizationFor(USER, input, repo)).resolves.toEqual({ ok: true, organization })
    expect(repo.createUnclaimedOrganization).toHaveBeenCalledWith(USER, {
      name: 'Example Shipping', organizationType: 'ship_manager', location: 'Kochi, India', website: 'https://example.test', country: 'IN',
    })
  })

  it('answers field errors before any write', async () => {
    const repo = repository()
    const result = await createUnclaimedOrganizationFor(USER, { name: 'x', organizationType: 'nope', location: '', website: 'not a site', country: '' }, repo)
    expect(result).toMatchObject({
      ok: false, reason: 'invalid', error: 'Please correct the highlighted information and try again.',
      fieldErrors: {
        name: ['Enter the organization name using at least 2 characters.'], organizationType: ['Choose the type or industry that fits best.'],
        location: ['Enter the city and country, for example Mumbai, India.'], website: ['Enter the website address, for example company.com.'],
        country: expect.arrayContaining(['Choose the country.']),
      },
    })
    expect(repo.createUnclaimedOrganization).not.toHaveBeenCalled()
  })

  it('tells a duplicate (with the page to choose), one in review, the daily limit and a failure apart', async () => {
    const existing = { id: 'other', slug: 'example-lines', name: 'Example Lines', logoUrl: null, verified: true, unclaimed: false }
    const duplicate = await createUnclaimedOrganizationFor(USER, input, repository(async () => { throw new UnclaimedOrganizationError('organization_duplicate_name', existing) }))
    expect(duplicate).toEqual({
      ok: false, reason: 'duplicate_name', error: 'Example Lines is already on Sea N Shore. Choose it instead of adding it again.',
      fieldErrors: { name: ['Example Lines is already on Sea N Shore. Choose it instead of adding it again.'] }, existing,
    })
    await expect(createUnclaimedOrganizationFor(USER, input, repository(async () => { throw new UnclaimedOrganizationError('organization_duplicate_in_review') })))
      .resolves.toEqual({ ok: false, reason: 'in_review', error: 'An organization with this name is already waiting for Sea N Shore review. Type the name without choosing from the list for now.' })
    await expect(createUnclaimedOrganizationFor(USER, input, repository(async () => { throw new UnclaimedOrganizationError('unclaimed_organization_rate_limited') })))
      .resolves.toEqual({ ok: false, reason: 'daily_limit', error: 'You can add up to 5 organizations a day. Try again tomorrow, or type the name without choosing from the list.' })
    await expect(createUnclaimedOrganizationFor(USER, input, repository(async () => { throw new Error('timeout') })))
      .resolves.toEqual({ ok: false, reason: 'failed', error: 'We could not add this organization. Check your connection and try again.' })
    await expect(createUnclaimedOrganizationFor(USER, input, repository(async () => { throw new UnclaimedOrganizationError('unclaimed_organization_create_failed') })))
      .resolves.toMatchObject({ ok: false, reason: 'failed' })
  })
})
