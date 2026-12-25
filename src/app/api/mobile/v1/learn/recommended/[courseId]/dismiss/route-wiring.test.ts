import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  dismiss: vi.fn(async () => Response.json({ courseId: 'c', dismissed: true })),
  undo: vi.fn(async () => Response.json({ courseId: 'c', dismissed: false })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-course-dismissal', () => ({ mobileCourseDismissal: { dismiss: mocks.dismiss, undo: mocks.undo } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const COURSE = '00000000-0000-4000-8000-0000000000c7'
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (method: string) => new Request(`https://seanshore.example/api/mobile/v1/learn/recommended/${COURSE}/dismiss`, { method, headers: { authorization: 'Bearer t' } })
const params = () => ({ params: Promise.resolve({ courseId: COURSE }) })

describe('mobile hide a recommended course route (25 Dec)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers POST (hide) and DELETE (Undo) only, to a signed-in member only, with the course id from the path', async () => {
    const route = await import('./route') as unknown as Record<string, Route | undefined>
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['POST', 'DELETE'])

    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await route.POST!(request('POST'), params())).status).toBe(401)
    expect((await route.DELETE!(request('DELETE'), params())).status).toBe(401)
    expect(mocks.dismiss).not.toHaveBeenCalled()
    expect(mocks.undo).not.toHaveBeenCalled()

    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    expect((await route.POST!(request('POST'), params())).status).toBe(200)
    expect(mocks.dismiss).toHaveBeenCalledWith(USER, COURSE)
    expect((await route.DELETE!(request('DELETE'), params())).status).toBe(200)
    expect(mocks.undo).toHaveBeenCalledWith(USER, COURSE)
  })
})
