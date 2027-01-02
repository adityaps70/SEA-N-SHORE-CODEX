import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { NetworkMemberActionResult } from '@/features/network/member-actions'
import type { NetworkHubData, NetworkProfile } from '@/features/network/types'
import { createMobileNetwork, toMobileNetworkPage, toMobileNetworkPerson } from './network'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const memberId = '00000000-0000-4000-8000-000000000002'
const connectionId = '00000000-0000-4000-8000-0000000000c1'

function person(overrides: Partial<NetworkProfile> = {}): NetworkProfile {
  return {
    id: memberId,
    slug: 'placeholder.member',
    fullName: 'Placeholder Member',
    headline: 'Second Officer',
    rank: 'second_officer',
    location: 'Mumbai',
    avatarUrl: 'https://cdn.example/a.webp',
    summary: 'Private-ish summary that the list does not need',
    relationship: { following: true, connection: { kind: 'connected', connectionId } },
    relationshipSince: '2026-12-01T00:00:00.000Z',
    ...overrides,
  } as NetworkProfile
}

function hub(overrides: Partial<NetworkHubData> = {}): NetworkHubData {
  return { tab: 'connections', profiles: [person()], receivedRequests: [], sentRequests: [], incomingRequestCount: 2, totalCount: 1, ...overrides }
}

const ok = async (): Promise<NetworkMemberActionResult> => ({ ok: true })

function setup(options: { hub?: () => Promise<NetworkHubData>; result?: NetworkMemberActionResult } = {}) {
  const action = vi.fn(async (): Promise<NetworkMemberActionResult> => options.result ?? { ok: true })
  const actions = {
    follow: vi.fn(ok), unfollow: vi.fn(ok), sendConnectionRequest: action, cancelConnectionRequest: vi.fn(ok),
    acceptConnectionRequest: vi.fn(ok), declineConnectionRequest: vi.fn(ok), removeConnection: vi.fn(ok), block: vi.fn(ok), unblock: vi.fn(ok),
  }
  const getNetworkHubFor = vi.fn(options.hub ?? (async () => hub()))
  return { network: createMobileNetwork({ getNetworkHubFor, actions }), getNetworkHubFor, actions }
}

const post = (body: unknown) => new Request('https://example.test/api/mobile/v1/network/actions', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

describe('mobile network: lists', () => {
  it('reads the website hub for the bearer member and sends only the listed fields', async () => {
    const { network, getNetworkHubFor } = setup()
    const response = await network.list(viewer, new Request('https://example.test/api/mobile/v1/network?tab=connections&q=%20anna%20'))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(getNetworkHubFor).toHaveBeenCalledWith(viewer, 'connections', 'anna', 'following')
    const body = await response.json()
    expect(body).toEqual({
      tab: 'connections',
      people: [{
        id: memberId, slug: 'placeholder.member', fullName: 'Placeholder Member', headline: 'Second Officer', rank: 'second_officer',
        location: 'Mumbai', avatarUrl: 'https://cdn.example/a.webp',
        relationship: { following: true, connection: { kind: 'connected', connectionId } },
        since: '2026-12-01T00:00:00.000Z', reason: null, canMessage: null, foundingMember: false,
      }],
      received: [], sent: [], incomingRequestCount: 2, totalCount: 1, followView: null,
    })
    expect(JSON.stringify(body)).not.toContain('summary')
  })

  it('defaults to connections and passes the followers view', async () => {
    const { network, getNetworkHubFor } = setup()
    await network.list(viewer, new Request('https://example.test/api/mobile/v1/network'))
    expect(getNetworkHubFor).toHaveBeenLastCalledWith(viewer, 'connections', '', 'following')
    await network.list(viewer, new Request('https://example.test/api/mobile/v1/network?tab=following&view=followers'))
    expect(getNetworkHubFor).toHaveBeenLastCalledWith(viewer, 'following', '', 'followers')
  })

  it('refuses an unknown tab or an overlong search before reading', async () => {
    const { network, getNetworkHubFor } = setup()
    expect((await network.list(viewer, new Request('https://example.test/api/mobile/v1/network?tab=everyone'))).status).toBe(400)
    expect((await network.list(viewer, new Request(`https://example.test/api/mobile/v1/network?q=${'a'.repeat(101)}`))).status).toBe(400)
    expect(getNetworkHubFor).not.toHaveBeenCalled()
  })

  it('answers onboarding_required when discover search needs a profile the member has not made', async () => {
    const { network } = setup({ hub: async () => { throw new Error('Complete your professional profile to discover the network.') } })
    const response = await network.list(viewer, new Request('https://example.test/api/mobile/v1/network?tab=discover&q=bosun'))
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe('onboarding_required')
  })

  it('lets other errors through to the route wrapper (500, logged there)', async () => {
    const { network } = setup({ hub: async () => { throw new Error('database down') } })
    await expect(network.list(viewer, new Request('https://example.test/api/mobile/v1/network'))).rejects.toThrow('database down')
  })

  it('maps suggestion reasons and Message access', () => {
    expect(toMobileNetworkPerson(person({ suggestionReason: '3 mutual connections', canMessage: true, relationshipSince: undefined, avatarUrl: undefined })))
      .toMatchObject({ reason: '3 mutual connections', canMessage: true, since: null, avatarUrl: null })
  })
})

describe('mobile network: People you may know (C5)', () => {
  const organisation = person({ id: '00000000-0000-4000-8000-0000000000e1', slug: 'placeholder-lines', identityRoot: 'organisation', relationship: { following: false, connection: { kind: 'none' } } } as Partial<NetworkProfile>)
  const companyProfile = person({ id: '00000000-0000-4000-8000-0000000000e2', slug: 'placeholder-shipping', profileType: 'company', relationship: { following: false, connection: { kind: 'none' } } } as Partial<NetworkProfile>)
  const member = person({ relationship: { following: false, connection: { kind: 'none' } }, relationshipSince: null, suggestionReason: '3 mutual connections' } as Partial<NetworkProfile>)

  it('leaves organisation profiles out of Discover suggestions, as every website suggestion row does', async () => {
    const { network } = setup({ hub: async () => hub({ tab: 'discover', profiles: [organisation, member, companyProfile], totalCount: 3 }) })
    const body = await (await network.list(viewer, new Request('https://example.test/api/mobile/v1/network?tab=discover'))).json() as { people: Array<{ id: string; reason: string | null }>; totalCount: number }
    expect(body.people.map((entry) => entry.id)).toEqual([memberId])
    expect(body.people[0]!.reason).toBe('3 mutual connections')
    expect(body.totalCount).toBe(1)
  })

  it('keeps everyone a Discover search finds, and every other list, as the website shows them', async () => {
    const { network } = setup({ hub: async () => hub({ tab: 'discover', profiles: [organisation, member], totalCount: 2 }) })
    const search = await (await network.list(viewer, new Request('https://example.test/api/mobile/v1/network?tab=discover&q=placeholder'))).json() as { people: unknown[]; totalCount: number }
    expect(search.people).toHaveLength(2)
    expect(search.totalCount).toBe(2)
    const following = setup({ hub: async () => hub({ tab: 'following', profiles: [organisation, member], totalCount: 2 }) })
    expect(((await (await following.network.list(viewer, new Request('https://example.test/api/mobile/v1/network?tab=following'))).json()) as { people: unknown[] }).people).toHaveLength(2)
  })

  it('answers exactly as before when no organisation is suggested (old app builds)', async () => {
    const data = hub({ tab: 'discover', profiles: [member], totalCount: 1 })
    const { network } = setup({ hub: async () => data })
    const body = await (await network.list(viewer, new Request('https://example.test/api/mobile/v1/network?tab=discover'))).json()
    const before = JSON.parse(JSON.stringify(toMobileNetworkPage(data)))
    // Only H1's added fields (no grouping here, so no sections and `more` is `people`) are new.
    expect(body).toEqual({ ...before, sections: [], more: before.people })
  })
})

describe('mobile network: actions', () => {
  it('runs each action as the bearer member', async () => {
    const { network, actions } = setup()
    const cases: Array<[unknown, keyof typeof actions, string]> = [
      [{ action: 'follow', targetId: memberId }, 'follow', memberId],
      [{ action: 'unfollow', targetId: memberId }, 'unfollow', memberId],
      [{ action: 'connect', targetId: memberId }, 'sendConnectionRequest', memberId],
      [{ action: 'block', targetId: memberId }, 'block', memberId],
      [{ action: 'unblock', targetId: memberId }, 'unblock', memberId],
      [{ action: 'cancel', connectionId }, 'cancelConnectionRequest', connectionId],
      [{ action: 'accept', connectionId }, 'acceptConnectionRequest', connectionId],
      [{ action: 'decline', connectionId }, 'declineConnectionRequest', connectionId],
      [{ action: 'remove', connectionId }, 'removeConnection', connectionId],
    ]
    for (const [body, method, id] of cases) {
      const response = await network.act(viewer, post(body))
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: true })
      expect(actions[method]).toHaveBeenLastCalledWith(viewer.id, id)
    }
  })

  it('refuses unknown actions, wrong id kinds, extra fields and malformed ids', async () => {
    const { network, actions } = setup()
    for (const body of [
      { action: 'delete', targetId: memberId },
      { action: 'accept', targetId: memberId },
      { action: 'follow', targetId: memberId, actorId: viewer.id },
      { action: 'follow', targetId: 'not-a-uuid' },
    ]) {
      const response = await network.act(viewer, post(body))
      expect(response.status).toBe(400)
    }
    expect(Object.values(actions).every((fn) => fn.mock.calls.length === 0)).toBe(true)
  })

  it.each([
    ['network_request_exists', 409, 'conflict'],
    ['network_already_connected', 409, 'conflict'],
    ['network_connection_request_limit', 429, 'limit_reached'],
    ['network_connection_request_cooldown', 429, 'limit_reached'],
    ['network_interaction_unavailable', 403, 'not_permitted'],
    ['network_self_interaction', 403, 'not_permitted'],
    [null, 503, 'temporarily_unavailable'],
  ])('answers %s as %i %s with the website’s message', async (code, status, mobileCode) => {
    const { network } = setup({ result: { ok: false, code, error: 'Website message.' } })
    const response = await network.act(viewer, post({ action: 'connect', targetId: memberId }))
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error: { code: mobileCode, message: 'Website message.' } })
  })
})
