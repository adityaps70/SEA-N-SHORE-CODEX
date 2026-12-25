import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { AutomatedModerationAssessment } from '@/features/moderation/automated'
import type { ProfilePortfolio } from '@/features/profiles/profile-portfolio-types'
import type { OwnProfile } from '@/features/profiles/types'
import { applyProfileRoleFields } from '@/features/roles/profile-role-input'
import { createMobileProfileEdit, type MobileProfileEditDependencies } from './profile-edit'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const experienceId = '00000000-0000-4000-8000-0000000000e1'
const credentialId = '00000000-0000-4000-8000-0000000000c1'
const photoKey = `profiles/${viewer.id}/avatar-00000000-0000-4000-8000-0000000000f1.jpg`
const coverKey = `profiles/${viewer.id}/cover-00000000-0000-4000-8000-0000000000f2.jpg`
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
    cover: {
      newKey: vi.fn(() => coverKey),
      replace: vi.fn(async () => `profiles/${viewer.id}/cover-old.jpg`),
    },
    sections: {
      identity: vi.fn(async () => ({ ok: true as const, saved: true })),
      about: vi.fn(async () => ({ ok: true as const, saved: true })),
      professional: vi.fn(async () => ({ ok: true as const, saved: true })),
      goals: vi.fn(async () => ({ ok: true as const, saved: true })),
    },
    organizationSearch: vi.fn(async (_profileId: string, query: string) => ({ ok: true as const, query, organizations: [] })),
    taxonomyOptions: vi.fn(() => ['Oil tanker', 'Bulk carrier']),
    roleOptions: vi.fn(async () => ({
      personas: [{ key: 'seafarer', label: 'Seafarer', picksRole: true }],
      departmentsByPersona: { seafarer: ['deck'] },
      departments: [{ key: 'deck', label: 'Deck', domain: 'sea', roles: [{ key: 'chief_officer', label: 'Chief Officer', other: false }] }],
      cadetStages: [{ key: 'pre_sea', label: 'Pre-sea Student' }],
      cadetCourses: [{ key: 'dns', label: 'DNS' }],
      otherRoleTextMax: 60,
    })),
    ensureRoleCatalog: vi.fn(async () => undefined),
    addOrganization: vi.fn(async () => ({
      ok: true as const,
      organization: { id: '00000000-0000-4000-8000-0000000000a1', slug: 'example-shipping-abc123', name: 'Example Shipping', logoUrl: null, verified: false, unclaimed: true },
    })),
    cvPdf: vi.fn(async () => new TextEncoder().encode('%PDF-1.7')),
    siteOrigin: () => 'https://seanshore.example',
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

/* Part B (parity plan): edit the whole profile. */

const organizationId = '00000000-0000-4000-8000-0000000000b1'
const fuller = {
  ...profile,
  typedFullName: 'Aditya', location: 'Mumbai', currentCompany: 'Ocean Lines', currentCompanyId: organizationId,
  currentOrganization: { id: organizationId, slug: 'ocean-lines', name: 'Ocean Lines', logoUrl: null, verified: true },
  rank: 'Second Officer', contactVisibility: 'members', roleDepartmentKey: 'deck', roleKey: 'second_officer', roleOtherText: null,
  coverUrl: 'https://cdn.example/c.webp', skills: ['Navigation', 'ECDIS'], currentVessel: 'MT Example', sailingExperienceYears: 12,
  vesselTypes: ['Oil tanker'], tradingAreas: ['Worldwide'], availableFrom: '2027-03-01', shoreCareerPreference: true,
  profileIntents: ['find_jobs'], specialization: null, institutionName: null, communityRelationship: null, identityRoot: 'professional',
} as unknown as OwnProfile

const formValues = (form: unknown) => Object.fromEntries(form as FormData)

describe('mobile edit profile (B): GET /profile adds the whole profile', () => {
  it('keeps every field older builds read exactly as before', async () => {
    const { edit } = setup({ ownProfile: vi.fn(async () => fuller) })
    const body = (await (await edit.get(viewer)).json()).profile
    expect({
      headline: body.headline, summary: body.summary, avatarUrl: body.avatarUrl, canAddSeaService: body.canAddSeaService,
      experiences: body.experiences, credentials: body.credentials,
    }).toEqual({
      headline: 'Second Officer', summary: 'Twelve years at sea on tankers.', avatarUrl: 'https://cdn.example/a.webp', canAddSeaService: true,
      experiences: [{
        id: experienceId, track: 'sea_service', title: 'Second Officer', organization: 'Ocean Lines', vessel: 'MT Example', vesselType: 'Oil tanker',
        location: null, startedOn: '2024-01-01', endedOn: null, isCurrent: true, description: null, cargoExperience: [], engineExperience: [], tradingAreas: [],
      }],
      credentials: [{
        id: credentialId, name: 'CoC Class II', issuer: 'DG Shipping', credentialNumber: 'X1', issuedOn: '2022-05-01', expiresOn: '2027-05-01',
        noExpiry: false, verificationState: 'self_reported',
      }],
    })
  })

  it('adds the cover, the header values, About, Maritime experience and goals', async () => {
    const { edit } = setup({ ownProfile: vi.fn(async () => fuller) })
    const body = (await (await edit.get(viewer)).json()).profile
    expect(body).toMatchObject({
      coverUrl: 'https://cdn.example/c.webp', fullName: 'Aditya', location: 'Mumbai', currentCompany: 'Ocean Lines',
      currentOrganization: { id: organizationId, slug: 'ocean-lines', name: 'Ocean Lines' }, rank: 'Second Officer', contactVisibility: 'members',
      persona: 'seafarer', roleDepartmentKey: 'deck', roleKey: 'second_officer', roleOtherText: null,
      skills: ['Navigation', 'ECDIS'], currentVessel: 'MT Example', sailingExperienceYears: 12, vesselTypes: ['Oil tanker'], tradingAreas: ['Worldwide'],
      availableFrom: '2027-03-01', openToShoreCareer: true, profileIntents: ['find_jobs'], specialization: null, institutionName: null,
      communityRelationship: null, detailFields: ['rank', 'company'], canEditProfessional: true,
    })
    expect(body.currentOrganization).not.toHaveProperty('logoUrl')
  })

  it('reads an older profile’s type as the website does, and keeps Maritime experience to seafarers', async () => {
    const shore = { ...fuller, persona: null, profileType: 'recruiter', rank: null, currentCompany: null, currentOrganization: null } as unknown as OwnProfile
    const { edit } = setup({ ownProfile: vi.fn(async () => shore) })
    const body = (await (await edit.get(viewer)).json()).profile
    expect(body).toMatchObject({ persona: 'recruiter_hr', canEditProfessional: false, detailFields: ['company'] })
  })
})

describe('mobile edit profile (B1): cover photo', () => {
  it('gives a cover upload link with kind "cover", and a photo link when kind is missing (older builds)', async () => {
    const { edit, deps } = setup()
    const cover = await edit.photoUpload(viewer, post({ mimeType: 'image/png', size: 300_000, kind: 'cover' }))
    expect(await cover.json()).toEqual({ upload: { uploadUrl: 'https://uploads.example/put', storagePath: coverKey, maxBytes: 5 * 1024 * 1024 } })
    expect(deps.cover.newKey).toHaveBeenCalledWith(viewer.id, 'image/png')
    expect(deps.photo.newKey).not.toHaveBeenCalled()
    const photo = await edit.photoUpload(viewer, post({ mimeType: 'image/jpeg', size: 200_000 }))
    expect((await photo.json()).upload.storagePath).toBe(photoKey)
    expect((await edit.photoUpload(viewer, post({ mimeType: 'image/jpeg', size: 1, kind: 'banner' }))).status).toBe(400)
  })

  it('sets the member’s own cover upload once its bytes check out, and removes the old cover', async () => {
    const { edit, deps } = setup()
    expect((await edit.change(viewer, post({ action: 'cover', storagePath: coverKey }))).status).toBe(200)
    expect(deps.photo.prepareForCdn).toHaveBeenCalledWith(coverKey, 'image/jpeg')
    expect(deps.cover.replace).toHaveBeenCalledWith(viewer.id, coverKey)
    expect(deps.photo.replace).not.toHaveBeenCalled()
    expect(deps.photo.remove).toHaveBeenCalledWith(`profiles/${viewer.id}/cover-old.jpg`)
  })

  it('refuses a photo key, another member’s cover or a fake image, and removes the cover on request', async () => {
    const { edit, deps } = setup()
    expect((await (await edit.change(viewer, post({ action: 'cover', storagePath: photoKey }))).json()).error.message).toBe('Choose an image first.')
    const other = coverKey.replace(viewer.id, '00000000-0000-4000-8000-000000000009')
    expect((await edit.change(viewer, post({ action: 'cover', storagePath: other }))).status).toBe(400)
    vi.mocked(deps.photo.readPrefix).mockResolvedValueOnce(new TextEncoder().encode('<html>not an image</html>'))
    const fake = await edit.change(viewer, post({ action: 'cover', storagePath: coverKey }))
    expect((await fake.json()).error.message).toBe('This file is not a real JPG, PNG or WebP image. Choose another image.')
    expect(deps.cover.replace).not.toHaveBeenCalled()

    expect((await edit.change(viewer, post({ action: 'removeCover' }))).status).toBe(200)
    expect(deps.cover.replace).toHaveBeenCalledWith(viewer.id, null)
    vi.mocked(deps.cover.replace).mockRejectedValueOnce(new Error('db'))
    expect((await (await edit.change(viewer, post({ action: 'removeCover' }))).json()).error).toEqual({
      code: 'server_error', message: 'We could not remove this image. Please try again.',
    })
  })
})

describe('mobile edit profile (B2): name, location, organization, contact visibility', () => {
  const identity = { action: 'identity', fullName: 'Aditya Rao', headline: 'Chief Officer', contactVisibility: 'public' }

  it('sends the website’s header form, with the saved username and the saved values the app left out', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    expect((await edit.change(viewer, post(identity))).status).toBe(200)
    const [user, passed, form] = vi.mocked(deps.sections.identity).mock.calls[0]!
    expect(user).toBe(viewer)
    expect(passed).toBe(fuller)
    expect(formValues(form)).toEqual({
      fullName: 'Aditya Rao', slug: 'aditya', headline: 'Chief Officer', location: 'Mumbai', currentCompany: 'Ocean Lines',
      currentCompanyId: organizationId, contactVisibility: 'public',
    })
  })

  it('sends what the app filled in or cleared, and the role pickers only when sent', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    await edit.change(viewer, post({
      ...identity, location: null, currentCompany: 'New Shipping', rank: 'Chief Officer', roleDepartmentKey: 'deck', roleKey: 'chief_officer',
    }))
    expect(formValues(vi.mocked(deps.sections.identity).mock.calls[0]![2])).toEqual({
      fullName: 'Aditya Rao', slug: 'aditya', headline: 'Chief Officer', location: '', currentCompany: 'New Shipping', rank: 'Chief Officer',
      contactVisibility: 'public', roleFields: '1', roleDepartmentKey: 'deck', roleKey: 'chief_officer',
    })
  })

  it('answers the website’s words: field errors, the safety filter and a failed save', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    vi.mocked(deps.sections.identity)
      .mockResolvedValueOnce({ ok: false, reason: 'invalid', fieldErrors: { fullName: ['Add your full name.'] } })
      .mockResolvedValueOnce({ ok: false, reason: 'blocked', error: 'This content may break our community rules.' })
      .mockResolvedValueOnce({ ok: false, reason: 'failed', error: 'We could not check the organization you chose. Please try again.' })
      .mockRejectedValueOnce(new Error('db down'))
    expect(await (await edit.change(viewer, post(identity))).json()).toEqual({
      error: { code: 'invalid_request', message: 'Add your full name.', fields: { fullName: ['Add your full name.'] } },
    })
    const blocked = await edit.change(viewer, post(identity))
    expect([blocked.status, (await blocked.json()).error.code]).toEqual([400, 'content_blocked'])
    const failed = await edit.change(viewer, post(identity))
    expect([failed.status, (await failed.json()).error.message]).toEqual([500, 'We could not check the organization you chose. Please try again.'])
    expect((await (await edit.change(viewer, post(identity))).json()).error.message).toBe('We could not save this section. Please try again.')
  })

  it('refuses a username or unknown fields in the identity body (the username is its own action)', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    expect((await edit.change(viewer, post({ ...identity, slug: 'someone-else' }))).status).toBe(400)
    expect((await edit.change(viewer, post({ ...identity, fullName: 7 }))).status).toBe(400)
    expect(deps.sections.identity).not.toHaveBeenCalled()
  })
})

describe('mobile edit profile (B2): organization search', () => {
  const search = (q: string) => new Request(`https://example.test/api/mobile/v1/profile/organization-search?q=${encodeURIComponent(q)}`)
  const result = (verified: boolean, logoUrl: string | null) => ({
    id: organizationId, slug: 'ocean-lines', name: 'Ocean Lines', logoUrl, verified, type: 'Ship manager', location: 'Mumbai',
  })

  it('answers the website’s results; logos only as a cookie-free member sees them (verified, absolute)', async () => {
    const { edit, deps } = setup({
      organizationSearch: vi.fn(async (_id: string, query: string) => ({
        ok: true as const, query, organizations: [
          result(true, `/api/public/company-logo/${organizationId}`),
          { ...result(false, `/api/company-logo/${organizationId}`), slug: 'unverified' },
        ],
      })),
    })
    const response = await edit.organizationSearch(viewer, search('ocean'))
    expect(await response.json()).toEqual({
      query: 'ocean',
      organizations: [
        { ...result(true, `https://seanshore.example/api/public/company-logo/${organizationId}`) },
        { ...result(false, null), slug: 'unverified' },
      ],
    })
    expect(deps.organizationSearch).toHaveBeenCalledWith(viewer.id, 'ocean')
  })

  it('passes on the 60-a-minute limit (429) and a failed search with the website’s words', async () => {
    const message = 'You searched a lot in the last minute. Wait a moment and try again, or keep typing the name and save it as text.'
    const { edit, deps } = setup({ organizationSearch: vi.fn(async () => ({ ok: false as const, code: 'rate_limited' as const, message })) })
    const limited = await edit.organizationSearch(viewer, search('ocean'))
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('60')
    expect(await limited.json()).toEqual({ error: { code: 'rate_limited', message } })
    vi.mocked(deps.organizationSearch).mockRejectedValueOnce(new Error('db'))
    const failed = await edit.organizationSearch(viewer, search('ocean'))
    expect([failed.status, (await failed.json()).error.message]).toEqual([500, 'We could not search organizations right now. You can keep typing the name and save it as text.'])
  })
})

describe('mobile edit profile (B3): skills, Maritime experience and goals', () => {
  it('older builds’ { action: "about", summary } saves only the summary: the skills are kept', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    const response = await edit.change(viewer, post({ action: 'about', summary: 'Twenty years at sea, now ashore in Mumbai.' }))
    expect(response.status).toBe(200)
    expect(deps.updateSummary).toHaveBeenCalledWith(viewer.id, 'Twenty years at sea, now ashore in Mumbai.')
    expect(deps.sections.about).not.toHaveBeenCalled()
    expect((await response.json()).profile.skills).toEqual(['Navigation', 'ECDIS'])
  })

  it('about with skills runs the website’s About card (summary and skills), an empty list clearing them', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    await edit.change(viewer, post({ action: 'about', summary: 'Twenty years at sea.', skills: ['Navigation', 'Cargo planning'] }))
    expect(formValues(vi.mocked(deps.sections.about).mock.calls[0]![2])).toEqual({ summary: 'Twenty years at sea.', skills: 'Navigation, Cargo planning' })
    await edit.change(viewer, post({ action: 'about', summary: 'Twenty years at sea.', skills: [] }))
    expect(formValues(vi.mocked(deps.sections.about).mock.calls[1]![2])).toEqual({ summary: 'Twenty years at sea.', skills: '' })
    expect(deps.updateSummary).not.toHaveBeenCalled()
  })

  it('professional sends the Maritime experience card, keeping what the app left out', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    await edit.change(viewer, post({ action: 'professional', rank: 'Chief Officer', sailingExperienceYears: 14, openToShoreCareer: false }))
    expect(formValues(vi.mocked(deps.sections.professional).mock.calls[0]![2])).toEqual({
      rank: 'Chief Officer', currentVessel: 'MT Example', sailingExperienceYears: '14', vesselTypes: 'Oil tanker', tradingAreas: 'Worldwide',
      availableFrom: '2027-03-01', shoreCareerPreference: '',
    })
  })

  it('professional on a profile that is not a Seafarer’s: 403 with the website’s words', async () => {
    const message = 'Maritime experience is available only for Seafarer profiles.'
    const { edit } = setup({ sections: {
      identity: vi.fn(), about: vi.fn(), goals: vi.fn(),
      professional: vi.fn(async () => ({ ok: false as const, reason: 'not_permitted' as const, error: message })),
    } })
    const response = await edit.change(viewer, post({ action: 'professional', rank: 'Chief Officer' }))
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: { code: 'not_permitted', message } })
  })

  it('goals sends the profile type & goals form, with the persona details it shows', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    await edit.change(viewer, post({ action: 'goals', persona: 'seafarer_family', profileIntents: ['network', 'learn'], communityRelationship: 'Spouse' }))
    expect(formValues(vi.mocked(deps.sections.goals).mock.calls[0]![2])).toEqual({
      persona: 'seafarer_family', profileIntents: '["network","learn"]', currentCompany: 'Ocean Lines', currentCompanyId: organizationId,
      rank: 'Second Officer', specialization: '', institutionName: '', familyRelationship: 'Spouse',
    })
    vi.mocked(deps.sections.goals).mockRejectedValueOnce(new Error('db'))
    const failed = await edit.change(viewer, post({ action: 'goals', persona: 'seafarer', profileIntents: ['find_jobs'] }))
    expect((await failed.json()).error.message).toBe('We could not save your profile type and goals. Please try again.')
  })
})

describe('mobile edit profile (B4, B5): suggestion lists and the CV', () => {
  const taxonomy = (kind: string) => new Request(`https://example.test/api/mobile/v1/taxonomy?kind=${kind}`)

  it('answers the website’s suggestion list for vessel, certificate or rank only', async () => {
    const { edit, deps } = setup()
    expect(await (await edit.taxonomy(viewer, taxonomy('vessel'))).json()).toEqual({ kind: 'vessel', options: ['Oil tanker', 'Bulk carrier'] })
    expect(deps.taxonomyOptions).toHaveBeenCalledWith('vessel')
    for (const kind of ['certificate', 'rank']) expect((await edit.taxonomy(viewer, taxonomy(kind))).status).toBe(200)
    const other = await edit.taxonomy(viewer, taxonomy('cargo'))
    expect(await other.json()).toEqual({ error: { code: 'invalid_request', message: 'Choose vessel, certificate or rank.' } })
  })

  it('downloads the member’s own CV as the website makes it', async () => {
    const { edit, deps } = setup()
    const response = await edit.cv(viewer)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="aditya-maritime-cv.pdf"')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe('%PDF-1.7')
    expect(deps.cvPdf).toHaveBeenCalledWith({ profile, portfolio, publicProfileUrl: 'https://seanshore.example/people/aditya' })
    expect(deps.portfolio).toHaveBeenCalledWith(viewer.id)
  })

  it('asks a member without a profile to finish it first', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => null) })
    const response = await edit.cv(viewer)
    expect(response.status).toBe(403)
    expect((await response.json()).error).toEqual({ code: 'onboarding_required', message: 'Finish your profile on the website first.' })
    expect(deps.cvPdf).not.toHaveBeenCalled()
  })
})

describe('mobile edit profile (25 Dec): the role pickers on goals and professional', () => {
  const goals = { action: 'goals', persona: 'seafarer', profileIntents: ['find_jobs'] }

  it('older builds: without role fields nothing about the role is sent, and the rank catalog is not loaded', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    await edit.change(viewer, post(goals))
    await edit.change(viewer, post({ action: 'professional', rank: 'Chief Officer' }))
    for (const form of [vi.mocked(deps.sections.goals).mock.calls[0]![2], vi.mocked(deps.sections.professional).mock.calls[0]![2]]) {
      expect(Object.keys(formValues(form)).filter((key) => key === 'roleFields' || key.startsWith('role') || key.startsWith('cadet') || key.startsWith('target') || key === 'occupationText' || key === 'clearRank')).toEqual([])
    }
    expect(deps.ensureRoleCatalog).not.toHaveBeenCalled()
  })

  it('goals: a rank sent alone takes its department, keeps the saved values, and passes the website’s rules', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    expect((await edit.change(viewer, post({ ...goals, roleKey: 'chief_officer' }))).status).toBe(200)
    expect(deps.ensureRoleCatalog).toHaveBeenCalledTimes(1)
    const form = vi.mocked(deps.sections.goals).mock.calls[0]![2]
    expect(formValues(form)).toMatchObject({
      roleFields: '1', roleDepartmentKey: 'deck_officers', roleKey: 'chief_officer', roleOtherText: '', cadetStageKey: '', cadetCourseKey: '',
      occupationText: '', persona: 'seafarer',
    })
    const applied = applyProfileRoleFields(form, 'seafarer')
    expect(applied).toMatchObject({ ok: true, role: { roleDepartmentKey: 'deck_officers', roleKey: 'chief_officer' } })
    expect(applied.ok && applied.formData.get('rank')).toBe('Chief Officer')
  })

  it('goals: a saved pick fills what the app left out; a saved rank text the list knows fills an empty pick', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    await edit.change(viewer, post({ ...goals, roleOtherText: null }))
    expect(formValues(vi.mocked(deps.sections.goals).mock.calls[0]![2])).toMatchObject({ roleDepartmentKey: 'deck_officers', roleKey: 'second_officer', roleOtherText: '' })

    const legacy = { ...fuller, roleDepartmentKey: null, roleKey: null, rank: '2nd Mate' } as unknown as OwnProfile
    const older = setup({ ownProfile: vi.fn(async () => legacy) })
    await older.edit.change(viewer, post({ ...goals, roleOtherText: '' }))
    const form = vi.mocked(older.deps.sections.goals).mock.calls[0]![2]
    expect(formValues(form)).toMatchObject({ roleDepartmentKey: 'deck_officers', roleKey: 'second_officer' })
    expect(applyProfileRoleFields(form, 'seafarer').ok).toBe(true)
  })

  it('goals: a saved department the new profile type can’t pick reads as empty, so the website’s rules ask for a rank', async () => {
    const shore = { ...fuller, persona: 'shore_professional', roleDepartmentKey: 'technical_fleet', roleKey: 'technical_superintendent' } as unknown as OwnProfile
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => shore) })
    await edit.change(viewer, post({ ...goals, occupationText: '' }))
    const form = vi.mocked(deps.sections.goals).mock.calls[0]![2]
    expect(formValues(form)).toMatchObject({ roleDepartmentKey: '', roleKey: '' })
    expect(applyProfileRoleFields(form, 'seafarer')).toEqual({ ok: false, fieldErrors: { roleKey: ['Choose your current or most recent rank.'] } })
    // A role sent from another department is the website's "Choose a rank from the list."
    await edit.change(viewer, post({ ...goals, roleDepartmentKey: 'deck_officers', roleKey: 'technical_superintendent' }))
    expect(applyProfileRoleFields(vi.mocked(deps.sections.goals).mock.calls[1]![2], 'seafarer'))
      .toEqual({ ok: false, fieldErrors: { roleKey: ['Choose a rank from the list.'] } })
  })

  it('goals: a Student / Cadet’s stage, course and target role, with the website’s suggested target', async () => {
    const cadet = { ...fuller, persona: 'student_cadet', roleDepartmentKey: null, roleKey: null, rank: null } as unknown as OwnProfile
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => cadet) })
    await edit.change(viewer, post({ ...goals, persona: 'student_cadet', profileIntents: ['learn'], cadetStageKey: 'deck_cadet' }))
    const form = vi.mocked(deps.sections.goals).mock.calls[0]![2]
    expect(formValues(form)).toMatchObject({ cadetStageKey: 'deck_cadet', targetDepartmentKey: 'deck_officers', targetRoleKey: 'third_officer' })
    expect(applyProfileRoleFields(form, 'student_cadet')).toMatchObject({ ok: true, role: { cadetStageKey: 'deck_cadet', targetRoleKey: 'third_officer' } })

    await edit.change(viewer, post({ ...goals, persona: 'student_cadet', profileIntents: ['learn'], cadetStageKey: 'pre_sea', cadetCourseKey: 'dns', targetRoleKey: 'second_officer' }))
    const second = vi.mocked(deps.sections.goals).mock.calls[1]![2]
    expect(applyProfileRoleFields(second, 'student_cadet')).toMatchObject({ ok: true, role: { cadetCourseKey: 'dns', targetDepartmentKey: 'deck_officers', targetRoleKey: 'second_officer' } })
    await edit.change(viewer, post({ ...goals, persona: 'student_cadet', profileIntents: ['learn'], cadetStageKey: null }))
    expect(applyProfileRoleFields(vi.mocked(deps.sections.goals).mock.calls[2]![2], 'student_cadet'))
      .toEqual({ ok: false, fieldErrors: { cadetStageKey: ['Choose your current stage.'] } })
  })

  it('goals: an occupation and “Remove … from next to my name” for profile types without a rank list', async () => {
    const family = { ...fuller, persona: 'seafarer_family', roleDepartmentKey: null, roleKey: null, rank: 'Bosun', occupationText: 'Teacher' } as unknown as OwnProfile
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => family) })
    expect((await (await edit.get(viewer)).json()).profile).toMatchObject({ legacyRank: 'Bosun', occupationText: 'Teacher' })
    await edit.change(viewer, post({ ...goals, persona: 'seafarer_family', profileIntents: ['network'], occupationText: 'Web developer', clearRank: true }))
    const form = vi.mocked(deps.sections.goals).mock.calls[0]![2]
    expect(formValues(form)).toMatchObject({ occupationText: 'Web developer', clearRank: 'on' })
    const applied = applyProfileRoleFields(form, 'seafarer_family')
    expect(applied).toMatchObject({ ok: true, role: { occupationText: 'Web developer', roleKey: null } })
    expect(applied.ok && applied.formData.get('rank')).toBe('')
    // clearRank false (or left out) keeps the rank text; the occupation left out keeps the saved one.
    await edit.change(viewer, post({ ...goals, persona: 'seafarer_family', profileIntents: ['network'], clearRank: false }))
    const kept = vi.mocked(deps.sections.goals).mock.calls[1]![2]
    expect(formValues(kept)).toMatchObject({ roleFields: '1', occupationText: 'Teacher' })
    expect(formValues(kept)).not.toHaveProperty('clearRank')
    const keptApplied = applyProfileRoleFields(kept, 'seafarer_family')
    expect(keptApplied.ok && keptApplied.formData.has('rank')).toBe(false)
    await edit.change(viewer, post({ ...goals, persona: 'other', profileIntents: ['network'], occupationText: 'x'.repeat(121) }))
    expect(applyProfileRoleFields(vi.mocked(deps.sections.goals).mock.calls[2]![2], 'other'))
      .toEqual({ ok: false, fieldErrors: { occupationText: ['Keep your occupation to 120 characters or fewer.'] } })
  })

  it('goals: an organisation account sends no role fields (the website shows none there)', async () => {
    const organisation = { ...fuller, identityRoot: 'organisation' } as unknown as OwnProfile
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => organisation) })
    await edit.change(viewer, post({ ...goals, roleKey: 'chief_officer' }))
    expect(formValues(vi.mocked(deps.sections.goals).mock.calls[0]![2])).not.toHaveProperty('roleFields')
  })

  it('goals: the website’s field errors come back with their words', async () => {
    const { edit } = setup({
      ownProfile: vi.fn(async () => fuller),
      sections: {
        identity: vi.fn(), about: vi.fn(), professional: vi.fn(),
        goals: vi.fn(async () => ({ ok: false as const, reason: 'invalid' as const, fieldErrors: { roleOtherText: ['Type your rank.'] } })),
      },
    })
    const response = await edit.change(viewer, post({ ...goals, roleKey: 'other_deck_officers' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: { code: 'invalid_request', message: 'Type your rank.', fields: { roleOtherText: ['Type your rank.'] } } })
  })

  it('professional: the Maritime experience card’s rank picker; no rank needed with it, required without', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => fuller) })
    expect((await edit.change(viewer, post({ action: 'professional', roleDepartmentKey: 'deck_officers', roleKey: 'master' }))).status).toBe(200)
    const form = vi.mocked(deps.sections.professional).mock.calls[0]![2]
    expect(formValues(form)).not.toHaveProperty('rank')
    expect(formValues(form)).toMatchObject({ roleFields: '1', roleKey: 'master', currentVessel: 'MT Example' })
    const applied = applyProfileRoleFields(form, 'seafarer')
    expect(applied.ok && applied.formData.get('rank')).toBe('Master / Captain')
    expect(deps.ensureRoleCatalog).toHaveBeenCalledTimes(1)

    const missing = await edit.change(viewer, post({ action: 'professional', currentVessel: 'MT Example' }))
    expect(missing.status).toBe(400)
    expect((await missing.json()).error).toEqual({ code: 'invalid_request', message: 'Invalid change.' })
    expect(deps.sections.professional).toHaveBeenCalledTimes(1)
  })

  it('still refuses unknown fields on goals and professional', async () => {
    const { edit } = setup({ ownProfile: vi.fn(async () => fuller) })
    expect((await edit.change(viewer, post({ ...goals, roleKey: 'master', roleLabel: 'x' }))).status).toBe(400)
    expect((await edit.change(viewer, post({ action: 'professional', rank: 'Master', clearRank: 'yes' }))).status).toBe(400)
  })

  it('GET /profile sends the saved role values and legacyRank (null once a rank was picked)', async () => {
    const cadet = {
      ...fuller, persona: 'student_cadet', cadetStageKey: 'pre_sea', cadetCourseKey: 'dns', targetDepartmentKey: 'deck_officers',
      targetRoleKey: 'third_officer', occupationText: null,
    } as unknown as OwnProfile
    const { edit } = setup({ ownProfile: vi.fn(async () => cadet) })
    expect((await (await edit.get(viewer)).json()).profile).toMatchObject({
      cadetStageKey: 'pre_sea', cadetCourseKey: 'dns', targetDepartmentKey: 'deck_officers', targetRoleKey: 'third_officer',
      occupationText: null, legacyRank: null, roleKey: 'second_officer',
    })
    const older = setup()
    expect((await (await older.edit.get(viewer)).json()).profile).toMatchObject({
      cadetStageKey: null, cadetCourseKey: null, targetDepartmentKey: null, targetRoleKey: null, occupationText: null, legacyRank: null,
    })
  })
})

describe('mobile edit profile (25 Dec): showsRole', () => {
  it('GET /profile sends showsRole: false on an organisation account and true otherwise', async () => {
    const member = setup({ ownProfile: vi.fn(async () => fuller) })
    expect((await (await member.edit.get(viewer)).json()).profile.showsRole).toBe(true)
    const organisation = { ...fuller, identityRoot: 'organisation' } as unknown as OwnProfile
    const account = setup({ ownProfile: vi.fn(async () => organisation) })
    expect((await (await account.edit.get(viewer)).json()).profile.showsRole).toBe(false)
  })
})

describe('mobile edit profile (25 Dec): the role, organization type and country lists', () => {
  const taxonomy = (kind: string) => new Request(`https://example.test/api/mobile/v1/taxonomy?kind=${kind}`)

  it('answers kind=role with the onboarding lists (live ranks) and the occupation limit', async () => {
    const { edit, deps } = setup()
    const body = await (await edit.taxonomy(viewer, taxonomy('role'))).json()
    expect(body).toMatchObject({ kind: 'role', occupationTextMax: 120, otherRoleTextMax: 60, cadetStages: [{ key: 'pre_sea', label: 'Pre-sea Student' }] })
    expect(body.departments[0]).toEqual({ key: 'deck', label: 'Deck', domain: 'sea', roles: [{ key: 'chief_officer', label: 'Chief Officer', other: false }] })
    expect(body).not.toHaveProperty('options')
    expect(deps.roleOptions).toHaveBeenCalledTimes(1)
  })

  it('answers kind=organization_type in the website’s groups, and kind=country with two-letter codes', async () => {
    const { edit } = setup()
    const types = await (await edit.taxonomy(viewer, taxonomy('organization_type'))).json()
    expect(types.kind).toBe('organization_type')
    expect(types.groups.map((group: { label: string }) => group.label)).toEqual(['Shipping & maritime', 'Wellbeing & support', 'Education & training', 'Public sector & associations', 'Technology & other'])
    expect(types.groups.flatMap((group: { types: { code: string }[] }) => group.types.map((type) => type.code))).toContain('ship_manager')
    expect(Object.keys(types.groups[0].types[0]).sort()).toEqual(['code', 'label'])
    const countries = await (await edit.taxonomy(viewer, taxonomy('country'))).json()
    expect(countries.kind).toBe('country')
    expect(countries.countries).toContainEqual({ code: 'IN', name: 'India' })
    expect(countries.countries.every((country: { code: string }) => /^[A-Z]{2}$/.test(country.code))).toBe(true)
  })

  it('keeps the older kinds and the error for an unknown kind exactly as before', async () => {
    const { edit } = setup()
    expect(await (await edit.taxonomy(viewer, taxonomy('vessel'))).json()).toEqual({ kind: 'vessel', options: ['Oil tanker', 'Bulk carrier'] })
    expect(await (await edit.taxonomy(viewer, taxonomy('cities'))).json()).toEqual({ error: { code: 'invalid_request', message: 'Choose vessel, certificate or rank.' } })
  })
})

describe('mobile edit profile (25 Dec, B6): Add your organization', () => {
  const add = { action: 'addOrganization', name: 'Example Shipping', organizationType: 'ship_manager', location: 'Kochi, India', country: 'IN' }
  const EXISTING = { id: '00000000-0000-4000-8000-0000000000a2', slug: 'example-lines', name: 'Example Lines', logoUrl: '/api/public/company-logo/x.png', verified: true, unclaimed: false }

  it('adds it for the bearer member, with the website’s input, and answers the new organization', async () => {
    const { edit, deps } = setup()
    const response = await edit.change(viewer, post({ ...add, website: 'example.test' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      organization: { id: '00000000-0000-4000-8000-0000000000a1', slug: 'example-shipping-abc123', name: 'Example Shipping', logoUrl: null, verified: false },
    })
    expect(deps.addOrganization).toHaveBeenCalledWith(viewer.id, { name: 'Example Shipping', organizationType: 'ship_manager', location: 'Kochi, India', website: 'example.test', country: 'IN' })
  })

  it('works before onboarding is finished, as the website’s onboarding form offers it', async () => {
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => null) })
    expect((await edit.change(viewer, post(add))).status).toBe(200)
    expect(deps.ownProfile).not.toHaveBeenCalled()
  })

  it('tells each refusal apart with a reason, the website’s words and the organization to choose instead', async () => {
    const duplicate = `${EXISTING.name} is already on Sea N Shore. Choose it instead of adding it again.`
    const outcomes = [
      [{ ok: false, reason: 'invalid', error: 'Please correct the highlighted information and try again.', fieldErrors: { country: ['Choose the country.'] } },
        400, { code: 'invalid_request', message: 'Please correct the highlighted information and try again.', reason: 'invalid', fields: { country: ['Choose the country.'] } }],
      [{ ok: false, reason: 'duplicate_name', error: duplicate, fieldErrors: { name: [duplicate] }, existing: EXISTING },
        409, { code: 'conflict', message: duplicate, reason: 'duplicate_name', fields: { name: [duplicate] }, existing: { id: EXISTING.id, slug: 'example-lines', name: 'Example Lines', logoUrl: 'https://seanshore.example/api/public/company-logo/x.png', verified: true } }],
      [{ ok: false, reason: 'in_review', error: 'An organization with this name is already waiting for Sea N Shore review. Type the name without choosing from the list for now.' },
        409, { code: 'conflict', message: 'An organization with this name is already waiting for Sea N Shore review. Type the name without choosing from the list for now.', reason: 'in_review' }],
      [{ ok: false, reason: 'daily_limit', error: 'You can add up to 5 organizations a day. Try again tomorrow, or type the name without choosing from the list.' },
        429, { code: 'limit_reached', message: 'You can add up to 5 organizations a day. Try again tomorrow, or type the name without choosing from the list.', reason: 'daily_limit' }],
      [{ ok: false, reason: 'failed', error: 'We could not add this organization. Check your connection and try again.' },
        500, { code: 'server_error', message: 'We could not add this organization. Check your connection and try again.', reason: 'failed' }],
    ] as const
    for (const [outcome, status, error] of outcomes) {
      const { edit } = setup({ addOrganization: vi.fn(async () => outcome as never) })
      const response = await edit.change(viewer, post(add))
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({ error })
    }
  })

  it('a duplicate the website does not list (no logo for an unverified page) and a thrown error', async () => {
    const unverified = { ...EXISTING, verified: false }
    const { edit } = setup({ addOrganization: vi.fn(async () => ({ ok: false as const, reason: 'duplicate_name' as const, error: 'x', fieldErrors: { name: ['x'] }, existing: unverified })) })
    expect((await (await edit.change(viewer, post(add))).json()).error.existing.logoUrl).toBeNull()
    const down = setup({ addOrganization: vi.fn(async () => { throw new Error('db') }) })
    const failed = await down.edit.change(viewer, post(add))
    expect(failed.status).toBe(500)
    expect((await failed.json()).error).toEqual({ code: 'server_error', message: 'We could not add this organization. Check your connection and try again.', reason: 'failed' })
  })

  it('refuses a body of the wrong shape before any write', async () => {
    const { edit, deps } = setup()
    for (const body of [{ ...add, name: undefined }, { ...add, logoUrl: 'x' }, { ...add, country: 5 }]) {
      const response = await edit.change(viewer, post(body))
      expect(response.status).toBe(400)
      expect((await response.json()).error).toEqual({ code: 'invalid_request', message: 'Invalid change.' })
    }
    expect(deps.addOrganization).not.toHaveBeenCalled()
  })
})

describe('mobile edit profile (25 Dec): clearing an optional role', () => {
  it('a role cleared without its department clears the department too, so an optional role can be emptied', async () => {
    const shore = { ...fuller, persona: 'shore_professional', roleDepartmentKey: 'technical_fleet', roleKey: 'technical_superintendent', rank: 'Technical Superintendent' } as unknown as OwnProfile
    const { edit, deps } = setup({ ownProfile: vi.fn(async () => shore) })
    await edit.change(viewer, post({ action: 'goals', persona: 'shore_professional', profileIntents: ['network'], roleKey: null }))
    const form = vi.mocked(deps.sections.goals).mock.calls[0]![2]
    expect(formValues(form)).toMatchObject({ roleDepartmentKey: '', roleKey: '' })
    expect(applyProfileRoleFields(form, 'shore_professional')).toMatchObject({ ok: true, role: { roleDepartmentKey: null, roleKey: null } })
  })
})
