import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 3 (Blocked & muted): the production wiring (features/mobile-api/production-blocked.ts) through the real routes
 * and the website's real repositories, for a member signed in with a bearer token and no website cookie session. Only
 * the database and photo signing are replaced; every cookie-bound read throws, as it would for an app request.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  return {
    AwsAuthenticationRequiredError,
    noCookie: vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') }),
    verifyMobileRequest: vi.fn(),
    query: vi.fn(),
    sign: vi.fn(async (key: string) => `https://cdn.example/${key}?signed`),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/lib/db/client', () => ({ query: mocks.query }))
vi.mock('@/lib/images/media-image-src', () => ({ createMediaImageSrc: mocks.sign }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const BLOCKED = '22222222-2222-4222-8222-222222222222'
const MUTE = '33333333-3333-4333-8333-333333333333'
type Route = (request: Request, context: unknown) => Promise<Response>
const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })

describe('production Blocked & muted (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.query.mockImplementation(async (text: string) => {
      if (text.includes('from public.user_blocks')) {
        return [{ id: BLOCKED, full_name: 'Placeholder Member', slug: 'placeholder.member', headline: 'Chief Officer', avatar_path: 'avatars/b.webp', account_status: 'active', blocked_at: new Date('2026-12-20T10:00:00.000Z') }]
      }
      if (text.includes('from public.user_mutes')) {
        return [{ id: MUTE, created_at: new Date('2026-12-19T10:00:00.000Z'), kind: 'person', name: 'Another Member', slug: 'another.member', subtitle: 'Bosun' }]
      }
      if (text.includes('delete from public.user_mutes')) return [{ id: MUTE }]
      return []
    })
  })

  it('GET /network/blocked lists the bearer member’s blocks and mutes', async () => {
    const { GET } = await import('@/app/api/mobile/v1/network/blocked/route') as unknown as { GET: Route }
    const response = await GET(request('network/blocked'), undefined)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.blocked).toEqual([{ id: BLOCKED, slug: 'placeholder.member', fullName: 'Placeholder Member', headline: 'Chief Officer', avatarUrl: 'https://cdn.example/avatars/b.webp?signed', blockedAt: '2026-12-20T10:00:00.000Z' }])
    expect(body.muted).toEqual([{ id: MUTE, kind: 'person', name: 'Another Member', slug: 'another.member', subtitle: 'Bosun', mutedAt: '2026-12-19T10:00:00.000Z' }])
    // Both reads are keyed to the member behind the token.
    for (const [, values] of mocks.query.mock.calls) expect((values as unknown[])[0]).toBe(USER.id)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('DELETE /network/muted/:id deletes only the bearer member’s own row', async () => {
    const { DELETE } = await import('@/app/api/mobile/v1/network/muted/[muteId]/route') as unknown as { DELETE: Route }
    const response = await DELETE(request(`network/muted/${MUTE}`, 'DELETE'), { params: Promise.resolve({ muteId: MUTE }) })
    expect(response.status).toBe(200)
    const [text, values] = mocks.query.mock.calls.at(-1)!
    expect(text).toMatch(/delete from public\.user_mutes where id = \$1 and viewer_id = \$2/)
    expect(values).toEqual([MUTE, USER.id])
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('answers 404 (never 401) when the entry isn’t the member’s', async () => {
    mocks.query.mockResolvedValue([])
    const { DELETE } = await import('@/app/api/mobile/v1/network/muted/[muteId]/route') as unknown as { DELETE: Route }
    expect((await DELETE(request(`network/muted/${MUTE}`, 'DELETE'), { params: Promise.resolve({ muteId: MUTE }) })).status).toBe(404)
  })
})
