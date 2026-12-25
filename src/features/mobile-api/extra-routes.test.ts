import { describe, expect, it, vi } from 'vitest'
import type { CommunityGroup, GroupMember } from '@/features/community/types'
import type { PublicProfile } from '@/features/profiles/types'
import { COMMUNITY_MEMBERS_LIMIT, createMobileExtraRoutes, type MobileExtraRoutesDependencies } from './extra-routes'

const viewer = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const OTHER = '0a1b2c3d-0000-4000-8000-000000000002'
const url = (path: string) => new URL(`https://seanshore.example/api/mobile/v1/${path}`)

const group = (overrides: Partial<CommunityGroup> = {}) => ({
  id: 'group-1', slug: 'deck-officers', name: 'Deck Officers', visibility: 'public', joinPolicy: 'open', memberCount: 2,
  archived: false, viewerMembership: null, ...overrides,
}) as CommunityGroup

const member = (index: number, overrides: Partial<GroupMember> = {}): GroupMember => ({
  profileId: `p-${index}`, slug: `member-${index}`, fullName: `Member ${index}`, headline: null, avatarPath: index === 1 ? 'avatars/p-1.webp' : null,
  role: index === 1 ? 'owner' : 'member', status: 'active', requestedAt: '2026-12-01T00:00:00.000Z', joinedAt: '2026-12-01T00:00:00.000Z',
  isPlatformAdmin: false, ...overrides,
})

const profile = (id: string, fullName: string) => ({
  id, slug: fullName.toLowerCase().replace(/\s+/g, '-'), fullName, headline: 'Chief Officer', rank: 'Chief Officer', location: 'Mumbai',
  avatarUrl: null, summary: 'not for lists',
}) as unknown as PublicProfile

function setup(overrides: Partial<MobileExtraRoutesDependencies> = {}) {
  const deps: MobileExtraRoutesDependencies = {
    getCommunity: vi.fn(async () => group()),
    listCommunityMembers: vi.fn(async () => [member(1), member(2)]),
    avatarUrl: vi.fn(async (path: string) => `https://media.example/${path}?signed`),
    dismissSuggestion: vi.fn(async () => undefined),
    undoDismissSuggestion: vi.fn(async () => undefined),
    countDismissal: vi.fn(),
    getProfileBySlug: vi.fn(async () => profile(OTHER, 'Asha Rao')),
    getProfilesByIds: vi.fn(async (_user, ids: string[]) => ids.map((id, index) => profile(id, `Person ${index}`))),
    getNetworkSummary: vi.fn(async () => ({ counts: { connections: 2, followers: 5, following: 1 }, isOwner: false, canViewLists: true })),
    getNetworkListIds: vi.fn(async () => ['id-a', 'id-b']),
    searchHashtags: vi.fn(async () => [{ tag: 'ballast', postCount: 12 }]),
    ...overrides,
  }
  return { routes: createMobileExtraRoutes(deps), deps }
}

describe('community members (the website’s Members tab)', () => {
  it('lists the members with the website’s roles and signed avatars, searched as the website searches', async () => {
    const { routes, deps } = setup()
    const response = await routes.communityMembers(viewer, 'deck-officers', url('communities/deck-officers/members?q=%20Rao%20'))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(deps.getCommunity).toHaveBeenCalledWith(viewer.id, 'deck-officers')
    expect(deps.listCommunityMembers).toHaveBeenCalledWith('group-1', { search: 'Rao' })
    expect(body.memberCount).toBe(2)
    expect(body.query).toBe('Rao')
    expect(body.members[0]).toEqual({
      profileId: 'p-1', slug: 'member-1', fullName: 'Member 1', headline: null, avatarUrl: 'https://media.example/avatars/p-1.webp?signed',
      role: 'owner', roleLabel: 'Owner', isPlatformAdmin: false, joinedAt: '2026-12-01T00:00:00.000Z',
    })
    expect(body.members[1].avatarUrl).toBeNull()
    expect(body.limited).toBe(false)
    expect(body.emptyMessage).toBeNull()
  })

  it('refuses a private group’s members before joining, in the website’s words, and never reads them', async () => {
    const { routes, deps } = setup({ getCommunity: vi.fn(async () => group({ visibility: 'private', joinPolicy: 'approval' })) })
    const response = await routes.communityMembers(viewer, 'deck-officers', url('communities/deck-officers/members'))
    expect(response.status).toBe(403)
    expect((await response.json()).error.message).toBe('Deck Officers is a private group. Its members are visible to members once a moderator approves your request.')
    expect(deps.listCommunityMembers).not.toHaveBeenCalled()
  })

  it('shows a private group’s members to an active member', async () => {
    const { routes } = setup({ getCommunity: vi.fn(async () => group({ visibility: 'private', viewerMembership: { status: 'active', role: 'member' } as CommunityGroup['viewerMembership'] })) })
    expect((await routes.communityMembers(viewer, 'deck-officers', url('communities/deck-officers/members'))).status).toBe(200)
  })

  it('answers 404 for a missing or archived group, and the website’s empty wording', async () => {
    expect((await setup({ getCommunity: vi.fn(async () => null) }).routes.communityMembers(viewer, 'x', url('x'))).status).toBe(404)
    expect((await setup({ getCommunity: vi.fn(async () => group({ archived: true })) }).routes.communityMembers(viewer, 'x', url('x'))).status).toBe(404)
    const empty = setup({ listCommunityMembers: vi.fn(async () => []) })
    expect((await (await empty.routes.communityMembers(viewer, 'x', url('x?q=zz'))).json()).emptyMessage).toBe('No members match “zz”.')
    expect((await (await empty.routes.communityMembers(viewer, 'x', url('x'))).json()).emptyMessage).toBe('No members yet.')
  })

  it('says when the list stops at the website’s limit, and keeps a failed avatar link out', async () => {
    const many = Array.from({ length: COMMUNITY_MEMBERS_LIMIT }, (_, index) => member(index + 10))
    const { routes } = setup({ listCommunityMembers: vi.fn(async () => many) })
    expect((await (await routes.communityMembers(viewer, 'x', url('x'))).json()).limited).toBe(true)
    const broken = setup({ avatarUrl: vi.fn(async () => { throw new Error('no signer') }) })
    expect((await (await broken.routes.communityMembers(viewer, 'x', url('x'))).json()).members[0].avatarUrl).toBeNull()
  })
})

describe('dismissing a suggested person', () => {
  it('hides the suggestion for the bearer member (kind person) and counts it, as the website does', async () => {
    const { routes, deps } = setup()
    const response = await routes.dismissSuggestion(viewer, OTHER)
    expect(await response.json()).toEqual({ profileId: OTHER, dismissed: true })
    expect(deps.dismissSuggestion).toHaveBeenCalledWith(viewer.id, OTHER)
    expect(deps.countDismissal).toHaveBeenCalledTimes(1)
  })

  it('undoes a dismissal', async () => {
    const { routes, deps } = setup()
    expect(await (await routes.undoDismissSuggestion(viewer, OTHER)).json()).toEqual({ profileId: OTHER, dismissed: false })
    expect(deps.undoDismissSuggestion).toHaveBeenCalledWith(viewer.id, OTHER)
  })

  it('refuses a bad id (400) and reports a failed save in the website’s words, never 401', async () => {
    const { routes, deps } = setup()
    expect((await routes.dismissSuggestion(viewer, 'not-an-id')).status).toBe(400)
    expect(deps.dismissSuggestion).not.toHaveBeenCalled()
    const failing = setup({ dismissSuggestion: vi.fn(async () => { throw new Error('db') }), undoDismissSuggestion: vi.fn(async () => { throw new Error('db') }) })
    const response = await failing.routes.dismissSuggestion(viewer, OTHER)
    expect(response.status).toBe(500)
    expect((await response.json()).error.message).toBe('We could not hide this suggestion. Please try again.')
    expect(failing.deps.countDismissal).not.toHaveBeenCalled()
    expect((await (await failing.routes.undoDismissSuggestion(viewer, OTHER)).json()).error.message).toBe('We could not undo that. Please try again.')
  })
})

describe('another member’s network lists', () => {
  it('lists connections by default, with the counts and only the card fields', async () => {
    const { routes, deps } = setup()
    const body = await (await routes.networkList(viewer, 'asha-rao', url('profiles/asha-rao/network'))).json()
    expect(deps.getNetworkListIds).toHaveBeenCalledWith(viewer.id, OTHER, 'connections')
    expect(deps.getProfilesByIds).toHaveBeenCalledWith(viewer, ['id-a', 'id-b'])
    expect(body.list).toBe('connections')
    expect(body.counts).toEqual({ connections: 2, followers: 5, following: 1 })
    expect(body.canViewLists).toBe(true)
    expect(Object.keys(body.people[0]).sort()).toEqual(['avatarUrl', 'fullName', 'headline', 'id', 'location', 'rank', 'slug'])
    expect(body.limited).toBe(false)
    expect(body.message).toBeNull()
  })

  it('says only the member can see the list when they chose "Only me"', async () => {
    const { routes } = setup({
      getNetworkListIds: vi.fn(async () => null),
      getNetworkSummary: vi.fn(async () => ({ counts: { connections: 2, followers: 5, following: 1 }, isOwner: false, canViewLists: false, visibility: 'only_me' as const })),
    })
    const body = await (await routes.networkList(viewer, 'asha-rao', url('profiles/asha-rao/network?list=connections'))).json()
    expect(body).toMatchObject({ canViewLists: false, people: null, message: 'Only Asha can see this list.' })
    expect(body.detail).not.toContain('Connect with')
  })

  it('reads followers and following, and refuses any other list', async () => {
    const { routes, deps } = setup()
    await routes.networkList(viewer, 'asha-rao', url('profiles/asha-rao/network?list=followers'))
    expect(deps.getNetworkListIds).toHaveBeenLastCalledWith(viewer.id, OTHER, 'followers')
    await routes.networkList(viewer, 'asha-rao', url('profiles/asha-rao/network?list=following'))
    expect(deps.getNetworkListIds).toHaveBeenLastCalledWith(viewer.id, OTHER, 'following')
    expect((await routes.networkList(viewer, 'asha-rao', url('profiles/asha-rao/network?list=blocked'))).status).toBe(400)
  })

  it('keeps the list hidden when the member’s choice hides it from this viewer, with the website’s words', async () => {
    const { routes, deps } = setup({ getNetworkListIds: vi.fn(async () => null) })
    const body = await (await routes.networkList(viewer, 'asha-rao', url('profiles/asha-rao/network?list=followers'))).json()
    expect(body).toMatchObject({
      canViewLists: false, people: null, message: 'Only Asha’s connections can see this list.',
      detail: 'Signed-in members can see how many connections and followers someone has. Connect with Asha to see who is in their network.',
    })
    expect(body.counts).toEqual({ connections: 2, followers: 5, following: 1 })
    expect(deps.getProfilesByIds).not.toHaveBeenCalled()
  })

  it('answers 404 for a profile the website would not show, and the website’s empty wording', async () => {
    expect((await setup({ getProfileBySlug: vi.fn(async () => null) }).routes.networkList(viewer, 'x', url('x'))).status).toBe(404)
    const empty = setup({ getNetworkListIds: vi.fn(async () => []) })
    expect((await (await empty.routes.networkList(viewer, 'asha-rao', url('x?list=followers'))).json()).message).toBe('Nobody follows Asha yet.')
    expect(empty.deps.getProfilesByIds).not.toHaveBeenCalled()
  })
})

describe('hashtag suggestions', () => {
  it('passes the typed text (trimmed, 64 characters at most) and returns tag and post count', async () => {
    const { routes, deps } = setup()
    const body = await (await routes.hashtagSuggestions(viewer, url(`hashtags?q=%20${'b'.repeat(80)}`))).json()
    expect(deps.searchHashtags).toHaveBeenCalledWith('b'.repeat(64))
    expect(body).toEqual({ hashtags: [{ tag: 'ballast', postCount: 12 }] })
  })

  it('offers no suggestions when the lookup fails, as the website does', async () => {
    const { routes } = setup({ searchHashtags: vi.fn(async () => { throw new Error('db') }) })
    const response = await routes.hashtagSuggestions(viewer, url('hashtags?q=ba'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ hashtags: [] })
  })
})
