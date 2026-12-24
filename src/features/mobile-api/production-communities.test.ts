import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Communities (batch 4), production wiring: every route works for the member behind the bearer token with no website
 * cookie session. requireAwsUser throws here as it would for an app request, and so does the website's platform-admin
 * check (it reads the admin MFA of the cookie session); the website's real community service and suggestions code run
 * against a fake community repository.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = () => { throw new AwsAuthenticationRequiredError('no cookie session') }
  const GROUP_ID = '22222222-2222-4222-8222-222222222222'
  const baseGroup = {
    id: GROUP_ID, slug: 'deck-officers', name: 'Deck Officers', description: 'For deck officers.', rules: 'Be kind.',
    coverUrl: '/api/community-media/x/cover?v=1', iconUrl: null, icon: null, visibility: 'public', joinPolicy: 'approval',
    memberCount: 3, archived: false, createdBy: 'someone', ownerOrganization: null, viewerMembership: null as null | { role: string; status: string },
    category: null, recentPostCount: 0,
  }
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    GROUP_ID,
    baseGroup,
    requireAwsUser: vi.fn(async () => noCookie()),
    platformAdmin: vi.fn(async () => noCookie()),
    isRankingEnabled: vi.fn(async () => true),
    query: vi.fn(async () => [{ id: GROUP_ID, cover_path: 'communities/x/cover.webp', icon_path: null }]),
    getFeedPage: vi.fn(async () => ({ posts: [], nextCursor: null })),
    feedQueriesFor: vi.fn(),
    repository: {
      getBySlug: vi.fn(),
      getById: vi.fn(),
      listViewerGroups: vi.fn(async () => []),
      browseDirectory: vi.fn(async () => ({ groups: [], total: 0 })),
      listBySlugs: vi.fn(async () => []),
      getSuggestionSignals: vi.fn(async () => ({ rank: null, vesselTypes: [], persona: null })),
      listSuggestedGroups: vi.fn(async () => []),
      upsertJoin: vi.fn(async () => undefined),
      activateMembership: vi.fn(async () => undefined),
      insertAuditEvent: vi.fn(async () => undefined),
      listAdminIds: vi.fn(async () => ['33333333-3333-4333-8333-333333333333']),
      upsertNotification: vi.fn(async () => undefined),
      deleteMembership: vi.fn(async () => undefined),
      deleteNotification: vi.fn(async () => undefined),
    },
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.requireAwsUser,
  getAwsVerifiedUser: mocks.requireAwsUser,
}))
vi.mock('@/features/admin/mfa-gate', () => ({ canUsePlatformAdminAuthority: mocks.platformAdmin }))
vi.mock('@/lib/db/client', () => ({ query: mocks.query, withTransaction: vi.fn(async () => mocks.noCookie()) }))
vi.mock('@/features/community/repository', async (importOriginal) => ({
  ...await importOriginal<object>(),
  communityRepository: mocks.repository,
}))
vi.mock('@/features/community/category-repository', async (importOriginal) => ({
  ...await importOriginal<object>(),
  communityCategoryRepository: { listDirectoryChips: vi.fn(async () => []), findBySlug: vi.fn(async () => null), canAssign: vi.fn(async () => false) },
}))
vi.mock('@/features/ranking/switches', () => ({ isRankingEnabled: mocks.isRankingEnabled }))
vi.mock('@/features/jobs/repository', () => ({ jobsRepository: { getCandidateProfile: vi.fn(async () => null) } }))
vi.mock('@/features/feed/queries', () => ({ feedQueriesFor: mocks.feedQueriesFor }))
vi.mock('@/lib/images/media-image-src', () => ({ createMediaImageSrc: vi.fn(async (key: string) => `https://cdn.example/${key}`) }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`, { headers: { authorization: 'Bearer t' } })

describe('production app communities (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.feedQueriesFor.mockImplementation(() => ({ getFeedPage: mocks.getFeedPage }))
    mocks.repository.getBySlug.mockResolvedValue({ ...mocks.baseGroup })
    mocks.repository.getById.mockResolvedValue({ ...mocks.baseGroup })
  })

  it('serves the Communities page with the website’s personalised suggestions for the bearer member', async () => {
    const { mobileCommunities } = await import('./production-communities')
    const response = await mobileCommunities.list(USER, get('communities'))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ view: 'discover', mine: [], suggested: [], popular: [] })
    expect(mocks.isRankingEnabled).toHaveBeenCalledWith('suggestions', USER.id)
    expect(mocks.repository.listSuggestedGroups).toHaveBeenCalledWith(USER.id, expect.objectContaining({ limit: 6 }))
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('shows a community with its banner as a signed link', async () => {
    const { mobileCommunities } = await import('./production-communities')
    const response = await mobileCommunities.detail(USER, 'deck-officers')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ community: { id: mocks.GROUP_ID, coverUrl: 'https://cdn.example/communities/x/cover.webp', iconUrl: null } })
    expect(mocks.repository.getBySlug).toHaveBeenCalledWith(USER.id, 'deck-officers')
    const [sql, values] = mocks.query.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toMatch(/select id, cover_path, icon_path from public\.community_groups where id = any\(\$1::uuid\[\]\)/)
    expect(values).toEqual([[mocks.GROUP_ID]])
  })

  it('reads the group’s posts with the bearer member’s feed', async () => {
    const { mobileCommunities } = await import('./production-communities')
    const response = await mobileCommunities.posts(USER, 'deck-officers', get('communities/deck-officers/posts'))
    expect(response.status).toBe(200)
    expect(mocks.feedQueriesFor).toHaveBeenCalledWith(USER)
    expect(mocks.getFeedPage).toHaveBeenCalledWith({ groupId: mocks.GROUP_ID })
  })

  it('asks to join an approval community through the website’s service, without the cookie-bound admin check', async () => {
    const { mobileCommunities } = await import('./production-communities')
    const response = await mobileCommunities.join(USER, 'deck-officers')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'pending' })
    expect(mocks.repository.upsertJoin).toHaveBeenCalledWith(mocks.GROUP_ID, USER.id, 'pending')
    expect(mocks.repository.upsertNotification).toHaveBeenCalledTimes(1)
    expect(mocks.platformAdmin).not.toHaveBeenCalled()
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('answers a removed member with 403, never 401', async () => {
    mocks.repository.getById.mockResolvedValue({ ...mocks.baseGroup, viewerMembership: { role: 'member', status: 'removed' } })
    const { mobileCommunities } = await import('./production-communities')
    const response = await mobileCommunities.join(USER, 'deck-officers')
    expect(response.status).toBe(403)
    expect(mocks.repository.upsertJoin).not.toHaveBeenCalled()
  })

  it('leaves through the website’s service', async () => {
    mocks.repository.getById.mockResolvedValue({ ...mocks.baseGroup, viewerMembership: { role: 'member', status: 'active' } })
    const { mobileCommunities } = await import('./production-communities')
    const response = await mobileCommunities.leave(USER, 'deck-officers')
    expect(response.status).toBe(200)
    expect(mocks.repository.deleteMembership).toHaveBeenCalledWith(mocks.GROUP_ID, USER.id)
  })
})
