import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The extra routes (22 Dec) must work for the member behind the bearer token alone. An app request has no website
 * cookie session: here requireAwsUser and every cookie-bound read throw, as they would in production, and the routes
 * still answer for the bearer member.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    verifyMobileRequest: vi.fn(),
    getBySlug: vi.fn(async () => ({ id: 'group-1', slug: 'deck-officers', name: 'Deck Officers', visibility: 'public', joinPolicy: 'open', memberCount: 1, archived: false, viewerMembership: null })),
    listMembers: vi.fn(async () => [{ profileId: 'p-1', slug: 'm-1', fullName: 'Member One', headline: null, avatarPath: null, role: 'member', status: 'active', requestedAt: 'x', joinedAt: 'x', isPlatformAdmin: false }]),
    dismissSuggestion: vi.fn(async () => undefined),
    undoDismissSuggestion: vi.fn(async () => undefined),
    incrementRankingMetric: vi.fn(async () => undefined),
    profileQueriesFor: vi.fn(),
    getAwsPublicProfileBySlug: vi.fn(async () => ({ id: '0a1b2c3d-0000-4000-8000-000000000002', slug: 'asha-rao', fullName: 'Asha Rao', headline: null, rank: null, location: null, avatarUrl: null })),
    getAwsPublicProfilesByIds: vi.fn(async () => [{ id: 'id-a', slug: 'a', fullName: 'A', headline: null, rank: null, location: null, avatarUrl: null }]),
    getProfileNetworkSummary: vi.fn(async () => ({ counts: { connections: 1, followers: 0, following: 0 }, isOwner: false, canViewLists: true })),
    getProfileNetworkListIds: vi.fn(async () => ['id-a']),
    searchHashtags: vi.fn(async () => [{ tag: 'ballast', postCount: 3 }]),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/community/repository', () => ({ communityRepository: { getBySlug: mocks.getBySlug, listMembers: mocks.listMembers } }))
vi.mock('@/features/signals/repository', () => ({
  signalsRepository: { dismissSuggestion: mocks.dismissSuggestion, undoDismissSuggestion: mocks.undoDismissSuggestion },
  incrementRankingMetric: mocks.incrementRankingMetric,
}))
// The website's cookie-bound profile reads throw; only the bearer-bound profileQueriesFor(user) works.
vi.mock('@/features/profiles/aws-queries', () => ({
  profileQueriesFor: mocks.profileQueriesFor,
  getAwsPublicProfileBySlug: mocks.noCookie,
  getAwsPublicProfilesByIds: mocks.noCookie,
}))
vi.mock('@/features/profiles/profile-network-stats', () => ({
  getProfileNetworkSummary: mocks.getProfileNetworkSummary,
  getProfileNetworkListIds: mocks.getProfileNetworkListIds,
}))
vi.mock('@/features/hashtags/repository', () => ({ hashtagRepository: { searchHashtags: mocks.searchHashtags } }))
vi.mock('@/lib/images/media-image-src', () => ({ createMediaImageSrc: vi.fn(async (path: string) => `https://media.example/${path}`) }))

const USER = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const TARGET = '0a1b2c3d-0000-4000-8000-000000000003'
type Route = (request: Request, params: unknown) => Promise<Response>
const request = (path: string, method = 'GET') => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { method, headers: { authorization: 'Bearer t' } })

describe('production extra routes (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.profileQueriesFor.mockImplementation(() => ({ getAwsPublicProfileBySlug: mocks.getAwsPublicProfileBySlug, getAwsPublicProfilesByIds: mocks.getAwsPublicProfilesByIds }))
  })

  it('GET /communities/:slug/members reads the group as the bearer member sees it', async () => {
    const route = await import('@/app/api/mobile/v1/communities/[slug]/members/route') as unknown as Record<string, Route>
    const response = await route.GET!(request('communities/deck-officers/members?q=one'), { params: Promise.resolve({ slug: 'deck-officers' }) })
    expect(response.status).toBe(200)
    expect(mocks.getBySlug).toHaveBeenCalledWith(USER.id, 'deck-officers')
    expect(mocks.listMembers).toHaveBeenCalledWith('group-1', { search: 'one' })
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('POST and DELETE /network/suggestions/:id/dismiss act for the bearer member, kind person', async () => {
    const route = await import('@/app/api/mobile/v1/network/suggestions/[profileId]/dismiss/route') as unknown as Record<string, Route>
    const params = { params: Promise.resolve({ profileId: TARGET }) }
    expect((await route.POST!(request(`network/suggestions/${TARGET}/dismiss`, 'POST'), params)).status).toBe(200)
    expect(mocks.dismissSuggestion).toHaveBeenCalledWith(USER.id, 'person', TARGET)
    expect(mocks.incrementRankingMetric).toHaveBeenCalledWith('pymk.dismissed')
    expect((await route.DELETE!(request(`network/suggestions/${TARGET}/dismiss`, 'DELETE'), params)).status).toBe(200)
    expect(mocks.undoDismissSuggestion).toHaveBeenCalledWith(USER.id, 'person', TARGET)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /profiles/:slug/network reads the profile and the list for the bearer member', async () => {
    const route = await import('@/app/api/mobile/v1/profiles/[slug]/network/route') as unknown as Record<string, Route>
    const response = await route.GET!(request('profiles/asha-rao/network?list=followers'), { params: Promise.resolve({ slug: 'asha-rao' }) })
    expect(response.status).toBe(200)
    expect(mocks.profileQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.getProfileNetworkListIds).toHaveBeenCalledWith(USER.id, '0a1b2c3d-0000-4000-8000-000000000002', 'followers')
    expect(mocks.getAwsPublicProfilesByIds).toHaveBeenCalledWith(['id-a'])
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('GET /hashtags?q= answers from the hashtag repository', async () => {
    const route = await import('@/app/api/mobile/v1/hashtags/route') as unknown as Record<string, Route>
    const response = await route.GET!(request('hashtags?q=bal'), undefined)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ hashtags: [{ tag: 'ballast', postCount: 3 }] })
    expect(mocks.searchHashtags).toHaveBeenCalledWith('bal')
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })
})
