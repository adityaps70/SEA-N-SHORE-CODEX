import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { BlockedMember } from '@/features/network/blocked-members-repository'
import { createMobileBlocked, type MobileMutedEntry } from './blocked'

const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const MUTE = '00000000-0000-4000-8000-0000000000e1'

const blockedRows: BlockedMember[] = [
  { id: '00000000-0000-4000-8000-0000000000b1', fullName: 'Placeholder Member', slug: 'placeholder.member', headline: 'Chief Officer', avatarPath: 'avatars/b1.webp', blockedAt: '2026-12-20T10:00:00.000Z' },
  // A deleted account: the block can still be lifted, with no profile details.
  { id: '00000000-0000-4000-8000-0000000000b2', fullName: 'Sea N Shore member', slug: null, headline: null, avatarPath: null, blockedAt: '2026-12-01T10:00:00.000Z' },
]
const mutedRows: MobileMutedEntry[] = [
  { id: MUTE, kind: 'org', name: 'Placeholder Shipping', slug: 'placeholder-shipping', subtitle: 'Bulk carriers', mutedAt: '2026-12-19T10:00:00.000Z' },
]

function setup(overrides: Partial<Parameters<typeof createMobileBlocked>[0]> = {}) {
  const deps = {
    listBlocked: vi.fn(async () => blockedRows),
    listMutes: vi.fn(async () => mutedRows),
    signAvatars: vi.fn(async <T extends { avatarPath?: string | null }>(rows: readonly T[]) =>
      rows.map((row) => ({ ...row, avatarUrl: row.avatarPath ? `https://cdn.example/${row.avatarPath}` : null }))),
    unmute: vi.fn(async () => true),
    ...overrides,
  }
  return { deps, api: createMobileBlocked(deps as Parameters<typeof createMobileBlocked>[0]) }
}

describe('GET /api/mobile/v1/network/blocked', () => {
  it('lists the member’s own blocks (signed photos, no storage paths) and mutes, as the website’s page does', async () => {
    const { api, deps } = setup()
    const response = await api.list(member)
    expect(response.status).toBe(200)
    expect(deps.listBlocked).toHaveBeenCalledWith(member.id)
    expect(deps.listMutes).toHaveBeenCalledWith(member.id)
    expect(await response.json()).toEqual({
      blocked: [
        { id: blockedRows[0]!.id, slug: 'placeholder.member', fullName: 'Placeholder Member', headline: 'Chief Officer', avatarUrl: 'https://cdn.example/avatars/b1.webp', blockedAt: '2026-12-20T10:00:00.000Z' },
        { id: blockedRows[1]!.id, slug: null, fullName: 'Sea N Shore member', headline: null, avatarUrl: null, blockedAt: '2026-12-01T10:00:00.000Z' },
      ],
      muted: [{ id: MUTE, kind: 'org', name: 'Placeholder Shipping', slug: 'placeholder-shipping', subtitle: 'Bulk carriers', mutedAt: '2026-12-19T10:00:00.000Z' }],
    })
  })

  it('shows an empty muted section when mutes can’t be read, as the website does, but never hides a blocks failure', async () => {
    const { api } = setup({ listMutes: vi.fn(async () => { throw new Error('relation does not exist') }) })
    expect((await (await api.list(member)).json()).muted).toEqual([])
    const failing = setup({ listBlocked: vi.fn(async () => { throw new Error('database down') }) })
    await expect(failing.api.list(member)).rejects.toThrow('database down')
  })
})

describe('DELETE /api/mobile/v1/network/muted/:muteId', () => {
  it('unmutes the member’s own entry', async () => {
    const { api, deps } = setup()
    const response = await api.unmute(member, MUTE)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ muteId: MUTE, unmuted: true })
    expect(deps.unmute).toHaveBeenCalledWith(member.id, MUTE)
  })

  it('answers 404 for someone else’s, a gone or a malformed entry (never 401)', async () => {
    const { api, deps } = setup({ unmute: vi.fn(async () => false) })
    const gone = await api.unmute(member, MUTE)
    expect(gone.status).toBe(404)
    expect((await gone.json()).error.message).toBe('This entry isn’t available.')
    expect((await api.unmute(member, 'not-an-id')).status).toBe(404)
    expect(deps.unmute).toHaveBeenCalledTimes(1)
  })
})
