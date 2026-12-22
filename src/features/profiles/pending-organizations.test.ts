import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getUserOrganizationState: vi.fn(), listUserAccessRequests: vi.fn() }))

vi.mock('@/features/organizations/repository', () => ({
  organizationRepository: { getUserOrganizationState: mocks.getUserOrganizationState, listUserAccessRequests: mocks.listUserAccessRequests },
}))
vi.mock('./aws-queries', () => ({}))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: vi.fn() }))

import { getPendingProfileOrganizations } from './queries'

const MEMBER = '11111111-1111-4111-8111-111111111111'
const company = (id: string, name: string) => ({ id, name, slug: name.toLowerCase().replaceAll(' ', '-'), verified: false })
const request = (status: string, id: string, name: string) => ({ id: `r-${id}`, status, company: company(id, name) })

describe('pending organizations on the own profile', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getUserOrganizationState.mockResolvedValue({ kind: 'none' })
    mocks.listUserAccessRequests.mockResolvedValue([])
  })

  it('lists a registration Sea N Shore is reviewing and pending join requests, not decided ones', async () => {
    mocks.getUserOrganizationState.mockResolvedValue({ kind: 'application', status: 'pending', company: company('c1', 'Quayside Training') })
    mocks.listUserAccessRequests.mockResolvedValue([
      request('pending', 'c2', 'Tide Line Shipping'),
      request('rejected', 'c3', 'Harbour Works'),
      request('approved', 'c4', 'Blue Berth'),
    ])

    await expect(getPendingProfileOrganizations(MEMBER)).resolves.toEqual([
      { id: 'c1', name: 'Quayside Training', slug: 'quayside-training', kind: 'application' },
      { id: 'c2', name: 'Tide Line Shipping', slug: 'tide-line-shipping', kind: 'request' },
    ])
  })

  it('ignores an approved or returned registration', async () => {
    mocks.getUserOrganizationState.mockResolvedValue({ kind: 'application', status: 'approved', company: company('c1', 'Quayside Training') })
    await expect(getPendingProfileOrganizations(MEMBER)).resolves.toEqual([])
    mocks.getUserOrganizationState.mockResolvedValue({ kind: 'application', status: 'changes_requested', company: company('c1', 'Quayside Training') })
    await expect(getPendingProfileOrganizations(MEMBER)).resolves.toEqual([])
  })

  it('is empty when the lookups fail', async () => {
    mocks.listUserAccessRequests.mockRejectedValue(new Error('database unavailable'))
    await expect(getPendingProfileOrganizations(MEMBER)).resolves.toEqual([])
  })
})
