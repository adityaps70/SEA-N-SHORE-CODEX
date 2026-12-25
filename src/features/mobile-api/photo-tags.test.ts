import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { PhotoTagCandidatesResult, RemovePhotoTagResult } from '@/features/feed/photo-tag-candidates'
import { createMobilePhotoTags } from './photo-tags'

const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'member@example.org' }
const POST_ID = '00000000-0000-4000-8000-000000000301'
const MEDIA_ID = '00000000-0000-4000-8000-000000000401'
const OTHER = '00000000-0000-4000-8000-000000000102'
const candidate = { id: OTHER, slug: 'officer-lee', fullName: 'Officer Lee', avatarUrl: null, detail: 'Second Officer · Blue Fleet', connected: true }
const errorOf = async (response: Response) => (await response.json() as { error: { code: string; message: string } }).error

function setup(search: PhotoTagCandidatesResult = { ok: true, candidates: [candidate] }, removal: RemovePhotoTagResult = { ok: true }) {
  const searchQuery = vi.fn(async () => search)
  const deps = { searchFor: vi.fn(() => searchQuery), removeTag: vi.fn(async () => removal) }
  return { deps, searchQuery, api: createMobilePhotoTags(deps) }
}

describe('GET /posts/photo-tag-candidates', () => {
  it('lists the website’s candidates for the member', async () => {
    const { api, deps, searchQuery } = setup()
    const response = await api.candidates(member, new Request('https://seanshore.example/api/mobile/v1/posts/photo-tag-candidates?q=lee'))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ candidates: [candidate] })
    expect(deps.searchFor).toHaveBeenCalledWith(member)
    expect(searchQuery).toHaveBeenCalledWith('lee')
  })

  it('answers the website’s words: 400 for a long search, 503 when people could not be loaded', async () => {
    const long = setup({ ok: false, error: 'Search with 80 characters or fewer.' })
    expect(await errorOf(await long.api.candidates(member, new Request('https://seanshore.example/x?q=a')))).toEqual({ code: 'invalid_request', message: 'Search with 80 characters or fewer.' })
    const down = setup({ ok: false, error: 'We could not load people to tag. Check your internet connection and try again.' })
    const response = await down.api.candidates(member, new Request('https://seanshore.example/x'))
    expect(response.status).toBe(503)
    expect(down.searchQuery).toHaveBeenCalledWith('')
  })
})

describe('DELETE /posts/:id/photo-tags/:mediaId', () => {
  const request = (query = '') => new Request(`https://seanshore.example/api/mobile/v1/posts/${POST_ID}/photo-tags/${MEDIA_ID}${query}`, { method: 'DELETE' })

  it('removes the member’s own tag, or the named one, through the website’s removal', async () => {
    const { api, deps } = setup()
    const response = await api.remove(member, POST_ID, MEDIA_ID, request())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ removed: true })
    expect(deps.removeTag).toHaveBeenCalledWith(member.id, { postId: POST_ID, mediaId: MEDIA_ID })
    await api.remove(member, POST_ID, MEDIA_ID, request(`?profileId=${OTHER}`))
    expect(deps.removeTag).toHaveBeenLastCalledWith(member.id, { postId: POST_ID, mediaId: MEDIA_ID, profileId: OTHER })
  })

  it('refuses ids that are not ids (404), someone else’s tag (403) and a failed removal (503), never 401', async () => {
    const { api, deps } = setup()
    expect((await api.remove(member, 'nope', MEDIA_ID, request())).status).toBe(404)
    expect((await api.remove(member, POST_ID, MEDIA_ID, request('?profileId=nope'))).status).toBe(404)
    expect(deps.removeTag).not.toHaveBeenCalled()
    const notYours = setup(undefined, { ok: false, error: 'You can only remove your own tag.' })
    expect(await errorOf(await notYours.api.remove(member, POST_ID, MEDIA_ID, request(`?profileId=${OTHER}`)))).toEqual({ code: 'not_permitted', message: 'You can only remove your own tag.' })
    const failed = setup(undefined, { ok: false, error: 'We could not remove this tag. Please try again.' })
    expect((await failed.api.remove(member, POST_ID, MEDIA_ID, request())).status).toBe(503)
  })
})
