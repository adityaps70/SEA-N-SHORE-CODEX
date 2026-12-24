import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { CommunityServiceErrorCode } from '@/features/community/service'
import type { CommunityGroup } from '@/features/community/types'
import type { FeedPost } from '@/features/feed/types'
import { createMobileCommunities, decodeCommunityNext, encodeCommunityNext, MOBILE_COMMUNITY_PAGE_SIZE } from './communities'

const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const GROUP_ID = '00000000-0000-4000-8000-0000000000a1'
const OTHER_ID = '00000000-0000-4000-8000-0000000000a2'
const CURSOR = { createdAt: '2026-12-18T08:00:00.000Z', id: '00000000-0000-4000-8000-0000000000c1' }

class FakeServiceError extends Error {
  constructor(readonly code: CommunityServiceErrorCode) { super(code) }
}

function group(overrides: Partial<CommunityGroup> = {}): CommunityGroup {
  return {
    id: GROUP_ID, slug: 'deck-officers', name: 'Deck Officers', description: 'For deck officers.', rules: 'Be kind.',
    coverUrl: null, iconUrl: null, icon: 'UsersRound', visibility: 'public', joinPolicy: 'open', memberCount: 12, archived: false,
    createdBy: member.id, ownerOrganization: null, viewerMembership: null, category: null, recentPostCount: 3,
    ...overrides,
  } as CommunityGroup
}

const post = { id: '00000000-0000-4000-8000-0000000000b1', category: 'technical_discussion', body: 'Fair winds', postType: 'standard', createdAt: CURSOR.createdAt, updatedAt: CURSOR.createdAt, author: { id: member.id, slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null }, media: null, poll: null, reactionCount: 0, viewerReaction: null, likeCount: 0, viewerLiked: false, commentCount: 0, viewerSaved: false, comments: [] } as unknown as FeedPost

function setup(options: { bySlug?: CommunityGroup | null; join?: () => Promise<{ status: 'active' | 'pending' }>; leave?: () => Promise<void>; personal?: Array<CommunityGroup & { reason: string | null }> | null } = {}) {
  const getFeedPage = vi.fn(async () => ({ posts: [post], nextCursor: CURSOR }))
  const deps = {
    repository: {
      listViewerGroups: vi.fn(async () => [group({ viewerMembership: { role: 'member' as const, status: 'active' as const } })]),
      browseDirectory: vi.fn(async () => ({ groups: [group({ id: OTHER_ID, slug: 'engine-room' })], total: 30 })),
      getBySlug: vi.fn(async () => options.bySlug === undefined ? group() : options.bySlug),
    },
    categories: {
      listDirectoryChips: vi.fn(async () => [{ id: 'c1', slug: 'safety', name: 'Safety', icon: 'LifeBuoy', hidden: false, count: 4 }]),
      findBySlug: vi.fn(async (slug: string) => slug === 'safety' ? { id: 'c1', slug: 'safety', name: 'Safety', icon: null, hidden: false } : null),
    },
    service: {
      joinGroup: vi.fn(options.join ?? (async () => ({ status: 'active' as const }))),
      leaveGroup: vi.fn(options.leave ?? (async () => undefined)),
      suggestGroups: vi.fn(async () => [group({ id: '00000000-0000-4000-8000-0000000000a3', slug: 'cadets' })]),
    },
    suggestedFor: vi.fn(async () => options.personal ?? null),
    serviceErrorCode: (error: unknown) => error instanceof FakeServiceError ? error.code : null,
    feedQueriesFor: vi.fn(() => ({ getFeedPage })),
    videos: { videoUrl: () => null, posterUrls: async () => new Map() } as never,
    imageUrls: vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, { coverUrl: `https://cdn.example/${id}/cover`, iconUrl: `https://cdn.example/${id}/icon` }]))),
  }
  return { deps, getFeedPage, api: createMobileCommunities(deps) }
}

const get = (path: string) => new Request(`https://seanshore.example/api/mobile/v1/${path}`)
type Body = Record<string, unknown> & { error?: { code: string; message: string } }
const read = async (response: Response) => ({ status: response.status, body: await response.json() as Body })

describe('mobile communities list', () => {
  it('serves the Communities page: your communities, suggestions, popular and categories', async () => {
    const { api, deps } = setup()
    const { status, body } = await read(await api.list(member, get('communities')))
    expect(status).toBe(200)
    expect(body.view).toBe('discover')
    expect(body.mineTotal).toBe(1)
    expect((body.mine as Array<{ viewer: unknown }>)[0]!.viewer).toEqual({ status: 'active', role: 'member' })
    expect((body.suggested as Array<{ slug: string; reason: unknown }>).map((item) => [item.slug, item.reason])).toEqual([['cadets', null], ['engine-room', null]])
    expect((body.popular as Array<{ slug: string }>).map((item) => item.slug)).toEqual(['engine-room'])
    expect(body.categories).toEqual([{ slug: 'safety', name: 'Safety', icon: 'LifeBuoy', count: 4 }])
    expect(deps.repository.browseDirectory).toHaveBeenCalledWith(member.id, { notJoined: true, sort: 'active', limit: 12 })
    expect(deps.suggestedFor).toHaveBeenCalledWith(member, 6)
  })

  it('uses personalised suggestions, with their reason, when the website has them on', async () => {
    const { api } = setup({ personal: [{ ...group({ slug: 'family' }), reason: 'Popular with your connections' }] })
    const { body } = await read(await api.list(member, get('communities')))
    expect(body.suggested).toEqual([expect.objectContaining({ slug: 'family', reason: 'Popular with your connections' })])
  })

  it('browses the directory with the website’s search, category, join and sort, 24 a page', async () => {
    const { api, deps } = setup()
    const { body } = await read(await api.list(member, get('communities?q=%20engine%20&category=safety&join=approval&sort=members&page=2')))
    expect(deps.repository.browseDirectory).toHaveBeenCalledWith(member.id, { search: 'engine', category: 'safety', joinPolicy: 'approval', sort: 'members', limit: MOBILE_COMMUNITY_PAGE_SIZE, offset: MOBILE_COMMUNITY_PAGE_SIZE })
    expect(body).toMatchObject({ view: 'all', total: 30, page: 2, pageSize: 24 })
  })

  it('ignores unknown filters and sorts the way the website does', async () => {
    const { api, deps } = setup()
    await read(await api.list(member, get('communities?view=all&category=Nope!&join=maybe&sort=random&page=-4')))
    expect(deps.repository.browseDirectory).toHaveBeenCalledWith(member.id, { search: '', category: null, joinPolicy: null, sort: 'active', limit: 24, offset: 0 })
    expect(deps.categories.findBySlug).not.toHaveBeenCalled()
  })

  it('lists your communities, including pending requests', async () => {
    const { api } = setup()
    const { body } = await read(await api.list(member, get('communities?view=mine')))
    expect(body.view).toBe('mine')
    expect(body.communities).toHaveLength(1)
  })

  it('returns signed image links only for communities that have a photo', async () => {
    const { api, deps } = setup({ bySlug: group({ coverUrl: '/api/community-media/x/cover?v=1', iconUrl: null }) })
    const { body } = await read(await api.detail(member, 'deck-officers'))
    expect(deps.imageUrls).toHaveBeenCalledWith([GROUP_ID])
    expect(body.community).toMatchObject({ coverUrl: `https://cdn.example/${GROUP_ID}/cover`, iconUrl: null })
  })

  it('never fetches images when no community has one, and falls back to none when the lookup fails', async () => {
    const plain = setup()
    await plain.api.detail(member, 'deck-officers')
    expect(plain.deps.imageUrls).not.toHaveBeenCalled()
    const broken = setup({ bySlug: group({ coverUrl: '/x' }) })
    broken.deps.imageUrls.mockRejectedValueOnce(new Error('db'))
    const { body } = await read(await broken.api.detail(member, 'deck-officers'))
    expect(body.community).toMatchObject({ coverUrl: null })
  })
})

describe('mobile community detail and posts', () => {
  it('shows the about page and what the member can do', async () => {
    const { api } = setup({ bySlug: group({ visibility: 'private', viewerMembership: { role: 'member', status: 'pending' } }) })
    const { status, body } = await read(await api.detail(member, 'deck-officers'))
    expect(status).toBe(200)
    expect(body.community).toMatchObject({ rules: 'Be kind.', visibility: 'private', viewer: { status: 'pending', role: 'member', canSeePosts: false, canPost: false } })
  })

  it('answers 404 for a missing, archived or malformed community', async () => {
    expect((await setup({ bySlug: null }).api.detail(member, 'gone')).status).toBe(404)
    expect((await setup({ bySlug: group({ archived: true }) }).api.detail(member, 'deck-officers')).status).toBe(404)
    const bad = setup()
    expect((await bad.api.detail(member, '../etc')).status).toBe(404)
    expect(bad.deps.repository.getBySlug).not.toHaveBeenCalled()
  })

  it('pages a public community’s posts through the website’s group feed', async () => {
    const { api, getFeedPage, deps } = setup()
    const first = await read(await api.posts(member, 'deck-officers', get('communities/deck-officers/posts')))
    expect(first.status).toBe(200)
    expect(deps.feedQueriesFor).toHaveBeenCalledWith(member)
    expect(getFeedPage).toHaveBeenCalledWith({ groupId: GROUP_ID })
    expect((first.body.posts as unknown[]).length).toBe(1)
    const next = first.body.next as string
    expect(decodeCommunityNext(next)).toEqual({ groupId: GROUP_ID, cursor: CURSOR })
    await api.posts(member, 'deck-officers', get(`communities/deck-officers/posts?next=${next}`))
    expect(getFeedPage).toHaveBeenLastCalledWith({ groupId: GROUP_ID, cursor: CURSOR })
  })

  it('keeps a private community’s posts for its active members', async () => {
    const outsider = setup({ bySlug: group({ visibility: 'private' }) })
    const answer = await read(await outsider.api.posts(member, 'deck-officers', get('communities/deck-officers/posts')))
    expect(answer.status).toBe(403)
    expect(answer.body.error?.code).toBe('not_permitted')
    expect(outsider.getFeedPage).not.toHaveBeenCalled()
    const insider = setup({ bySlug: group({ visibility: 'private', viewerMembership: { role: 'member', status: 'active' } }) })
    expect((await insider.api.posts(member, 'deck-officers', get('communities/deck-officers/posts'))).status).toBe(200)
  })

  it('refuses a page link from another community or a broken one', async () => {
    const { api, getFeedPage } = setup()
    for (const next of [encodeCommunityNext(OTHER_ID, CURSOR), 'garbage', 'x'.repeat(500)]) {
      expect((await api.posts(member, 'deck-officers', get(`communities/deck-officers/posts?next=${next}`))).status).toBe(400)
    }
    expect(getFeedPage).not.toHaveBeenCalled()
  })
})

describe('mobile community join and leave', () => {
  it('joins an open community or asks to join one that needs approval', async () => {
    const open = setup()
    expect((await read(await open.api.join(member, 'deck-officers'))).body).toEqual({ status: 'active' })
    expect(open.deps.service.joinGroup).toHaveBeenCalledWith(member.id, GROUP_ID)
    const approval = setup({ join: async () => ({ status: 'pending' }) })
    expect((await read(await approval.api.join(member, 'deck-officers'))).body).toEqual({ status: 'pending' })
  })

  it('tells a removed member, with the website’s words, and never answers 401', async () => {
    const { api } = setup({ join: async () => { throw new FakeServiceError('group_join_blocked') } })
    const { status, body } = await read(await api.join(member, 'deck-officers'))
    expect(status).toBe(403)
    expect(body.error).toEqual({ code: 'not_permitted', message: 'You were removed from this group. Ask a moderator if you would like to rejoin.' })
  })

  it('answers 404 when the community is gone or archived', async () => {
    expect((await setup({ join: async () => { throw new FakeServiceError('group_archived') } }).api.join(member, 'deck-officers')).status).toBe(404)
    expect((await setup({ bySlug: null }).api.leave(member, 'deck-officers')).status).toBe(404)
  })

  it('leaves or withdraws a request; the owner can’t leave', async () => {
    const ok = setup()
    expect((await read(await ok.api.leave(member, 'deck-officers'))).body).toEqual({ status: null })
    expect(ok.deps.service.leaveGroup).toHaveBeenCalledWith(member.id, GROUP_ID)
    const owner = setup({ leave: async () => { throw new FakeServiceError('group_owner_protected') } })
    const { status, body } = await read(await owner.api.leave(member, 'deck-officers'))
    expect(status).toBe(403)
    expect(body.error?.message).toBe('The group owner cannot be removed or changed here.')
  })

  it('lets unexpected failures reach the route’s error handler', async () => {
    const { api } = setup({ join: async () => { throw new Error('db down') } })
    await expect(api.join(member, 'deck-officers')).rejects.toThrow('db down')
  })
})
