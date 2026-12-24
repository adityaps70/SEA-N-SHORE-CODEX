import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  communityMembers: vi.fn(async () => Response.json({ members: [] })),
  dismissSuggestion: vi.fn(async () => Response.json({ dismissed: true })),
  undoDismissSuggestion: vi.fn(async () => Response.json({ dismissed: false })),
  networkList: vi.fn(async () => Response.json({ people: [] })),
  hashtagSuggestions: vi.fn(async () => Response.json({ hashtags: [] })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-extra-routes', () => ({
  mobileExtraRoutes: {
    communityMembers: mocks.communityMembers,
    dismissSuggestion: mocks.dismissSuggestion,
    undoDismissSuggestion: mocks.undoDismissSuggestion,
    networkList: mocks.networkList,
    hashtagSuggestions: mocks.hashtagSuggestions,
  },
}))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
const ID = '00000000-0000-4000-8000-0000000000a1'
type Route = (request: Request, params: unknown) => Promise<Response>
type Module = Record<string, Route | undefined>

async function routes() {
  const paths = {
    members: './communities/[slug]/members/route',
    dismiss: './network/suggestions/[profileId]/dismiss/route',
    network: './profiles/[slug]/network/route',
    hashtags: './hashtags/route',
  }
  return {
    members: await import(paths.members) as Module,
    dismiss: await import(paths.dismiss) as Module,
    network: await import(paths.network) as Module,
    hashtags: await import(paths.hashtags) as Module,
  }
}

const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })
const methods = (module: Module) => Object.keys(module).filter((key) => /^[A-Z]+$/.test(key)).sort()

describe('mobile extra routes', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offer only their methods', async () => {
    const all = await routes()
    expect(methods(all.members)).toEqual(['GET'])
    expect(methods(all.dismiss)).toEqual(['DELETE', 'POST'])
    expect(methods(all.network)).toEqual(['GET'])
    expect(methods(all.hashtags)).toEqual(['GET'])
  })

  it('refuse a request without a signed-in member (401) before doing anything', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    const all = await routes()
    expect((await all.members.GET!(request('communities/x/members'), { params: Promise.resolve({ slug: 'x' }) })).status).toBe(401)
    expect((await all.dismiss.POST!(request(`network/suggestions/${ID}/dismiss`, 'POST'), { params: Promise.resolve({ profileId: ID }) })).status).toBe(401)
    expect((await all.network.GET!(request('profiles/x/network'), { params: Promise.resolve({ slug: 'x' }) })).status).toBe(401)
    expect((await all.hashtags.GET!(request('hashtags?q=a'), undefined)).status).toBe(401)
    for (const handler of Object.values(mocks).slice(1)) expect(handler).not.toHaveBeenCalled()
  })

  it('pass the bearer member, the path id and the query on', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const all = await routes()
    await all.members.GET!(request('communities/deck/members?q=rao'), { params: Promise.resolve({ slug: 'deck' }) })
    expect(mocks.communityMembers).toHaveBeenCalledWith(USER, 'deck', new URL('https://seanshore.example/api/mobile/v1/communities/deck/members?q=rao'))
    await all.dismiss.POST!(request(`network/suggestions/${ID}/dismiss`, 'POST'), { params: Promise.resolve({ profileId: ID }) })
    expect(mocks.dismissSuggestion).toHaveBeenCalledWith(USER, ID)
    await all.dismiss.DELETE!(request(`network/suggestions/${ID}/dismiss`, 'DELETE'), { params: Promise.resolve({ profileId: ID }) })
    expect(mocks.undoDismissSuggestion).toHaveBeenCalledWith(USER, ID)
    await all.network.GET!(request('profiles/asha/network?list=followers'), { params: Promise.resolve({ slug: 'asha' }) })
    expect(mocks.networkList).toHaveBeenCalledWith(USER, 'asha', new URL('https://seanshore.example/api/mobile/v1/profiles/asha/network?list=followers'))
    await all.hashtags.GET!(request('hashtags?q=bal'), undefined)
    expect(mocks.hashtagSuggestions).toHaveBeenCalledWith(USER, new URL('https://seanshore.example/api/mobile/v1/hashtags?q=bal'))
  })
})
