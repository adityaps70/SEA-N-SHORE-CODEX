import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  uploads: vi.fn(async () => Response.json({ postId: 'p', uploads: [] })),
  posterUpload: vi.fn(async () => Response.json({ uploadUrl: 'u', posterPath: 'p' })),
  discardUpload: vi.fn(async () => Response.json({ discarded: true })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-create-post', () => ({
  mobileCreatePost: { uploads: mocks.uploads, posterUpload: mocks.posterUpload, discardUpload: mocks.discardUpload },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>

async function routes() {
  const paths = { uploads: './route', poster: './poster/route', discard: './discard/route' }
  return {
    uploads: await import(paths.uploads) as Record<string, Route | undefined>,
    poster: await import(paths.poster) as Record<string, Route | undefined>,
    discard: await import(paths.discard) as Record<string, Route | undefined>,
  }
}

const request = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method: 'POST', headers: { authorization: 'Bearer t' } })

describe('mobile post media upload routes (batch 6)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only POST', async () => {
    for (const route of Object.values(await routes())) {
      expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['POST'])
    }
  })

  it('refuse a request without a signed-in member (401) before signing anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const { uploads, poster, discard } = await routes()
    expect((await uploads.POST!(request('posts/uploads'), undefined)).status).toBe(401)
    expect((await poster.POST!(request('posts/uploads/poster'), undefined)).status).toBe(401)
    expect((await discard.POST!(request('posts/uploads/discard'), undefined)).status).toBe(401)
    expect(mocks.uploads).not.toHaveBeenCalled()
    expect(mocks.posterUpload).not.toHaveBeenCalled()
    expect(mocks.discardUpload).not.toHaveBeenCalled()
  })

  it('pass the signed-in member and the request to the upload steps', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const { uploads, poster, discard } = await routes()
    expect((await uploads.POST!(request('posts/uploads'), undefined)).status).toBe(200)
    expect((await poster.POST!(request('posts/uploads/poster'), undefined)).status).toBe(200)
    expect((await discard.POST!(request('posts/uploads/discard'), undefined)).status).toBe(200)
    expect(mocks.uploads).toHaveBeenCalledWith(USER, expect.any(Request))
    expect(mocks.posterUpload).toHaveBeenCalledWith(USER, expect.any(Request))
    expect(mocks.discardUpload).toHaveBeenCalledWith(USER, expect.any(Request))
  })
})
