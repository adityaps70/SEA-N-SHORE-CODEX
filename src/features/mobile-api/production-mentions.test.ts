import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 6 (@mentions): GET /mentions works for the member behind the bearer token with no website cookie session. The
 * website's mention search action (features/feed/mention-actions.ts) uses the cookie-bound people search
 * (getAwsNetworkProfiles), which throws here as it would for an app request (the app would be signed out on 401). The
 * wiring uses profileQueriesFor(user) instead, so blocks and privacy are the member's own.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  return {
    AwsAuthenticationRequiredError,
    requireAwsUser: noCookie(),
    cookieNetworkProfiles: noCookie(),
    getAwsNetworkProfiles: vi.fn(async () => [{ id: 'p1', slug: 'placeholder-member', fullName: 'Placeholder Member', avatarUrl: null, headline: null, rank: null, currentCompany: null }]),
    profileQueriesFor: vi.fn(),
    searchMentionableOrganizations: vi.fn(async () => []),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError, requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/profiles/aws-queries', () => ({ profileQueriesFor: mocks.profileQueriesFor, getAwsNetworkProfiles: mocks.cookieNetworkProfiles }))
vi.mock('@/features/organizations/mention-search-repository', () => ({
  organizationMentionSearchRepository: { searchMentionableOrganizations: mocks.searchMentionableOrganizations },
}))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }

describe('production mention search (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.profileQueriesFor.mockImplementation(() => ({ getAwsNetworkProfiles: mocks.getAwsNetworkProfiles }))
  })

  it('searches people as the bearer member and organizations by name', async () => {
    const { mobileMentions } = await import('./production-mentions')
    const response = await mobileMentions.search(USER, new Request('https://seanshore.example/api/mobile/v1/mentions?q=pla'))
    expect(response.status).toBe(200)
    expect(((await response.json()) as { members: unknown[] }).members).toHaveLength(1)
    expect(mocks.profileQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.getAwsNetworkProfiles).toHaveBeenCalledWith(8, 'pla')
    expect(mocks.searchMentionableOrganizations).toHaveBeenCalledWith('pla', 5)
    expect(mocks.cookieNetworkProfiles).not.toHaveBeenCalled()
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })
})
