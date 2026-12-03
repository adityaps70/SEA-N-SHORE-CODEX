import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Organization closure (owner, 3 Dec; migration 0116): Admin › Organizations › Close organization. The action needs a
 * signed-in platform administrator with a fresh MFA step-up, a reason and the confirmation tick; the repository then
 * re-checks the role, refuses a live Cashfree subscription and writes the audit row (organization-closure
 * integration test). Placeholder data only.
 */
const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  adminActionMfaMissing: vi.fn(),
  closeOrganization: vi.fn(),
  reopenOrganization: vi.fn(),
  revalidatePath: vi.fn(),
  clearOrganizationPublicPage: vi.fn(async () => undefined),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/admin/mfa-gate', () => ({ adminActionMfaMissing: mocks.adminActionMfaMissing, ADMIN_MFA_REQUIRED_MESSAGE: 'Placeholder MFA message' }))
vi.mock('@/features/admin/repository', () => ({
  adminRepository: { closeOrganization: mocks.closeOrganization, reopenOrganization: mocks.reopenOrganization },
}))
vi.mock('@/features/organizations/public-page-refresh', () => ({ clearOrganizationPublicPage: mocks.clearOrganizationPublicPage }))

import { ORGANIZATION_LIVE_SUBSCRIPTION_MESSAGE } from '@/features/organizations/organization-closure'
import { closeOrganizationAction, reopenOrganizationAction } from './organization-closure-actions'

const companyId = '22222222-2222-4222-8222-222222222222'
const idle = { status: 'idle' as const, revision: 0 }

function form(entries: Record<string, string> = {}) {
  const data = new FormData()
  data.set('companyId', companyId)
  data.set('reason', 'Placeholder test organization')
  data.set('confirm', 'yes')
  for (const [key, value] of Object.entries(entries)) data.set(key, value)
  return data
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: 'admin-1' })
  mocks.adminActionMfaMissing.mockResolvedValue(false)
  mocks.closeOrganization.mockResolvedValue({ slug: 'placeholder-org' })
  mocks.reopenOrganization.mockResolvedValue({ slug: 'placeholder-org' })
})

describe('closeOrganizationAction', () => {
  it('closes with the trimmed reason, then refreshes the admin and public pages', async () => {
    const result = await closeOrganizationAction(idle, form({ reason: '  Placeholder test organization  ' }))
    expect(result).toEqual({ status: 'saved', message: 'Organization closed.', revision: 1 })
    expect(mocks.closeOrganization).toHaveBeenCalledWith('admin-1', companyId, 'Placeholder test organization')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/organizations')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/organizations')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/organizations/placeholder-org')
    expect(mocks.clearOrganizationPublicPage).toHaveBeenCalledWith({ slug: 'placeholder-org' }, { immediate: true })
  })

  it('needs the admin MFA step-up before anything changes', async () => {
    mocks.adminActionMfaMissing.mockResolvedValue(true)
    const result = await closeOrganizationAction(idle, form())
    expect(mocks.adminActionMfaMissing).toHaveBeenCalledWith('admin-1')
    expect(result).toMatchObject({ status: 'error', message: 'Placeholder MFA message' })
    expect(mocks.closeOrganization).not.toHaveBeenCalled()
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it('needs a signed-in member', async () => {
    mocks.requireAwsUser.mockRejectedValue(new Error('unauthenticated'))
    const result = await closeOrganizationAction(idle, form())
    expect(result.status).toBe('error')
    expect(mocks.closeOrganization).not.toHaveBeenCalled()
  })

  it.each([
    ['no reason', { reason: '   ' }],
    ['a reason that is too long', { reason: 'x'.repeat(501) }],
    ['no confirmation tick', { confirm: '' }],
    ['a company id that is not a uuid', { companyId: 'not-a-uuid' }],
  ])('refuses %s without calling the repository', async (_case, entries) => {
    const result = await closeOrganizationAction(idle, form(entries))
    expect(result.status).toBe('error')
    expect(result.message).toBeTruthy()
    expect(mocks.closeOrganization).not.toHaveBeenCalled()
  })

  it('tells the administrator to turn off auto-renew while a Cashfree subscription is live', async () => {
    mocks.closeOrganization.mockRejectedValue(new Error('organization_live_subscription'))
    const result = await closeOrganizationAction(idle, form())
    expect(result).toMatchObject({ status: 'error', message: ORGANIZATION_LIVE_SUBSCRIPTION_MESSAGE })
    expect(ORGANIZATION_LIVE_SUBSCRIPTION_MESSAGE).toMatch(/auto-renew/)
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it.each([
    ['admin_forbidden', /administrators/],
    ['organization_not_found', /no longer exists/],
    ['organization_already_closed', /already closed/],
    ['something_else', /could not close/],
  ])('explains %s plainly', async (code, message) => {
    mocks.closeOrganization.mockRejectedValue(new Error(code))
    const result = await closeOrganizationAction(idle, form())
    expect(result.status).toBe('error')
    expect(result.message).toMatch(message)
  })
})

describe('reopenOrganizationAction', () => {
  it('reopens with a reason and the step-up', async () => {
    const result = await reopenOrganizationAction(idle, form({ reason: 'Placeholder reopen reason' }))
    expect(result).toEqual({ status: 'saved', message: 'Organization reopened.', revision: 1 })
    expect(mocks.reopenOrganization).toHaveBeenCalledWith('admin-1', companyId, 'Placeholder reopen reason')
    expect(mocks.clearOrganizationPublicPage).toHaveBeenCalledWith({ slug: 'placeholder-org' }, { immediate: true })
  })

  it('needs the admin MFA step-up', async () => {
    mocks.adminActionMfaMissing.mockResolvedValue(true)
    const result = await reopenOrganizationAction(idle, form())
    expect(result).toMatchObject({ status: 'error', message: 'Placeholder MFA message' })
    expect(mocks.reopenOrganization).not.toHaveBeenCalled()
  })

  it('refuses an organization that is not closed', async () => {
    mocks.reopenOrganization.mockRejectedValue(new Error('organization_not_closed'))
    const result = await reopenOrganizationAction(idle, form())
    expect(result).toMatchObject({ status: 'error', message: 'This organization is not closed.' })
  })
})
