import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  get: vi.fn(async () => Response.json({ profile: {} })),
  change: vi.fn(async () => Response.json({ profile: {} })),
  photoUpload: vi.fn(async () => Response.json({ upload: {} })),
  organizationSearch: vi.fn(async () => Response.json({ query: '', organizations: [] })),
  cv: vi.fn(async () => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } })),
  taxonomy: vi.fn(async () => Response.json({ kind: 'vessel', options: [] })),
  complete: vi.fn(async () => Response.json({ completed: true })),
  username: vi.fn(async () => Response.json({ available: true })),
  changeUsername: vi.fn(async () => Response.json({ username: 'a-member', changesLeft: 1 })),
  setup: vi.fn(async () => Response.json({ completed: false })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-profile-edit', () => ({
  mobileProfileEdit: {
    get: mocks.get, change: mocks.change, photoUpload: mocks.photoUpload,
    organizationSearch: mocks.organizationSearch, cv: mocks.cv, taxonomy: mocks.taxonomy,
  },
}))
vi.mock('@/features/mobile-api/production-onboarding', () => ({ mobileOnboarding: { complete: mocks.complete, username: mocks.username, changeUsername: mocks.changeUsername, setup: mocks.setup } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string, method: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const methods = (route: Record<string, unknown>) => Object.keys(route).filter((key) => /^[A-Z]+$/.test(key))

describe('mobile edit profile routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods, and only to a signed-in member, who is passed through', async () => {
    const profile = await import('./route') as unknown as Record<string, Route | undefined>
    const upload = await import('./photo-upload/route') as unknown as Record<string, Route | undefined>
    expect(methods(profile)).toEqual(['GET', 'POST'])
    expect(methods(upload)).toEqual(['POST'])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await profile.GET!(request('profile', 'GET'), undefined)).status).toBe(401)
    expect((await profile.POST!(request('profile', 'POST'), undefined)).status).toBe(401)
    expect((await upload.POST!(request('profile/photo-upload', 'POST'), undefined)).status).toBe(401)
    expect(mocks.get).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await profile.GET!(request('profile', 'GET'), undefined)
    expect(mocks.get).toHaveBeenCalledWith(USER)
    await profile.POST!(request('profile', 'POST'), undefined)
    expect(mocks.change).toHaveBeenCalledWith(USER, expect.any(Request))
    await upload.POST!(request('profile/photo-upload', 'POST'), undefined)
    expect(mocks.photoUpload).toHaveBeenCalledWith(USER, expect.any(Request))
  })

  it('sends { action: "onboard" } to the onboarding step and every other action to the profile change', async () => {
    const profile = await import('./route') as unknown as Record<string, Route>
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const post = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/profile', {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    await profile.POST(post({ action: 'onboard', fullName: 'A Member' }), undefined)
    expect(mocks.complete).toHaveBeenCalledWith(USER, expect.any(Request))
    expect(mocks.change).not.toHaveBeenCalled()
    await profile.POST(post({ action: 'headline', headline: 'Chief Officer' }), undefined)
    expect(mocks.change).toHaveBeenCalledTimes(1)
    expect(mocks.complete).toHaveBeenCalledTimes(1)
    expect(mocks.changeUsername).not.toHaveBeenCalled()
  })

  it('sends { action: "username" } to the username change (owner, 22 Dec), with the bearer member', async () => {
    const profile = await import('./route') as unknown as Record<string, Route>
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const response = await profile.POST(new Request('https://seanshore.example/api/mobile/v1/profile', {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'username', username: 'a-member' }),
    }), undefined)
    expect(response.status).toBe(200)
    expect(mocks.changeUsername).toHaveBeenCalledWith(USER, expect.any(Request))
    expect(mocks.change).not.toHaveBeenCalled()
    expect(mocks.complete).not.toHaveBeenCalled()
  })

  it('offers the onboarding setup and the username check (GET only) to a signed-in member only', async () => {
    const onboarding = await import('../onboarding/route') as unknown as Record<string, Route | undefined>
    const username = await import('./username/route') as unknown as Record<string, Route | undefined>
    expect(methods(onboarding)).toEqual(['GET'])
    expect(methods(username)).toEqual(['GET'])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await onboarding.GET!(request('onboarding', 'GET'), undefined)).status).toBe(401)
    expect((await username.GET!(request('profile/username?u=a', 'GET'), undefined)).status).toBe(401)
    expect(mocks.setup).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await onboarding.GET!(request('onboarding', 'GET'), undefined)
    expect(mocks.setup).toHaveBeenCalledWith(USER)
    await username.GET!(request('profile/username?u=a', 'GET'), undefined)
    expect(mocks.username).toHaveBeenCalledWith(USER, expect.any(Request))
  })

  it('part B: offers the organization search, the CV and the suggestion lists (GET only) to a signed-in member only', async () => {
    const search = await import('./organization-search/route') as unknown as Record<string, Route | undefined>
    const cv = await import('./cv/route') as unknown as Record<string, Route | undefined>
    const taxonomy = await import('../taxonomy/route') as unknown as Record<string, Route | undefined>
    for (const route of [search, cv, taxonomy]) expect(methods(route)).toEqual(['GET'])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await search.GET!(request('profile/organization-search?q=ocean', 'GET'), undefined)).status).toBe(401)
    expect((await cv.GET!(request('profile/cv', 'GET'), undefined)).status).toBe(401)
    expect((await taxonomy.GET!(request('taxonomy?kind=vessel', 'GET'), undefined)).status).toBe(401)
    expect(mocks.organizationSearch).not.toHaveBeenCalled()
    expect(mocks.cv).not.toHaveBeenCalled()
    expect(mocks.taxonomy).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await search.GET!(request('profile/organization-search?q=ocean', 'GET'), undefined)
    expect(mocks.organizationSearch).toHaveBeenCalledWith(USER, expect.any(Request))
    const pdf = await cv.GET!(request('profile/cv', 'GET'), undefined)
    expect(mocks.cv).toHaveBeenCalledWith(USER)
    expect(pdf.headers.get('content-type')).toBe('application/pdf')
    await taxonomy.GET!(request('taxonomy?kind=vessel', 'GET'), undefined)
    expect(mocks.taxonomy).toHaveBeenCalledWith(USER, expect.any(Request))
  })

  it('part B: sends the new section actions (cover, identity, professional, goals) to the profile change', async () => {
    const profile = await import('./route') as unknown as Record<string, Route>
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    for (const action of ['cover', 'removeCover', 'identity', 'professional', 'goals']) {
      await profile.POST(new Request('https://seanshore.example/api/mobile/v1/profile', {
        method: 'POST',
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      }), undefined)
    }
    expect(mocks.change).toHaveBeenCalledTimes(5)
    expect(mocks.complete).not.toHaveBeenCalled()
    expect(mocks.changeUsername).not.toHaveBeenCalled()
  })

  it('25 Dec: sends { action: "addOrganization" } to the profile change (the profile text path), with the bearer member', async () => {
    const profile = await import('./route') as unknown as Record<string, Route>
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const post = () => new Request('https://seanshore.example/api/mobile/v1/profile', {
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'addOrganization', name: 'Example Shipping', organizationType: 'ship_manager', location: 'Kochi, India', country: 'IN' }),
    })
    expect((await profile.POST(post(), undefined)).status).toBe(401)
    expect(mocks.change).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    await profile.POST(post(), undefined)
    expect(mocks.change).toHaveBeenCalledWith(USER, expect.any(Request))
    expect(mocks.complete).not.toHaveBeenCalled()
    expect(mocks.changeUsername).not.toHaveBeenCalled()
  })

  it('25 Dec: the new list kinds (role, organization_type, country) go to the same taxonomy read, signed-in only', async () => {
    const taxonomy = await import('../taxonomy/route') as unknown as Record<string, Route>
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await taxonomy.GET(request('taxonomy?kind=role', 'GET'), undefined)).status).toBe(401)
    expect(mocks.taxonomy).not.toHaveBeenCalled()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    for (const kind of ['role', 'organization_type', 'country']) await taxonomy.GET(request(`taxonomy?kind=${kind}`, 'GET'), undefined)
    expect(mocks.taxonomy).toHaveBeenCalledTimes(3)
    expect(mocks.taxonomy).toHaveBeenCalledWith(USER, expect.any(Request))
  })
})
