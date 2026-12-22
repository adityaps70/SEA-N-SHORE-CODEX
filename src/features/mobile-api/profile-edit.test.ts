import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import type { ProfilePortfolio } from '@/features/profiles/profile-portfolio-types'
import type { OwnProfile } from '@/features/profiles/types'
import { createMobileProfileEdit, type MobileProfileEditDependencies } from './profile-edit'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const experienceId = '00000000-0000-4000-8000-0000000000e1'
const credentialId = '00000000-0000-4000-8000-0000000000c1'
const photoKey = `profiles/${viewer.id}/avatar-00000000-0000-4000-8000-0000000000f1.jpg`
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46])

const profile = {
  id: viewer.id, slug: 'aditya', fullName: 'Aditya', headline: 'Second Officer', summary: 'Twelve years at sea on tankers.',
  avatarUrl: 'https://cdn.example/a.webp', persona: 'seafarer', profileType: 'seafarer',
} as unknown as OwnProfile

const portfolio: ProfilePortfolio = {
  experiences: [{
    id: experienceId, profileId: viewer.id, track: 'sea_service', title: 'Second Officer', organization: 'Ocean Lines', vessel: 'MT Example',
    vesselType: 'Oil tanker', location: null, startedOn: '2024-01-01', endedOn: null, isCurrent: true, description: null,
    cargoExperience: [], engineExperience: [], tradingAreas: [], sortOrder: 0,
  }],
  credentials: [{
    id: credentialId, profileId: viewer.id, name: 'CoC Class II', issuer: 'DG Shipping', credentialNumber: 'X1', issuedOn: '2022-05-01',
    expiresOn: '2027-05-01', noExpiry: false, verificationState: 'self_reported', sortOrder: 0,
  }],
}

const allow: AutomatedModerationAssessment = { decision: 'allow' } as AutomatedModerationAssessment

function setup(overrides: Partial<MobileProfileEditDependencies> = {}) {
  const deps: MobileProfileEditDependencies = {
    ownProfile: vi.fn(async () => profile),
    portfolio: vi.fn(async () => portfolio),
    updateHeadline: vi.fn(async () => true),
    updateSummary: vi.fn(async () => true),
    assess: vi.fn(() => allow),
    flag: vi.fn(async () => undefined),
    refreshSuggestions: vi.fn(async () => undefined),
    experiences: { create: vi.fn(async () => ({})), update: vi.fn(async () => true), remove: vi.fn(async () => true) },
    credentials: { create: vi.fn(async () => ({})), update: vi.fn(async () => true), remove: vi.fn(async () => true) },
    photo: {
      newKey: vi.fn(() => photoKey),
      uploadUrl: vi.fn(async () => 'https://uploads.example/put'),
      head: vi.fn(async () => ({ contentType: 'image/jpeg', contentLength: 200_000 })),
      readPrefix: vi.fn(async () => JPEG),
      prepareForCdn: vi.fn(async () => undefined),
      replace: vi.fn(async () => `profiles/${viewer.id}/avatar-old.jpg`),
      remove: vi.fn(async () => undefined),
    },
    ...overrides,
  }
  return { edit: createMobileProfileEdit(deps), deps }
}

const post = (body: unknown) => new Request('https://example.test/api/mobile/v1/profile', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

describe('mobile edit profile: reading', () => {
  it('gives the edit screens the headline, about, photo, experience and certificates', async () => {
    const { edit } = setup()
    const body = await (await edit.get(viewer)).json()
    expect(body.profile).toMatchObject({
      headline: 'Second Officer', summary: 'Twelve years at sea on tankers.', avatarUrl: 'https://cdn.example/a.webp', canAddSeaService: true,
      experiences: [{ id: experienceId, track: 'sea_service', title: 'Second Officer', vessel: 'MT Example', isCurrent: true }],
      credentials: [{ id: credentialId, name: 'CoC Class II', issuer: 'DG Shipping', verificationState: 'self_reported' }],
    })
    expect(body.profile.experiences[0]).not.toHaveProperty('profileId')
  })

  it('asks a member without a profile to finish it first', async () => {
    const { edit } = setup({ ownProfile: vi.fn(async () => null) })
    expect((await edit.get(viewer)).status).toBe(403)
    expect((await edit.change(viewer, post({ action: 'headline', headline: 'Chief Officer' }))).status).toBe(403)
  })
})

describe('mobile edit profile: headline and about', () => {
  it('saves them with the website’s rules, flags “review” text, and answers with the profile', async () => {
    const review = { decision: 'review', reason: 'contact' } as unknown as AutomatedModerationAssessment
    const { edit, deps } = setup({ assess: vi.fn(() => review) })
    const response = await edit.change(viewer, post({ action: 'headline', headline: '  Chief Officer  ' }))
    expect(response.status).toBe(200)
    expect(deps.updateHeadline).toHaveBeenCalledWith(viewer.id, 'Chief Officer')
    expect(deps.flag).toHaveBeenCalledWith(viewer.id, review)
    expect((await response.json()).profile.headline).toBe('Second Officer')
    expect((await edit.change(viewer, post({ action: 'about', summary: 'Twenty years at sea, now ashore in Mumbai.' }))).status).toBe(200)
    expect(deps.updateSummary).toHaveBeenCalledWith(viewer.id, 'Twenty years at sea, now ashore in Mumbai.')
  })

  it('refuses short, link-only or blocked text with the website’s words', async () => {
    const { edit, deps } = setup()
    const short = await edit.change(viewer, post({ action: 'headline', headline: 'CO' }))
    expect(await short.json()).toEqual({ error: { code: 'invalid_request', message: 'Add a professional headline.', fields: { headline: ['Add a professional headline.'] } } })
    expect((await (await edit.change(viewer, post({ action: 'about', summary: 'Too short' }))).json()).error.message).toBe('Write at least 20 characters.')
    vi.mocked(deps.assess).mockReturnValueOnce({ decision: 'block' } as AutomatedModerationAssessment)
    const blocked = await edit.change(viewer, post({ action: 'headline', headline: 'Something unsafe' }))
    expect(blocked.status).toBe(400)
    expect((await blocked.json()).error.code).toBe('content_blocked')
    expect(deps.updateHeadline).not.toHaveBeenCalled()
    expect(deps.updateSummary).not.toHaveBeenCalled()
  })

  it('refuses unknown actions and extra fields', async () => {
    const { edit } = setup()
    for (const body of [{ action: 'rename', fullName: 'X' }, { action: 'headline', headline: 'Chief Officer', slug: 'x' }, { headline: 'Chief Officer' }]) {
      expect((await edit.change(viewer, post(body))).status).toBe(400)
    }
  })
})

describe('mobile edit profile: photo', () => {
  it('gives an upload link only for a JPG, PNG or WebP up to 5 MB', async () => {
    const { edit, deps } = setup()
    const ok = await edit.photoUpload(viewer, post({ mimeType: 'image/jpeg', size: 200_000 }))
    expect(await ok.json()).toEqual({ upload: { uploadUrl: 'https://uploads.example/put', storagePath: photoKey, maxBytes: 5 * 1024 * 1024 } })
    expect(deps.photo.uploadUrl).toHaveBeenCalledWith(photoKey, 'image/jpeg', 200_000)
    expect((await (await edit.photoUpload(viewer, post({ mimeType: 'image/gif', size: 10 }))).json()).error.message).toBe('Please upload a JPG, PNG or WebP image.')
    expect((await (await edit.photoUpload(viewer, post({ mimeType: 'image/png', size: 6 * 1024 * 1024 }))).json()).error.message).toBe('Image must be 5 MB or smaller.')
  })

  it('sets an uploaded photo once its bytes check out, and removes the old one', async () => {
    const { edit, deps } = setup()
    expect((await edit.change(viewer, post({ action: 'photo', storagePath: photoKey }))).status).toBe(200)
    expect(deps.photo.prepareForCdn).toHaveBeenCalledWith(photoKey, 'image/jpeg')
    expect(deps.photo.replace).toHaveBeenCalledWith(viewer.id, photoKey)
    expect(deps.photo.remove).toHaveBeenCalledWith(`profiles/${viewer.id}/avatar-old.jpg`)
  })

  it('refuses another member’s file, a fake image (removing it), and removes the photo on request', async () => {
    const { edit, deps } = setup()
    const other = photoKey.replace(viewer.id, '00000000-0000-4000-8000-000000000009')
    expect((await edit.change(viewer, post({ action: 'photo', storagePath: other }))).status).toBe(400)
    expect((await edit.change(viewer, post({ action: 'photo', storagePath: `profiles/${viewer.id}/cover-x.jpg` }))).status).toBe(400)
    vi.mocked(deps.photo.readPrefix).mockResolvedValueOnce(new TextEncoder().encode('<html>not an image</html>'))
    const fake = await edit.change(viewer, post({ action: 'photo', storagePath: photoKey }))
    expect((await fake.json()).error.message).toBe('This file is not a real JPG, PNG or WebP image. Choose another image.')
    expect(deps.photo.remove).toHaveBeenCalledWith(photoKey)
    expect(deps.photo.replace).not.toHaveBeenCalled()

    expect((await edit.change(viewer, post({ action: 'removePhoto' }))).status).toBe(200)
    expect(deps.photo.replace).toHaveBeenCalledWith(viewer.id, null)
  })
})

describe('mobile edit profile: experience and certificates', () => {
  const experience = { track: 'shore_role', title: 'Marine Superintendent', organization: 'Ocean Lines', startedOn: '2025-02-01', isCurrent: true, description: 'Fleet of eight tankers.' }
  const credential = { name: 'GMDSS GOC', issuer: 'DG Shipping', issuedOn: '2023-01-10', expiresOn: '2028-01-10', noExpiry: false }

  it('adds, edits and deletes experience under the website’s schema', async () => {
    const { edit, deps } = setup()
    expect((await edit.change(viewer, post({ action: 'addExperience', experience }))).status).toBe(200)
    expect(deps.experiences.create).toHaveBeenCalledWith(viewer.id, expect.objectContaining({ title: 'Marine Superintendent', endedOn: null, vessel: null }))
    expect((await edit.change(viewer, post({ action: 'updateExperience', id: experienceId, experience }))).status).toBe(200)
    expect(deps.experiences.update).toHaveBeenCalledWith(viewer.id, experienceId, expect.objectContaining({ organization: 'Ocean Lines' }))
    expect((await edit.change(viewer, post({ action: 'deleteExperience', id: experienceId }))).status).toBe(200)
    expect(deps.experiences.remove).toHaveBeenCalledWith(viewer.id, experienceId)

    const missingOrg = await edit.change(viewer, post({ action: 'addExperience', experience: { ...experience, organization: '' } }))
    expect((await missingOrg.json()).error.fields.organization).toEqual(['Add the organisation or company.'])
    vi.mocked(deps.experiences.remove).mockResolvedValueOnce(false)
    expect((await edit.change(viewer, post({ action: 'deleteExperience', id: experienceId }))).status).toBe(404)
  })

  it('keeps sea service to seafarers and cadets, except editing one already there', async () => {
    const shore = { ...profile, persona: 'shore_professional', profileType: 'shore_professional' } as unknown as OwnProfile
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => shore) })
    const sea = { ...experience, track: 'sea_service', organization: null, vessel: 'MT Example' }
    const refused = await edit.change(viewer, post({ action: 'addExperience', experience: sea }))
    expect((await refused.json()).error.fields.track).toEqual(['Sea service is for seafarer and cadet profiles. Choose the type that fits this role.'])
    expect((await edit.change(viewer, post({ action: 'updateExperience', id: experienceId, experience: sea }))).status).toBe(200)
    expect(deps.experiences.create).not.toHaveBeenCalled()
  })

  it('adds, edits and deletes certificates; no-expiry clears the expiry date', async () => {
    const { edit, deps } = setup()
    expect((await edit.change(viewer, post({ action: 'addCredential', credential: { ...credential, noExpiry: true } }))).status).toBe(200)
    expect(deps.credentials.create).toHaveBeenCalledWith(viewer.id, expect.objectContaining({ name: 'GMDSS GOC', expiresOn: null, noExpiry: true }))
    expect((await edit.change(viewer, post({ action: 'updateCredential', id: credentialId, credential }))).status).toBe(200)
    expect((await edit.change(viewer, post({ action: 'deleteCredential', id: credentialId }))).status).toBe(200)
    const backwards = await edit.change(viewer, post({ action: 'addCredential', credential: { ...credential, expiresOn: '2020-01-01' } }))
    expect((await backwards.json()).error.message).toBe('Expiry date cannot be before the issue date.')
    vi.mocked(deps.credentials.update).mockResolvedValueOnce(false)
    expect((await (await edit.change(viewer, post({ action: 'updateCredential', id: credentialId, credential }))).json()).error.message).toBe('That credential is no longer available.')
  })
})
