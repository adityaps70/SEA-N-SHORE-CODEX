import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Organization closure (0116): once an organization is closed the access gate grants nothing for it, so every
 * workspace action is refused; the member is told the organization was closed, and nothing is written.
 */
const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  requireCapability: vi.fn(),
  getById: vi.fn(),
  updateBranding: vi.fn(),
  updateLogoPath: vi.fn(),
  updateCoverPath: vi.fn(),
  updateMemberRole: vi.fn(),
  removeMember: vi.fn(),
  createMediaUploadUrl: vi.fn(),
  headMediaObject: vi.fn(),
  deleteMediaObject: vi.fn(),
  revalidatePath: vi.fn(),
  clearOrganizationPublicPage: vi.fn(async () => undefined),
}))
vi.mock('./public-page-refresh', () => ({ clearOrganizationPublicPage: mocks.clearOrganizationPublicPage }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/access/server', () => ({ requireCapability: mocks.requireCapability }))
vi.mock('@/lib/uploads/verify-stored-upload', () => ({ verifyStoredUploadSignature: vi.fn(async () => 'match') }))
vi.mock('@/lib/aws/storage', () => ({ createMediaUploadUrl: mocks.createMediaUploadUrl, headMediaObject: mocks.headMediaObject, deleteMediaObject: mocks.deleteMediaObject }))
vi.mock('./workspace-repository', () => ({
  organizationWorkspaceRepository: {
    getById: mocks.getById,
    updateBranding: mocks.updateBranding,
    updateLogoPath: mocks.updateLogoPath,
    updateCoverPath: mocks.updateCoverPath,
    updateMemberRole: mocks.updateMemberRole,
    removeMember: mocks.removeMember,
  },
}))

import { ORGANIZATION_CLOSED_MESSAGE } from './organization-closure'
import {
  completeOrganizationMediaUploadAction,
  removeOrganizationMember,
  requestOrganizationMediaUploadAction,
  updateOrganizationBranding,
  updateOrganizationMemberRole,
} from './workspace-actions'

const companyId = '22222222-2222-4222-8222-222222222222'
const memberId = '33333333-3333-4333-8333-333333333333'
const closedWorkspace = {
  id: companyId,
  slug: 'placeholder-closed',
  organizationType: 'ship_manager',
  logoPath: null,
  coverPath: null,
  closure: { closedAt: '2026-12-03T06:00:00.000Z', reason: 'Placeholder reason' },
}

function brandingForm() {
  const data = new FormData()
  data.set('companyId', companyId)
  data.set('website', 'https://placeholder.example')
  data.set('description', 'Placeholder description')
  data.set('officeLocations', 'Placeholder Port')
  return data
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: 'user-1' })
  mocks.getById.mockResolvedValue(closedWorkspace)
})

describe('workspace actions on a closed organization', () => {
  describe('the access gate refuses (closed memberships grant nothing)', () => {
    beforeEach(() => {
      mocks.requireCapability.mockRejectedValue(new Error('capability_required'))
    })

    it('refuses page details with the closed message', async () => {
      await expect(updateOrganizationBranding({}, brandingForm())).resolves.toEqual({ error: ORGANIZATION_CLOSED_MESSAGE })
      expect(mocks.updateBranding).not.toHaveBeenCalled()
    })

    it('refuses team changes with the closed message', async () => {
      await expect(updateOrganizationMemberRole({ companyId, memberId, role: 'member' } as never)).resolves.toEqual({ ok: false, error: ORGANIZATION_CLOSED_MESSAGE })
      await expect(removeOrganizationMember({ companyId, memberId })).resolves.toEqual({ ok: false, error: ORGANIZATION_CLOSED_MESSAGE })
      expect(mocks.updateMemberRole).not.toHaveBeenCalled()
      expect(mocks.removeMember).not.toHaveBeenCalled()
    })

    it('refuses logo and cover uploads with the closed message', async () => {
      await expect(requestOrganizationMediaUploadAction({ companyId, kind: 'logo', contentType: 'image/webp', size: 1234 })).resolves.toEqual({ error: ORGANIZATION_CLOSED_MESSAGE })
      expect(mocks.createMediaUploadUrl).not.toHaveBeenCalled()
    })

    it('keeps the usual message for an open organization', async () => {
      mocks.getById.mockResolvedValue({ ...closedWorkspace, closure: null })
      await expect(updateOrganizationBranding({}, brandingForm())).resolves.toEqual({ error: 'Organization Pro branding access is required to edit this workspace.' })
    })
  })

  describe('closed between the gate and the write', () => {
    beforeEach(() => {
      mocks.requireCapability.mockResolvedValue(undefined)
    })

    it('still refuses every write', async () => {
      await expect(updateOrganizationBranding({}, brandingForm())).resolves.toEqual({ error: ORGANIZATION_CLOSED_MESSAGE })
      await expect(removeOrganizationMember({ companyId, memberId })).resolves.toEqual({ ok: false, error: ORGANIZATION_CLOSED_MESSAGE })
      await expect(completeOrganizationMediaUploadAction({ companyId, kind: 'cover', key: `organizations/${companyId}/cover-x.webp` })).resolves.toEqual({ error: ORGANIZATION_CLOSED_MESSAGE })
      expect(mocks.updateBranding).not.toHaveBeenCalled()
      expect(mocks.removeMember).not.toHaveBeenCalled()
      expect(mocks.updateCoverPath).not.toHaveBeenCalled()
    })
  })
})
