import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { JobListing } from '@/features/jobs/types'
import type { OrganizationWorkspace } from '@/features/organizations/workspace-repository'
import { createMobileOrganizations } from './organizations'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }

function workspace(overrides: Partial<OrganizationWorkspace> = {}): OrganizationWorkspace {
  return {
    id: 'company-1', slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoPath: 'companies/c1/logo.webp',
    companyType: 'Ship manager', organizationType: 'ship_manager' as OrganizationWorkspace['organizationType'],
    details: {} as OrganizationWorkspace['details'], website: 'https://placeholder.example', description: 'Line one.\nLine two.',
    fleetSummary: '  ', vesselTypes: ['Bulk carrier'], officeLocations: ['Mumbai'], verified: true, coverPath: null,
    tagline: null, companySize: '51-200', specialties: ['Crewing'], ...overrides,
  }
}

function setup(found: OrganizationWorkspace | null = workspace()) {
  const deps = {
    getBySlug: vi.fn(async () => found),
    countFollowers: vi.fn(async () => 42),
    listJobs: vi.fn(async () => [{ id: 'job-1' }] as unknown as JobListing[]),
    sign: vi.fn(async (path: string) => `/m/i/${path}?sig=1`),
    siteOrigin: () => 'https://seanshore.net',
  }
  return { deps, organizations: createMobileOrganizations(deps) }
}

vi.mock('./jobs', () => ({ toMobileJobSummary: (job: { id: string }) => ({ id: job.id }) }))

describe('GET /api/mobile/v1/organizations/:slug', () => {
  it('returns the page’s header, About and open jobs, with signed logo and no cover when there is none', async () => {
    const { organizations, deps } = setup()
    const response = await organizations.organization(viewer, 'placeholder-shipping')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      organization: {
        id: 'company-1', slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoUrl: '/m/i/companies/c1/logo.webp?sig=1',
        coverUrl: null, verified: true, unclaimed: false, type: 'Ship manager', tagline: 'Line one.', about: 'Line one.\nLine two.',
        website: 'https://placeholder.example', size: '51–200 employees', offices: ['Mumbai'], specialties: ['Crewing'],
        vesselTypes: ['Bulk carrier'], fleet: null, followers: 42,
      },
      jobs: [{ id: 'job-1' }],
    })
    expect(deps.listJobs).toHaveBeenCalledWith('company-1', 30)
  })

  it('is missing for an unknown, closed or over-long slug', async () => {
    expect((await setup(null).organizations.organization(viewer, 'nope')).status).toBe(404)
    const closed = setup(workspace({ closure: { closedAt: '2026-12-01' } as OrganizationWorkspace['closure'] }))
    expect((await closed.organizations.organization(viewer, 'placeholder-shipping')).status).toBe(404)
    expect(closed.deps.listJobs).not.toHaveBeenCalled()
    expect((await setup().organizations.organization(viewer, 'x'.repeat(201))).status).toBe(404)
  })
})
