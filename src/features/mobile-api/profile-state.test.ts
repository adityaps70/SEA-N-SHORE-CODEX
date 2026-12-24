import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { RelationshipState } from '@/features/network/types'
import type { ProfileNetworkSummary } from '@/features/profiles/profile-network-links'
import type { PublicProfile } from '@/features/profiles/types'
import { createMobileProfiles } from './profiles'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const MEMBER = '00000000-0000-4000-8000-000000000002'
const CONNECTION = '00000000-0000-4000-8000-0000000000c1'

const profile = (id = MEMBER) => ({
  id, slug: 'placeholder.member', profileType: 'individual', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, coverPath: null, coverUrl: null,
  location: null, headline: null, summary: null, rank: null, currentCompany: null, currentOrganization: null, currentVessel: null,
  sailingExperienceYears: null, vesselTypes: [], tradingAreas: [], shoreCareerPreference: false, availability: null, skills: [],
}) as unknown as PublicProfile

const summary = (overrides: Partial<ProfileNetworkSummary> = {}): ProfileNetworkSummary => ({
  counts: { connections: 12, followers: 30, following: 4 }, isOwner: false, canViewLists: false, ...overrides,
})

function setup(options: { profile?: PublicProfile | null; relationship?: RelationshipState; summary?: ProfileNetworkSummary | null | Error } = {}) {
  const getAwsPublicProfileBySlug = vi.fn(async () => options.profile === undefined ? profile() : options.profile)
  const deps = {
    profileQueriesFor: vi.fn(() => ({ getAwsPublicProfileBySlug })),
    relationshipFor: vi.fn(async () => options.relationship ?? { following: false, connection: { kind: 'none' as const, connectionId: null } }),
    networkSummary: vi.fn(async () => {
      if (options.summary instanceof Error) throw options.summary
      return options.summary === undefined ? summary() : options.summary
    }),
  }
  return { deps, api: createMobileProfiles(deps) }
}

const read = async (response: Response) => await response.json() as { profile: { id: string }; relationship: unknown; network: unknown }

describe('GET /api/mobile/v1/profiles/:slug: connection state and counts (batch 3)', () => {
  it('shows the viewer’s connection and follow state with this member, read for the viewer', async () => {
    for (const relationship of [
      { following: true, connection: { kind: 'connected', connectionId: CONNECTION } },
      { following: false, connection: { kind: 'outgoing_pending', connectionId: CONNECTION } },
      { following: false, connection: { kind: 'incoming_pending', connectionId: CONNECTION } },
      { following: true, connection: { kind: 'none', connectionId: null } },
    ] as RelationshipState[]) {
      const { api, deps } = setup({ relationship })
      const body = await read(await api.bySlug(viewer, 'placeholder.member'))
      expect(deps.relationshipFor).toHaveBeenCalledWith(viewer, MEMBER)
      expect(body.relationship).toEqual(relationship)
    }
  })

  it('shows the website’s counts and whether the viewer may open the lists', async () => {
    const { api, deps } = setup({ summary: summary({ canViewLists: true }) })
    const body = await read(await api.bySlug(viewer, 'placeholder.member'))
    expect(deps.networkSummary).toHaveBeenCalledWith(viewer.id, MEMBER)
    expect(body.network).toEqual({ connections: 12, followers: 30, following: 4, isOwner: false, canViewLists: true, visibility: null, note: 'You can see these lists because you are connected.' })
  })

  it('has no relationship on the viewer’s own profile, as the website shows no buttons there', async () => {
    const { api, deps } = setup({ profile: profile(viewer.id), summary: summary({ isOwner: true, canViewLists: true }) })
    const body = await read(await api.bySlug(viewer, 'me'))
    expect(deps.relationshipFor).not.toHaveBeenCalled()
    expect(body.relationship).toBeNull()
    expect(body.network).toMatchObject({ isOwner: true, canViewLists: true })
    // The owner's own choice, and the website's note for it.
    expect(body.network).toMatchObject({ visibility: 'connections', note: 'Your connections can see who is in these lists. Other members see only the numbers.' })
  })

  it('sends the owner their own "Who can see my connections" choice, and visitors only the note it gives them', async () => {
    const own = setup({ profile: profile(viewer.id), summary: summary({ isOwner: true, canViewLists: true, visibility: 'only_me' }) })
    expect((await read(await own.api.bySlug(viewer, 'me'))).network).toMatchObject({ visibility: 'only_me', note: 'Only you can see who is in these lists. Other members see only the numbers.' })
    const everyone = setup({ profile: profile(viewer.id), summary: summary({ isOwner: true, canViewLists: true, visibility: 'everyone' }) })
    expect((await read(await everyone.api.bySlug(viewer, 'me'))).network).toMatchObject({ visibility: 'everyone', note: 'All Sea N Shore members can see who is in these lists.' })
    const visitor = setup({ summary: summary({ canViewLists: true, visibility: 'everyone' }) })
    const network = (await read(await visitor.api.bySlug(viewer, 'asha'))).network as Record<string, unknown>
    expect(network.visibility).toBeNull()
    expect(network.note).toMatch(/lets all Sea N Shore members see who is in these lists\.$/)
    expect(network.note).not.toContain('because you are connected')
  })

  it('shows no counts when they can’t be read, as the website does, and keeps the profile', async () => {
    const { api } = setup({ summary: new Error('database down') })
    const response = await api.bySlug(viewer, 'placeholder.member')
    expect(response.status).toBe(200)
    const body = await read(response)
    expect(body.network).toBeNull()
    expect(body.profile.id).toBe(MEMBER)
  })

  it('reads nothing more for a profile the website wouldn’t show (blocked, suspended, not onboarded)', async () => {
    const { api, deps } = setup({ profile: null })
    expect((await api.bySlug(viewer, 'someone')).status).toBe(404)
    expect(deps.relationshipFor).not.toHaveBeenCalled()
    expect(deps.networkSummary).not.toHaveBeenCalled()
  })

  it('sends only the listed fields', async () => {
    const { api } = setup({ relationship: { following: true, connection: { kind: 'connected', connectionId: CONNECTION } } })
    const body = await read(await api.bySlug(viewer, 'placeholder.member'))
    // Part B5 added organizations and similarPeople.
    expect(Object.keys(body).sort()).toEqual(['network', 'organizations', 'profile', 'relationship', 'similarPeople'])
    expect(Object.keys(body.network as object).sort()).toEqual(['canViewLists', 'connections', 'followers', 'following', 'isOwner', 'note', 'visibility'])
  })
})
