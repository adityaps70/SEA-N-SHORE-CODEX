import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Batch 8: certificates work for the member behind the bearer token alone (every cookie-bound read throws here). */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    verifyMobileRequest: vi.fn(),
    listForLearner: vi.fn(async () => []),
    listForProfile: vi.fn(async () => []),
    setHiddenFromProfile: vi.fn(async () => true),
    learnerCertificatePdf: vi.fn(async () => ({ bytes: new Uint8Array([37]), fileName: 'SNS-1.pdf' })),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/learning/certificate-repository', () => ({
  certificateRepository: { listForLearner: mocks.listForLearner, listForProfile: mocks.listForProfile, setHiddenFromProfile: mocks.setHiddenFromProfile },
}))
vi.mock('@/features/learning/certificate-download', () => ({ learnerCertificatePdf: mocks.learnerCertificatePdf }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const USER = { id: '00000000-0000-4000-8000-0000000000a1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '22222222-2222-4222-8222-222222222222'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route>
const BASE = '@/app/api/mobile/v1/learn/certificates'
const request = (method = 'GET', body?: unknown) => new Request('https://seanshore.example/api/mobile/v1/learn/certificates', {
  method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
})
const params = { params: Promise.resolve({ id: ID }) }

describe('production certificates (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
  })

  it('lists, downloads and changes visibility for the member behind the bearer token', async () => {
    const list = await import(`${BASE}/route`) as Module
    expect((await list.GET!(request(), undefined)).status).toBe(200)
    expect(mocks.listForLearner).toHaveBeenCalledWith(USER.id)
    expect(mocks.listForProfile).toHaveBeenCalledWith(USER.id, { includeHidden: true })
    const pdf = await import(`${BASE}/[id]/pdf/route`) as Module
    expect((await pdf.GET!(request(), params)).status).toBe(200)
    expect(mocks.learnerCertificatePdf).toHaveBeenCalledWith(USER.id, ID)
    const visibility = await import(`${BASE}/[id]/visibility/route`) as Module
    expect((await visibility.POST!(request('POST', { hidden: true }), params)).status).toBe(200)
    expect(mocks.setHiddenFromProfile).toHaveBeenCalledWith(USER.id, ID, true)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
