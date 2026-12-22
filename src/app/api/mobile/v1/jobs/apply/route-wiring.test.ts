import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  state: vi.fn(async () => Response.json({ application: {} })),
  cvUpload: vi.fn(async () => Response.json({ upload: {} })),
  apply: vi.fn(async () => Response.json({ applied: true })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-job-apply', () => ({ mobileJobApply: { state: mocks.state, cvUpload: mocks.cvUpload, apply: mocks.apply } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const JOB_ID = '00000000-0000-4000-8000-000000000001'
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string, method: string) => new Request(`https://seanshore.example/api/mobile/v1/jobs/${path}`, { method, headers: { authorization: 'Bearer t' } })
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))
const params = { params: Promise.resolve({ id: JOB_ID }) }

describe('mobile job apply routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods, and only to a signed-in member, who is passed through', async () => {
    const paths = { apply: './route', state: '../[id]/application/route', upload: '../[id]/cv-upload/route' }
    const apply = await import(paths.apply) as unknown as Record<string, Route | undefined>
    const state = await import(paths.state) as unknown as Record<string, Route | undefined>
    const upload = await import(paths.upload) as unknown as Record<string, Route | undefined>
    expect([methods(apply), methods(state), methods(upload)]).toEqual([['POST'], ['GET'], ['POST']])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await apply.POST!(request('apply', 'POST'), undefined)).status).toBe(401)
    expect((await state.GET!(request(`${JOB_ID}/application`, 'GET'), params)).status).toBe(401)
    expect((await upload.POST!(request(`${JOB_ID}/cv-upload`, 'POST'), params)).status).toBe(401)
    expect(mocks.apply).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await apply.POST!(request('apply', 'POST'), undefined)
    expect(mocks.apply).toHaveBeenCalledWith(USER, expect.any(Request))
    await state.GET!(request(`${JOB_ID}/application`, 'GET'), params)
    expect(mocks.state).toHaveBeenCalledWith(USER, JOB_ID)
    await upload.POST!(request(`${JOB_ID}/cv-upload`, 'POST'), params)
    expect(mocks.cvUpload).toHaveBeenCalledWith(USER, JOB_ID, expect.any(Request))
  })
})
