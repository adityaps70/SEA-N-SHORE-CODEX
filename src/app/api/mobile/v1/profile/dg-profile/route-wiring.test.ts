import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  get: vi.fn(async () => Response.json({ document: null })),
  confirmUpload: vi.fn(async () => Response.json({ document: {} })),
  remove: vi.fn(async () => Response.json({ removed: true })),
  prepareUpload: vi.fn(async () => Response.json({ uploadUrl: 'u' })),
  download: vi.fn(async () => Response.json({ url: 'u', expiresInSeconds: 60 })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-dg-profile', () => ({
  mobileDgProfile: { get: mocks.get, confirmUpload: mocks.confirmUpload, remove: mocks.remove, prepareUpload: mocks.prepareUpload, download: mocks.download },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>

async function routes() {
  const paths = { document: './route', upload: './upload/route', download: './download/route' }
  return {
    document: await import(paths.document) as Record<string, Route | undefined>,
    upload: await import(paths.upload) as Record<string, Route | undefined>,
    download: await import(paths.download) as Record<string, Route | undefined>,
  }
}

const request = (path: string, method: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key)).sort()

describe('mobile DG profile routes (batch 6)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const { document, upload, download } = await routes()
    expect(methods(document)).toEqual(['DELETE', 'GET', 'POST'])
    expect(methods(upload)).toEqual(['POST'])
    expect(methods(download)).toEqual(['GET'])
  })

  it('refuse a request without a signed-in member (401) before touching the document', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const { document, upload, download } = await routes()
    for (const [route, method] of [[document, 'GET'], [document, 'POST'], [document, 'DELETE'], [upload, 'POST'], [download, 'GET']] as const) {
      expect((await route[method]!(request('profile/dg-profile', method), undefined)).status).toBe(401)
    }
    for (const call of [mocks.get, mocks.confirmUpload, mocks.remove, mocks.prepareUpload, mocks.download]) expect(call).not.toHaveBeenCalled()
  })

  it('pass the signed-in member (and the request where there is a body)', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const { document, upload, download } = await routes()
    expect((await document.GET!(request('profile/dg-profile', 'GET'), undefined)).status).toBe(200)
    expect((await document.POST!(request('profile/dg-profile', 'POST'), undefined)).status).toBe(200)
    expect((await document.DELETE!(request('profile/dg-profile', 'DELETE'), undefined)).status).toBe(200)
    expect((await upload.POST!(request('profile/dg-profile/upload', 'POST'), undefined)).status).toBe(200)
    expect((await download.GET!(request('profile/dg-profile/download', 'GET'), undefined)).status).toBe(200)
    expect(mocks.get).toHaveBeenCalledWith(USER)
    expect(mocks.confirmUpload).toHaveBeenCalledWith(USER, expect.any(Request))
    expect(mocks.remove).toHaveBeenCalledWith(USER)
    expect(mocks.prepareUpload).toHaveBeenCalledWith(USER, expect.any(Request))
    expect(mocks.download).toHaveBeenCalledWith(USER)
  })
})
