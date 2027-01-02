import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  overview: vi.fn(async () => Response.json({})),
  invitation: vi.fn(async () => Response.json({})),
  accept: vi.fn(async () => Response.json({})),
  decline: vi.fn(async () => Response.json({})),
  stopSharing: vi.fn(async () => Response.json({})),
  acceptTerms: vi.fn(async () => Response.json({})),
  startStaffCourse: vi.fn(async () => Response.json({})),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-company-training', () => ({
  mobileCompanyTraining: { overview: mocks.overview, invitation: mocks.invitation, accept: mocks.accept, decline: mocks.decline, stopSharing: mocks.stopSharing, acceptTerms: mocks.acceptTerms, startStaffCourse: mocks.startStaffCourse },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '00000000-0000-4000-8000-0000000000a1'
type Module = Record<string, ((request: Request, params: unknown) => Promise<Response>) | undefined>

async function routes() {
  const paths = {
    overview: './route',
    stop: './[companyId]/stop-sharing/route',
    invitation: '../company-invitations/[id]/route',
    accept: '../company-invitations/[id]/accept/route',
    decline: '../company-invitations/[id]/decline/route',
  }
  return {
    overview: await import(paths.overview) as Module,
    stop: await import(paths.stop) as Module,
    invitation: await import(paths.invitation) as Module,
    accept: await import(paths.accept) as Module,
    decline: await import(paths.decline) as Module,
  }
}
const request = (method = 'GET') => new Request('https://seanshore.example/api/mobile/v1/learn/company-training', { method, headers: { authorization: 'Bearer t' } })
const byId = { params: Promise.resolve({ id: ID }) }
const byCompany = { params: Promise.resolve({ companyId: ID }) }
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile company crew training routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect([all.overview, all.invitation, all.accept, all.decline, all.stop].map(methods)).toEqual([['GET'], ['GET'], ['POST'], ['POST'], ['POST']])
  })

  it('refuse a request without a signed-in member (401) before anything runs', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.overview.GET!(request(), undefined)).status).toBe(401)
    expect((await all.invitation.GET!(request(), byId)).status).toBe(401)
    expect((await all.accept.POST!(request('POST'), byId)).status).toBe(401)
    expect((await all.decline.POST!(request('POST'), byId)).status).toBe(401)
    expect((await all.stop.POST!(request('POST'), byCompany)).status).toBe(401)
    for (const fn of [mocks.overview, mocks.invitation, mocks.accept, mocks.decline, mocks.stopSharing]) expect(fn).not.toHaveBeenCalled()
  })

  it('pass the member and the path ids on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    await all.overview.GET!(request(), undefined)
    expect(mocks.overview).toHaveBeenCalledWith(USER)
    await all.invitation.GET!(request(), byId)
    expect(mocks.invitation).toHaveBeenCalledWith(USER, ID)
    await all.accept.POST!(request('POST'), byId)
    // No body (older app builds): no consent version is passed on.
    expect(mocks.accept).toHaveBeenCalledWith(USER, ID, null)
    await all.decline.POST!(request('POST'), byId)
    expect(mocks.decline).toHaveBeenCalledWith(USER, ID)
    await all.stop.POST!(request('POST'), byCompany)
    expect(mocks.stopSharing).toHaveBeenCalledWith(USER, ID)
  })

  it('private training: accept-terms and staff course start are POST only, refuse without a member, and pass the ids on', async () => {
    const acceptPath = './[companyId]/accept-terms/route'
    const startPath = '../staff-courses/[courseId]/start/route'
    const acceptTerms = await import(acceptPath) as Module
    const start = await import(startPath) as Module
    expect([acceptTerms, start].map(methods)).toEqual([['POST'], ['POST']])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await acceptTerms.POST!(request('POST'), byCompany)).status).toBe(401)
    expect((await start.POST!(request('POST'), { params: Promise.resolve({ courseId: ID }) })).status).toBe(401)
    expect(mocks.acceptTerms).not.toHaveBeenCalled()
    expect(mocks.startStaffCourse).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await acceptTerms.POST!(request('POST'), byCompany)
    expect(mocks.acceptTerms).toHaveBeenCalledWith(USER, ID)
    await start.POST!(request('POST'), { params: Promise.resolve({ courseId: ID }) })
    expect(mocks.startStaffCourse).toHaveBeenCalledWith(USER, ID)
  })
})
