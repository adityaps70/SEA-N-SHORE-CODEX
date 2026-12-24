import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ deletePhotoTag: vi.fn(async () => true) }))
vi.mock('./repository', () => ({ feedRepository: { deletePhotoTag: mocks.deletePhotoTag } }))

import { removePhotoTagFor, searchPhotoTagCandidatesWith } from './photo-tag-candidates'

const viewerId = '11111111-1111-4111-8111-111111111111'
const memberId = '33333333-3333-4333-8333-333333333333'
const postId = '55555555-5555-4555-8555-555555555555'
const mediaId = '66666666-6666-4666-8666-666666666666'
const connection = { id: '22222222-2222-4222-8222-222222222222', slug: 'officer-lee', fullName: 'Officer Lee', avatarUrl: null, rank: 'Second Officer', currentCompany: 'Blue Fleet', headline: null }
const member = { id: memberId, slug: 'cadet-ali', fullName: 'Cadet Ali', avatarUrl: null, rank: null, currentCompany: null, headline: null }

/** The website's photo tagging (moved from photo-tag-actions.ts), for a member known by id. */
describe('photo tag candidates and removal (plain module)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.deletePhotoTag.mockResolvedValue(true)
  })

  it('searches with the sources it is given: connections first (at most 12), then other members once each', async () => {
    const connections = vi.fn(async () => ({ profiles: Array.from({ length: 14 }, (_, n) => ({ ...connection, id: `c${n}` })) }))
    const networkProfiles = vi.fn(async () => [{ ...connection, id: 'c0' }, member])
    const result = await searchPhotoTagCandidatesWith({ connections, networkProfiles }, ' lee ')
    expect(result.ok && result.candidates.map((candidate) => [candidate.id, candidate.connected])).toEqual([
      ...Array.from({ length: 12 }, (_, n) => [`c${n}`, true]),
      [memberId, false],
    ])
    expect(result.ok && result.candidates.at(-1)!.detail).toBe('Maritime professional')
    expect(connections).toHaveBeenCalledWith('lee')
    expect(networkProfiles).toHaveBeenCalledWith(8, 'lee')
  })

  it('refuses a long search and explains when connections cannot be loaded', async () => {
    const sources = { connections: vi.fn(async () => { throw new Error('down') }), networkProfiles: vi.fn(async () => []) }
    expect(await searchPhotoTagCandidatesWith(sources, 'x'.repeat(81))).toEqual({ ok: false, error: 'Search with 80 characters or fewer.' })
    expect(await searchPhotoTagCandidatesWith(sources, 'lee')).toEqual({ ok: false, error: 'We could not load people to tag. Check your internet connection and try again.' })
  })

  it('removes the member’s own tag by default, or the one named (the repository decides who may)', async () => {
    expect(await removePhotoTagFor(viewerId, { postId, mediaId })).toEqual({ ok: true })
    expect(mocks.deletePhotoTag).toHaveBeenLastCalledWith(viewerId, postId, mediaId, viewerId)
    expect(await removePhotoTagFor(viewerId, { postId, mediaId, profileId: memberId })).toEqual({ ok: true })
    expect(mocks.deletePhotoTag).toHaveBeenLastCalledWith(viewerId, postId, mediaId, memberId)
    mocks.deletePhotoTag.mockResolvedValueOnce(false)
    expect(await removePhotoTagFor(viewerId, { postId, mediaId, profileId: memberId })).toEqual({ ok: false, error: 'You can only remove your own tag.' })
    mocks.deletePhotoTag.mockRejectedValueOnce(new Error('db down'))
    expect(await removePhotoTagFor(viewerId, { postId, mediaId })).toEqual({ ok: false, error: 'We could not remove this tag. Please try again.' })
  })
})
