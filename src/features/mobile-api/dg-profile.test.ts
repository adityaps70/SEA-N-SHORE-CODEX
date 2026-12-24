import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { DG_PROFILE_FILE_ERROR } from '@/features/profiles/profile-document-policy'
import { DG_PROFILE_MESSAGES } from '@/features/profiles/profile-document-service'
import { createMobileDgProfile, type MobileDgProfileDependencies } from './dg-profile'

const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const PATH = `profile-documents/${member.id}/dg-profile/00000000-0000-4000-8000-0000000000d1.pdf`
const DOCUMENT = { kind: 'dg_profile' as const, fileName: 'dg-profile.pdf', sizeBytes: 2048, uploadedAt: '2026-12-22T08:00:00.000Z' }

function setup(overrides: Partial<MobileDgProfileDependencies> = {}) {
  const deps = {
    canHold: vi.fn(async () => true),
    getOwn: vi.fn(async () => DOCUMENT),
    prepareUpload: vi.fn(async (_id: string, metadata: { fileName: string; sizeBytes: number }) => ({ ok: true as const, uploadUrl: 'https://upload.example/signed', storagePath: PATH, fileName: metadata.fileName, sizeBytes: metadata.sizeBytes })),
    confirmUpload: vi.fn(async () => ({ ok: true as const, document: DOCUMENT })),
    remove: vi.fn(async () => true),
    download: vi.fn(async () => ({ status: 'ok' as const, url: 'https://bucket.example/signed-read', reason: 'owner' as const })),
    ...overrides,
  } satisfies MobileDgProfileDependencies
  return { deps, api: createMobileDgProfile(deps) }
}

const json = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/profile/dg-profile', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const read = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> & { error?: { code: string; message: string } } })

describe('mobile DG profile document', () => {
  it('shows the member’s own document, whether they may upload one, and the website’s words', async () => {
    const { api, deps } = setup()
    expect(await read(await api.get(member))).toEqual({
      status: 200,
      body: {
        document: { fileName: 'dg-profile.pdf', sizeBytes: 2048, uploadedAt: '2026-12-22T08:00:00.000Z' },
        canUpload: true,
        explanation: 'The profile PDF you can download from the DG Shipping e-governance portal.',
        visibility: 'Private: only you, Sea N Shore admins, and employers whose jobs you apply to can open it.',
        maxBytes: 10 * 1024 * 1024,
      },
    })
    expect(deps.getOwn).toHaveBeenCalledWith(member.id)
    expect(deps.canHold).toHaveBeenCalledWith(member.id)
    const none = setup({ getOwn: vi.fn(async () => null), canHold: vi.fn(async () => false) })
    expect((await read(await none.api.get(member))).body).toMatchObject({ document: null, canUpload: false })
  })

  it('signs an upload with the website’s rules, for the member', async () => {
    const { api, deps } = setup()
    const metadata = { fileName: 'dg-profile.pdf', mimeType: 'application/pdf', sizeBytes: 2048 }
    expect(await read(await api.prepareUpload(member, json(metadata)))).toEqual({
      status: 200, body: { uploadUrl: 'https://upload.example/signed', storagePath: PATH, fileName: 'dg-profile.pdf', sizeBytes: 2048 },
    })
    expect(deps.prepareUpload).toHaveBeenCalledWith(member.id, metadata)
    expect((await read(await api.prepareUpload(member, json({ fileName: 'x.pdf', sizeBytes: 1 }))))).toEqual({ status: 400, body: { error: { code: 'invalid_request', message: DG_PROFILE_FILE_ERROR } } })
    expect((await api.prepareUpload(member, json({ ...metadata, storagePath: PATH }))).status).toBe(400)
  })

  it('turns the website’s refusals into the app’s errors, never 401', async () => {
    const refused = (error: string) => setup({ prepareUpload: vi.fn(async () => ({ ok: false as const, error })) }).api
    expect((await read(await refused(DG_PROFILE_FILE_ERROR).prepareUpload(member, json({ fileName: 'a.doc', mimeType: 'application/msword', sizeBytes: 1 }))))).toMatchObject({ status: 400 })
    expect((await read(await refused(DG_PROFILE_MESSAGES.notEligible).prepareUpload(member, json({ fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 1 }))))).toEqual({
      status: 403, body: { error: { code: 'not_permitted', message: DG_PROFILE_MESSAGES.notEligible } },
    })
    expect((await refused(DG_PROFILE_MESSAGES.accountUnavailable).prepareUpload(member, json({ fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 1 }))).status).toBe(403)
    expect((await refused(DG_PROFILE_MESSAGES.prepareFailed).prepareUpload(member, json({ fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 1 }))).status).toBe(503)
    const thrown = setup({ prepareUpload: vi.fn(async () => { throw new Error('db down') }) })
    expect((await thrown.api.prepareUpload(member, json({ fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 1 }))).status).toBe(503)
  })

  it('confirms an upload through the website’s stored-file check, and says what was wrong', async () => {
    const { api, deps } = setup()
    const reference = { storagePath: PATH, fileName: 'dg-profile.pdf', sizeBytes: 2048 }
    expect((await read(await api.confirmUpload(member, json(reference)))).body).toEqual({ document: { fileName: 'dg-profile.pdf', sizeBytes: 2048, uploadedAt: '2026-12-22T08:00:00.000Z' } })
    expect(deps.confirmUpload).toHaveBeenCalledWith(member.id, reference)
    expect((await read(await api.confirmUpload(member, json({ storagePath: PATH }))))).toEqual({ status: 400, body: { error: { code: 'invalid_request', message: DG_PROFILE_MESSAGES.mismatch } } })

    const notPdf = setup({ confirmUpload: vi.fn(async () => ({ ok: false as const, error: DG_PROFILE_MESSAGES.notPdf })) })
    expect((await read(await notPdf.api.confirmUpload(member, json(reference))))).toEqual({ status: 400, body: { error: { code: 'invalid_request', message: DG_PROFILE_MESSAGES.notPdf } } })
    const saveFailed = setup({ confirmUpload: vi.fn(async () => ({ ok: false as const, error: DG_PROFILE_MESSAGES.saveFailed })) })
    expect((await saveFailed.api.confirmUpload(member, json(reference))).status).toBe(503)
  })

  it('removes the member’s document', async () => {
    const { api, deps } = setup()
    expect((await read(await api.remove(member))).body).toEqual({ removed: true })
    expect(deps.remove).toHaveBeenCalledWith(member.id)
    expect((await setup({ remove: vi.fn(async () => { throw new Error('x') }) }).api.remove(member)).status).toBe(503)
  })

  it('opens only the member’s own document, with a one-minute link', async () => {
    const { api, deps } = setup()
    expect((await read(await api.download(member))).body).toEqual({ url: 'https://bucket.example/signed-read', expiresInSeconds: 60 })
    expect(deps.download).toHaveBeenCalledWith(member.id, member.id)
    const none = setup({ download: vi.fn(async () => ({ status: 'unavailable' as const })) })
    expect((await read(await none.api.download(member))).body.error?.code).toBe('not_found')
  })
})
