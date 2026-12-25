import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { NetworkMemberActionResult } from '@/features/network/member-actions'
import type { NetworkHubData, NetworkProfile } from '@/features/network/types'
import type { PeopleSection } from '@/features/ranking/people-scorer'
import { createMobileNetwork } from './network'

/** H1: the website's grouped Discover, one section's list, and the connections sort (app/(app)/network/page.tsx). */
const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const NONE = { following: false, connection: { kind: 'none' as const, connectionId: null } }

function person(id: string, fullName = `Member ${id}`, overrides: Partial<NetworkProfile> = {}): NetworkProfile {
  return { id, slug: `member-${id}`, fullName, headline: null, rank: null, location: null, avatarUrl: null, relationship: NONE, ...overrides } as NetworkProfile
}

const mobile = (profile: NetworkProfile) => expect.objectContaining({ id: profile.id, fullName: profile.fullName })
const ok = async (): Promise<NetworkMemberActionResult> => ({ ok: true })

function setup(options: {
  hub?: NetworkHubData
  enabled?: boolean | 'fails'
  sections?: Partial<Record<PeopleSection, NetworkProfile[] | 'fails'>>
  grouping?: false
} = {}) {
  const actions = {
    follow: vi.fn(ok), unfollow: vi.fn(ok), sendConnectionRequest: vi.fn(ok), cancelConnectionRequest: vi.fn(ok),
    acceptConnectionRequest: vi.fn(ok), declineConnectionRequest: vi.fn(ok), removeConnection: vi.fn(ok), block: vi.fn(ok), unblock: vi.fn(ok),
  }
  const getNetworkHubFor = vi.fn(async () => options.hub ?? { tab: 'discover' as const, profiles: [], receivedRequests: [], sentRequests: [], incomingRequestCount: 1, totalCount: 0 })
  const enabled = vi.fn(async () => {
    if (options.enabled === 'fails') throw new Error('switch down')
    return options.enabled ?? true
  })
  const suggestions = vi.fn(async (_user: AwsVerifiedUser, _limit: number, section: PeopleSection) => {
    const list = options.sections?.[section] ?? []
    if (list === 'fails') throw new Error('section down')
    return list
  })
  const network = createMobileNetwork({ getNetworkHubFor, actions, ...(options.grouping === false ? {} : { grouping: { enabled, suggestions } }) })
  return { network, getNetworkHubFor, enabled, suggestions }
}

const list = async (network: ReturnType<typeof createMobileNetwork>, query: string) => {
  const response = await network.list(viewer, new Request(`https://example.test/api/mobile/v1/network${query}`))
  return { status: response.status, body: await response.json() as Record<string, unknown> }
}

describe('mobile network: grouped Discover (H1)', () => {
  const a = person('a', 'Anna'), b = person('b', 'Bala'), c = person('c', 'Chen'), d = person('d', 'Dev'), e = person('e', 'Esha')
  const discoverHub: NetworkHubData = { tab: 'discover', profiles: [b, d, e], receivedRequests: [], sentRequests: [], incomingRequestCount: 1, totalCount: 3 }

  it('adds the sections in priority order, a person only in their first section, empty ones dropped, and the rest as more', async () => {
    const { network, suggestions, enabled } = setup({
      hub: discoverHub,
      sections: { mutual: [a, b], shipmate: [b, c], company: [], institution: [a], similar: [d] },
    })
    const { status, body } = await list(network, '?tab=discover')
    expect(status).toBe(200)
    expect(enabled).toHaveBeenCalledWith(viewer.id)
    for (const key of ['mutual', 'shipmate', 'company', 'institution', 'similar']) expect(suggestions).toHaveBeenCalledWith(viewer, 12, key)
    expect(body.sections).toEqual([
      { key: 'mutual', label: 'Mutual connections', people: [mobile(a), mobile(b)] },
      { key: 'shipmate', label: 'Shipmates', people: [mobile(c)] },
      { key: 'similar', label: 'Similar rank', people: [mobile(d)] },
    ])
    expect(body.more).toEqual([mobile(e)])
    // `people` is the list old app builds read: unchanged.
    expect(body.people).toEqual([mobile(b), mobile(d), mobile(e)])
    expect(body).toMatchObject({ tab: 'discover', totalCount: 3, incomingRequestCount: 1 })
  })

  it('leaves organisation profiles out of every section, more and people, as the website’s suggestion rows do', async () => {
    const page = person('o1', 'Placeholder Shipping', { profileType: 'company' })
    const root = person('o2', 'Placeholder Marine', { identityRoot: 'organisation' })
    const hub: NetworkHubData = { tab: 'discover', profiles: [page, b, root, e], receivedRequests: [], sentRequests: [], incomingRequestCount: 1, totalCount: 4 }
    const { network } = setup({ hub, sections: { mutual: [page, a], shipmate: [root], similar: [b] } })
    const { body } = await list(network, '?tab=discover')
    expect(body.sections).toEqual([
      { key: 'mutual', label: 'Mutual connections', people: [mobile(a)] },
      { key: 'similar', label: 'Similar rank', people: [mobile(b)] },
    ])
    expect(body.more).toEqual([mobile(e)])
    expect(body.people).toEqual([mobile(b), mobile(e)])
    expect(body.totalCount).toBe(2)
    expect((await list(network, '?tab=discover&section=mutual')).body.people).toEqual([mobile(a)])
  })

  it('names every section with the website’s label', async () => {
    const { network } = setup({ sections: { mutual: [a], shipmate: [b], company: [c], institution: [d], similar: [e] } })
    expect(((await list(network, '?tab=discover')).body.sections as Array<{ label: string }>).map((entry) => entry.label))
      .toEqual(['Mutual connections', 'Shipmates', 'From your company', 'From your institute', 'Similar rank'])
  })

  it('keeps a section that fails to load out, as the website does', async () => {
    const { network } = setup({ hub: discoverHub, sections: { mutual: 'fails', shipmate: [c] } })
    expect((await list(network, '?tab=discover')).body).toMatchObject({ sections: [{ key: 'shipmate', people: [mobile(c)] }], more: [mobile(b), mobile(d), mobile(e)] })
  })

  it('answers no sections and more = people while people suggestions are off (or the switch can’t be read)', async () => {
    for (const enabledOption of [false, 'fails'] as const) {
      const { network, suggestions } = setup({ hub: discoverHub, enabled: enabledOption, sections: { mutual: [a] } })
      const { body } = await list(network, '?tab=discover')
      expect(body.sections).toEqual([])
      expect(body.more).toEqual(body.people)
      expect(suggestions).not.toHaveBeenCalled()
    }
  })

  it('lists one section, 40 at most, with its label', async () => {
    const { network, suggestions, getNetworkHubFor } = setup({ hub: discoverHub, sections: { company: [c, a] } })
    const { body } = await list(network, '?tab=discover&section=company')
    expect(getNetworkHubFor).toHaveBeenCalledWith(viewer, 'discover', '', 'following')
    expect(suggestions).toHaveBeenCalledTimes(1)
    expect(suggestions).toHaveBeenCalledWith(viewer, 40, 'company')
    expect(body).toMatchObject({ tab: 'discover', section: 'company', sectionLabel: 'From your company', people: [mobile(c), mobile(a)], totalCount: 2 })
    expect(body).not.toHaveProperty('sections')
    // Suggestions off: the section is empty, as on the website.
    const off = setup({ hub: discoverHub, enabled: false, sections: { company: [c] } })
    expect((await list(off.network, '?tab=discover&section=company')).body).toMatchObject({ people: [], section: 'company', sectionLabel: 'From your company' })
  })

  it('a search on Discover is the search, with no sections (the website’s rule)', async () => {
    const { network, suggestions } = setup({ hub: discoverHub, sections: { mutual: [a] } })
    const { body } = await list(network, '?tab=discover&q=anna&section=mutual')
    expect(body).not.toHaveProperty('sections')
    expect(body).not.toHaveProperty('section')
    expect(body.people).toEqual([mobile(b), mobile(d), mobile(e)])
    expect(suggestions).not.toHaveBeenCalled()
  })

  it('without the grouping wired, Discover answers as with suggestions off', async () => {
    const { network } = setup({ hub: discoverHub, grouping: false })
    expect((await list(network, '?tab=discover')).body).toMatchObject({ sections: [], more: [mobile(b), mobile(d), mobile(e)] })
  })

  it('refuses an unknown section or sort with the website’s words, before reading', async () => {
    const { network, getNetworkHubFor } = setup()
    for (const query of ['?tab=discover&section=friends', '?tab=discover&section=', '?tab=connections&sort=oldest', '?tab=connections&sort=Name']) {
      const { status, body } = await list(network, query)
      expect(status).toBe(400)
      expect(body).toEqual({ error: { code: 'invalid_request', message: 'This list isn’t available.' } })
    }
    expect(getNetworkHubFor).not.toHaveBeenCalled()
  })
})

describe('mobile network: connections sort (H1)', () => {
  const since = '2026-12-01T00:00:00.000Z'
  const connected = (id: string, name: string) => person(id, name, { relationship: { following: false, connection: { kind: 'connected', connectionId: `c-${id}` } }, relationshipSince: since })
  const hub: NetworkHubData = { tab: 'connections', profiles: [connected('z', 'Zara'), connected('a', 'Anil'), connected('m', 'Meera')], receivedRequests: [], sentRequests: [], incomingRequestCount: 0, totalCount: 3 }
  const names = (body: Record<string, unknown>) => (body.people as Array<{ fullName: string }>).map((entry) => entry.fullName)

  it('keeps the recently added order by default and for sort=recent, and sorts by name for sort=name', async () => {
    const { network } = setup({ hub })
    const plain = (await list(network, '?tab=connections')).body
    expect(names(plain)).toEqual(['Zara', 'Anil', 'Meera'])
    expect((await list(network, '?tab=connections&sort=recent')).body).toEqual(plain)
    const byName = (await list(network, '?tab=connections&sort=name')).body
    expect(names(byName)).toEqual(['Anil', 'Meera', 'Zara'])
    // The connected date ("Connected on …") is the existing `since`.
    expect((byName.people as Array<{ since: string }>).every((entry) => entry.since === since)).toBe(true)
    expect(byName).toMatchObject({ totalCount: 3, tab: 'connections' })
  })

  it('answers exactly as before when the new query names are absent (old app builds)', async () => {
    const { network } = setup({ hub })
    const { body } = await list(network, '?tab=connections')
    expect(Object.keys(body).sort()).toEqual(['followView', 'incomingRequestCount', 'people', 'received', 'sent', 'tab', 'totalCount'])
  })
})
