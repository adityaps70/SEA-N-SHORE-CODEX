import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  list: vi.fn(async () => Response.json({ certificates: [] })),
  pdf: vi.fn(async () => new Response('pdf')),
  visibility: vi.fn(async () => Response.json({ hidden: true })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-certificates', () => ({ mobileCertificates: { list: mocks.list, pdf: mocks.pdf, visibility: mocks.visibility } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

async function routes() {
  const paths = { list: './route', pdf: './[id]/pdf/route', visibility: './[id]/visibility/route' }
  return {
    list: await import(paths.list) as Module,
    pdf: await import(paths.pdf) as Module,
    visibility: await import(paths.visibility) as Module,
  }
}
const request = (method = 'GET') => new Request('https://seanshore.example/api/mobile/v1/learn/certificates', { method, headers: { authorization: 'Bearer t' } })
const params = { params: Promise.resolve({ id: ID }) }
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile certificate routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect(methods(all.list)).toEqual(['GET'])
    expect(methods(all.pdf)).toEqual(['GET'])
    expect(methods(all.visibility)).toEqual(['POST'])
  })

  it('refuse a request without a signed-in member (401) before anything runs', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.list.GET!(request(), undefined)).status).toBe(401)
    expect((await all.pdf.GET!(request(), params)).status).toBe(401)
    expect((await all.visibility.POST!(request('POST'), params)).status).toBe(401)
    for (const fn of [mocks.list, mocks.pdf, mocks.visibility]) expect(fn).not.toHaveBeenCalled()
  })

  it('pass the member, the path id and the request on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    await all.list.GET!(request(), undefined)
    expect(mocks.list).toHaveBeenCalledWith(USER)
    await all.pdf.GET!(request(), params)
    expect(mocks.pdf).toHaveBeenCalledWith(USER, ID)
    const change = request('POST')
    await all.visibility.POST!(change, params)
    expect(mocks.visibility).toHaveBeenCalledWith(USER, ID, change)
  })
})
