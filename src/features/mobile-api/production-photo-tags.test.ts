import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 6 (photo tags): the candidate search and tag removal work for the member behind the bearer token with no
 * website cookie session. The website's server actions (features/feed/photo-tag-actions.ts) use the cookie-bound
 * getNetworkHub, getAwsNetworkProfiles and requireAwsUser, which throw here as they would for an app request (the app
 * would be signed out on 401); the wiring uses getNetworkHubFor(user) and profileQueriesFor(user) instead.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    requireAwsUser: noCookie(),
    getNetworkHub: noCookie(),
    cookieNetworkProfiles: noCookie(),
    getNetworkHubFor: vi.fn(),
    getAwsNetworkProfiles: vi.fn(),
    profileQueriesFor: vi.fn(),
    deletePhotoTag: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError, requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/network/queries', () => ({ getNetworkHub: mocks.getNetworkHub, getNetworkHubFor: mocks.getNetworkHubFor }))
vi.mock('@/features/profiles/aws-queries', () => ({ profileQueriesFor: mocks.profileQueriesFor, getAwsNetworkProfiles: mocks.cookieNetworkProfiles }))
vi.mock('@/features/feed/repository', () => ({ feedRepository: { deletePhotoTag: mocks.deletePhotoTag } }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const POST_ID = '55555555-5555-4555-8555-555555555555'
const MEDIA_ID = '66666666-6666-4666-8666-666666666666'
const connection = { id: '22222222-2222-4222-8222-222222222222', slug: 'officer-lee', fullName: 'Officer Lee', avatarUrl: null, rank: null, currentCompany: null, headline: null }

describe('production photo tags (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getNetworkHubFor.mockResolvedValue({ profiles: [connection] })
    mocks.getAwsNetworkProfiles.mockResolvedValue([])
    mocks.profileQueriesFor.mockImplementation(() => ({ getAwsNetworkProfiles: mocks.getAwsNetworkProfiles }))
    mocks.deletePhotoTag.mockResolvedValue(true)
  })

  it('searches the bearer member’s connections and people', async () => {
    const { mobilePhotoTags } = await import('./production-photo-tags')
    const response = await mobilePhotoTags.candidates(USER, new Request('https://seanshore.example/api/mobile/v1/posts/photo-tag-candidates?q=lee'))
    expect(response.status).toBe(200)
    expect(((await response.json()) as { candidates: Array<{ id: string; connected: boolean }> }).candidates).toEqual([expect.objectContaining({ id: connection.id, connected: true })])
    expect(mocks.getNetworkHubFor).toHaveBeenCalledWith(USER, 'connections', 'lee')
    expect(mocks.profileQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.getAwsNetworkProfiles).toHaveBeenCalledWith(8, 'lee')
    expect(mocks.getNetworkHub).not.toHaveBeenCalled()
    expect(mocks.cookieNetworkProfiles).not.toHaveBeenCalled()
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('removes a tag as the bearer member through the website’s repository', async () => {
    const { mobilePhotoTags } = await import('./production-photo-tags')
    const response = await mobilePhotoTags.remove(USER, POST_ID, MEDIA_ID, new Request(`https://seanshore.example/api/mobile/v1/posts/${POST_ID}/photo-tags/${MEDIA_ID}`, { method: 'DELETE' }))
    expect(response.status).toBe(200)
    expect(mocks.deletePhotoTag).toHaveBeenCalledWith(USER.id, POST_ID, MEDIA_ID, USER.id)
    mocks.deletePhotoTag.mockResolvedValueOnce(false)
    const refused = await mobilePhotoTags.remove(USER, POST_ID, MEDIA_ID, new Request(`https://seanshore.example/x?profileId=${connection.id}`, { method: 'DELETE' }))
    expect(refused.status).toBe(403)
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })
})
