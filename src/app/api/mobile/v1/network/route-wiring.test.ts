import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  list: vi.fn(async () => Response.json({ tab: 'discover', people: [] })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/mobile-api/production-network', () => ({ mobileNetwork: { list: mocks.list } }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })

async function route() {
  const path = './route'
  return await import(path) as Record<string, Route | undefined>
}

describe('mobile network list route (H1)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('offers only GET, and only to a signed-in member', async () => {
    const r = await route()
    expect(Object.keys(r).filter((key) => /^[A-Z]+$/.test(key))).toEqual(['GET'])
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })
    expect((await r.GET!(request('network?tab=discover&section=mutual'), undefined)).status).toBe(401)
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('passes the member and the request (tab, section, sort) through', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    const r = await route()
    const req = request('network?tab=connections&sort=name')
    await r.GET!(req, undefined)
    expect(mocks.list).toHaveBeenCalledWith(USER, req)
  })

  it('production wiring uses the member-taking suggestions and switch, never the cookie-bound ones', () => {
    const wiring = readFileSync(join(process.cwd(), 'src/features/mobile-api/production-network.ts'), 'utf8')
    expect(wiring).toMatch(/import \{ getNetworkHubFor, getPeopleSuggestionsFor \} from '@\/features\/network\/queries'/)
    expect(wiring).toMatch(/enabled: \(profileId\) => isRankingEnabled\('people', profileId\),/)
    expect(wiring).toMatch(/suggestions: \(user, limit, section\) => getPeopleSuggestionsFor\(user, limit, section\),/)
    expect(wiring.replace(/^\s*\/\/.*$/gm, '')).not.toMatch(/isPeopleRankingEnabled|getPeopleSuggestions\b|getNetworkHub\b/)
  })
})
