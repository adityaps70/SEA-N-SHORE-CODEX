import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { JobListing } from '@/features/jobs/types'
import type { UserOrganizationMembershipSummary } from '@/features/organizations/repository'
import type { CompanyAccessRequestSummary, UserOrganizationState } from '@/features/organizations/types'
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
    listUserOrganizations: vi.fn(async (): Promise<UserOrganizationMembershipSummary[]> => []),
    listUserAccessRequests: vi.fn(async (): Promise<CompanyAccessRequestSummary[]> => []),
    getUserOrganizationState: vi.fn(async (): Promise<UserOrganizationState> => ({ kind: 'none' })),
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
      viewer: { roleLabel: null, pendingRequest: null },
    })
    expect(deps.listJobs).toHaveBeenCalledWith('company-1', 30)
    expect(deps.listUserAccessRequests).toHaveBeenCalledWith(viewer.id)
  })

  it('is missing for an unknown, closed or over-long slug', async () => {
    expect((await setup(null).organizations.organization(viewer, 'nope')).status).toBe(404)
    const closed = setup(workspace({ closure: { closedAt: '2026-12-01' } as OrganizationWorkspace['closure'] }))
    expect((await closed.organizations.organization(viewer, 'placeholder-shipping')).status).toBe(404)
    expect(closed.deps.listJobs).not.toHaveBeenCalled()
    expect((await setup().organizations.organization(viewer, 'x'.repeat(201))).status).toBe(404)
  })

  it('old builds: every field they read is unchanged; Part E2 only adds `viewer`', async () => {
    const body = await (await setup().organizations.organization(viewer, 'placeholder-shipping')).json() as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['jobs', 'organization', 'viewer'])
    expect(Object.keys(body.organization as object).sort()).toEqual([
      'about', 'coverUrl', 'fleet', 'followers', 'id', 'logoUrl', 'name', 'offices', 'size', 'slug', 'specialties', 'tagline',
      'type', 'unclaimed', 'verified', 'vesselTypes', 'website',
    ])
  })

  it('viewer: the member’s role here, "Owner" while their application for it is verified, and their waiting request', async () => {
    const member = setup()
    member.deps.listUserOrganizations.mockResolvedValue([{ id: 'company-1', slug: 'placeholder-shipping', name: 'P', verified: true, role: 'recruiter' }])
    expect((await (await member.organizations.organization(viewer, 'placeholder-shipping')).json()).viewer)
      .toEqual({ roleLabel: 'Recruiter / HR', pendingRequest: null })

    const applicant = setup()
    applicant.deps.getUserOrganizationState.mockResolvedValue({
      kind: 'application', applicationId: 'a-1', status: 'pending', submittedAt: 'x', updatedAt: 'x', adminReviewNote: null,
      company: { id: 'company-1', slug: 'placeholder-shipping', name: 'P', verified: false }, membership: null,
    })
    expect((await (await applicant.organizations.organization(viewer, 'placeholder-shipping')).json()).viewer.roleLabel).toBe('Owner')

    const requester = setup()
    const request = (overrides: Partial<CompanyAccessRequestSummary>) => ({
      id: 'r-1', status: 'pending', requestedRole: 'member', grantedRole: null, requestType: 'join_company', message: null,
      requestedAt: 'x', reviewedAt: null, reviewerNote: null, decidedVia: null, escalatedAt: null, escalationNote: null,
      company: { id: 'company-1', slug: 'placeholder-shipping', name: 'P', verified: true }, ...overrides,
    }) as CompanyAccessRequestSummary
    requester.deps.listUserAccessRequests.mockResolvedValue([
      request({ id: 'r-0', status: 'rejected' }),
      request({ id: 'r-other', company: { id: 'company-2', slug: 'other', name: 'O', verified: true } }),
      request({ id: 'r-1', requestedRole: 'analyst' }),
    ])
    expect((await (await requester.organizations.organization(viewer, 'placeholder-shipping')).json()).viewer)
      .toEqual({ roleLabel: null, pendingRequest: { id: 'r-1', requestedRole: 'analyst' } })
  })

  it('viewer is null when it cannot be read, and the page still answers', async () => {
    const { organizations, deps } = setup()
    deps.listUserAccessRequests.mockRejectedValue(new Error('db down'))
    const response = await organizations.organization(viewer, 'placeholder-shipping')
    expect(response.status).toBe(200)
    expect((await response.json()).viewer).toBeNull()
  })
})
