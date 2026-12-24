import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 6 (DG profile document): every route works for the member behind the bearer token with no website cookie
 * session. The website's server actions for the same buttons (features/profiles/profile-document-actions.ts) and its
 * download route read that session: requireAwsUser throws here, as it would for an app request, and would be answered
 * as 401 (the app signs out). The wiring runs the website's document service (real here) with the member's id; only
 * storage and the database are stand-ins.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    requireAwsUser: noCookie(),
    getVerifiedUser: noCookie(),
    getOwner: vi.fn(async () => ({ persona: 'seafarer', profileType: 'seafarer', onboardingCompleted: true })),
    getDocument: vi.fn(async () => null as unknown),
    upsertDocument: vi.fn(),
    deleteDocument: vi.fn(async () => null as string | null),
    getViewerAccess: vi.fn(async () => ({ isAdmin: false, isEmployer: false })),
    createMediaUploadUrl: vi.fn(async (input: { key: string }) => `https://bucket.example/${input.key}?X-Amz-Signature=u`),
    headMediaObject: vi.fn(async () => ({ contentType: 'application/pdf', contentLength: 2048 })),
    getMediaObject: vi.fn(async () => ({ body: new TextEncoder().encode('%PDF-1.7 placeholder') })),
    deleteMediaObject: vi.fn(async () => undefined),
    createMediaReadUrl: vi.fn(async (key: string) => `https://bucket.example/${key}?X-Amz-Signature=r`),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError, requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.getVerifiedUser }))
vi.mock('@/features/profiles/profile-document-repository', () => ({
  profileDocumentRepository: {
    getOwner: mocks.getOwner, getDocument: mocks.getDocument, upsertDocument: mocks.upsertDocument, deleteDocument: mocks.deleteDocument, getViewerAccess: mocks.getViewerAccess,
  },
}))
vi.mock('@/lib/aws/storage', () => ({
  createMediaUploadUrl: mocks.createMediaUploadUrl,
  headMediaObject: mocks.headMediaObject,
  getMediaObject: mocks.getMediaObject,
  deleteMediaObject: mocks.deleteMediaObject,
  createMediaReadUrl: mocks.createMediaReadUrl,
}))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const json = (path: string, body: unknown) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' }, body: JSON.stringify(body),
})
const record = (storagePath: string) => ({ kind: 'dg_profile', storagePath, fileName: 'dg-profile.pdf', mimeType: 'application/pdf', sizeBytes: 2048, uploadedAt: '2026-12-22T08:00:00.000Z' })

describe('production DG profile (bearer sign-in, no cookie session)', () => {
  beforeEach(() => vi.clearAllMocks())

  async function api() {
    return (await import('./production-dg-profile')).mobileDgProfile
  }

  function expectNoCookie() {
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
    expect(mocks.getVerifiedUser).not.toHaveBeenCalled()
  }

  it('uploads and confirms a PDF under the member’s own storage path, checking the stored bytes', async () => {
    const prepared = await (await api()).prepareUpload(USER, json('profile/dg-profile/upload', { fileName: 'dg-profile.pdf', mimeType: 'application/pdf', sizeBytes: 2048 }))
    expect(prepared.status).toBe(200)
    const ticket = await prepared.json() as { storagePath: string }
    expect(ticket.storagePath).toMatch(new RegExp(`^profile-documents/${USER.id}/dg-profile/[0-9a-f-]{36}\\.pdf$`))
    expect(mocks.getOwner).toHaveBeenCalledWith(USER.id)

    mocks.upsertDocument.mockResolvedValueOnce({ document: record(ticket.storagePath), previousStoragePath: null })
    const confirmed = await (await api()).confirmUpload(USER, json('profile/dg-profile', { storagePath: ticket.storagePath, fileName: 'dg-profile.pdf', sizeBytes: 2048 }))
    expect(confirmed.status).toBe(200)
    expect(mocks.headMediaObject).toHaveBeenCalledWith(ticket.storagePath)
    expect(mocks.getMediaObject).toHaveBeenCalledWith({ key: ticket.storagePath, maxBytes: 10 * 1024 * 1024 })
    expect(mocks.upsertDocument).toHaveBeenCalledWith(USER.id, expect.objectContaining({ storagePath: ticket.storagePath }))
    expectNoCookie()
  })

  it('refuses (and deletes) a stored file that is not a PDF, and another member’s storage path', async () => {
    const path = `profile-documents/${USER.id}/dg-profile/22222222-2222-4222-8222-222222222222.pdf`
    mocks.getMediaObject.mockResolvedValueOnce({ body: new TextEncoder().encode('MZ not a pdf') })
    const notPdf = await (await api()).confirmUpload(USER, json('profile/dg-profile', { storagePath: path, fileName: 'dg-profile.pdf', sizeBytes: 2048 }))
    expect(notPdf.status).toBe(400)
    expect(mocks.deleteMediaObject).toHaveBeenCalledWith(path)
    const other = await (await api()).confirmUpload(USER, json('profile/dg-profile', { storagePath: path.replace(USER.id, '33333333-3333-4333-8333-333333333333'), fileName: 'dg-profile.pdf', sizeBytes: 2048 }))
    expect(other.status).toBe(400)
    expect(mocks.upsertDocument).not.toHaveBeenCalled()
    expectNoCookie()
  })

  it('answers 403 for a profile that can’t hold a DG profile, not 401', async () => {
    mocks.getOwner.mockResolvedValueOnce({ persona: 'employer', profileType: 'company', onboardingCompleted: true } as never)
    const response = await (await api()).prepareUpload(USER, json('profile/dg-profile/upload', { fileName: 'dg-profile.pdf', mimeType: 'application/pdf', sizeBytes: 2048 }))
    expect(response.status).toBe(403)
    expect(mocks.createMediaUploadUrl).not.toHaveBeenCalled()
  })

  it('reads, opens and removes only the member’s own document', async () => {
    const path = `profile-documents/${USER.id}/dg-profile/22222222-2222-4222-8222-222222222222.pdf`
    mocks.getDocument.mockResolvedValue(record(path))
    expect(((await (await (await api()).get(USER)).json()) as { document: unknown }).document).toEqual({ fileName: 'dg-profile.pdf', sizeBytes: 2048, uploadedAt: '2026-12-22T08:00:00.000Z' })
    const download = await (await api()).download(USER)
    expect(await download.json()).toEqual({ url: `https://bucket.example/${path}?X-Amz-Signature=r`, expiresInSeconds: 60 })
    expect(mocks.createMediaReadUrl).toHaveBeenCalledWith(path, 60)
    expect(mocks.getViewerAccess).not.toHaveBeenCalled()
    mocks.deleteDocument.mockResolvedValueOnce(path)
    expect(await (await (await api()).remove(USER)).json()).toEqual({ removed: true })
    expect(mocks.deleteDocument).toHaveBeenCalledWith(USER.id, 'dg_profile')
    expectNoCookie()
  })
})
