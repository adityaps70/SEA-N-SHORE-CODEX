import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { SearchHit } from '@/features/search/search-repository'
import { createMobileSearch } from './search'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }

function hit(kind: SearchHit['kind'], n: number, overrides: Partial<SearchHit> = {}): SearchHit {
  return { kind, id: `${kind}-${n}`, name: `${kind} ${n}`, subtitle: 'Sub', avatarPath: `media/${kind}-${n}.webp`, slug: `${kind}-${n}`, ownerId: null, score: 1, createdAt: null, ...overrides }
}

function setup(groups: Partial<Record<SearchHit['kind'], SearchHit[]>> = {}, extra: { hasMore?: boolean; partial?: boolean } = {}) {
  const page = vi.fn(async () => ({ groups, hasMore: extra.hasMore ?? false, partial: extra.partial ?? false }))
  const sign = vi.fn(async (path: string) => `/m/i/${path}?sig=1`)
  return { page, sign, search: createMobileSearch({ page, sign }) }
}

const get = (query: string) => new Request(`https://seanshore.net/api/mobile/v1/search${query}`)
const read = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> })

describe('GET /api/mobile/v1/search', () => {
  it('returns a few people, jobs, organisations, posts and communities for All, with signed photos, and nothing else', async () => {
    const { search, page } = setup({ person: [hit('person', 1, { connected: true })], job: [hit('job', 1, { avatarPath: null })], org: [hit('org', 1)], post: [hit('post', 1)], community: [hit('community', 1)], course: [hit('course', 1)], event: [hit('event', 1)] })
    const { status, body } = await read(await search.search(viewer, get('?q=chief%20eng')))
    expect(status).toBe(200)
    expect(page).toHaveBeenCalledWith(viewer.id, 'chief eng', 'all', 1)
    expect(body).toEqual({
      query: 'chief eng', type: 'all', page: 1, hasMore: false, partial: false,
      people: [{ id: 'person-1', slug: 'person-1', name: 'person 1', subtitle: 'Sub', avatarUrl: '/m/i/media/person-1.webp?sig=1', connected: true }],
      jobs: [{ id: 'job-1', slug: null, name: 'job 1', subtitle: 'Sub', avatarUrl: null }],
      orgs: [{ id: 'org-1', slug: 'org-1', name: 'org 1', subtitle: 'Sub', avatarUrl: '/m/i/media/org-1.webp?sig=1' }],
      // A post opens by id and has no picture (the website's search); a community opens by its slug.
      posts: [{ id: 'post-1', slug: null, name: 'post 1', subtitle: 'Sub', avatarUrl: null }],
      communities: [{ id: 'community-1', slug: 'community-1', name: 'community 1', subtitle: 'Sub', avatarUrl: '/m/i/media/community-1.webp?sig=1' }],
    })
  })

  it('pages the posts and communities tabs like the others', async () => {
    const { search, page, sign } = setup({ post: [hit('post', 2)] }, { hasMore: true })
    const { body } = await read(await search.search(viewer, get('?q=ballast&type=posts&page=3')))
    expect(page).toHaveBeenCalledWith(viewer.id, 'ballast', 'posts', 3)
    expect(body).toMatchObject({ type: 'posts', page: 3, hasMore: true, people: [], communities: [], posts: [{ id: 'post-2', slug: null, avatarUrl: null }] })
    expect(sign).not.toHaveBeenCalled()
    const communities = setup({ community: [hit('community', 1)] })
    expect((await read(await communities.search.search(viewer, get('?q=ballast&type=communities')))).body).toMatchObject({ type: 'communities', posts: [], communities: [{ id: 'community-1' }] })
    expect(communities.page).toHaveBeenCalledWith(viewer.id, 'ballast', 'communities', 1)
  })

  it('pages one type 20 at a time with hasMore, and keeps the website’s partial flag', async () => {
    const { search, page } = setup({ job: [hit('job', 1)] }, { hasMore: true, partial: true })
    const { body } = await read(await search.search(viewer, get('?q=master&type=jobs&page=2')))
    expect(page).toHaveBeenCalledWith(viewer.id, 'master', 'jobs', 2)
    expect(body).toMatchObject({ type: 'jobs', page: 2, hasMore: true, partial: true, people: [], orgs: [] })
  })

  it('answers an empty search without searching, and refuses a bad type, page or a long query', async () => {
    const { search, page } = setup()
    expect((await read(await search.search(viewer, get('?q=%20%20')))).body).toMatchObject({ people: [], jobs: [], orgs: [], posts: [], communities: [] })
    for (const query of ['?q=a&type=courses', '?q=a&type=events', '?q=a&page=0', '?q=a&page=51', '?q=a&page=x', `?q=${'a'.repeat(81)}`]) {
      expect((await search.search(viewer, get(query))).status).toBe(400)
    }
    expect(page).not.toHaveBeenCalled()
  })

  it('shows a result without its photo when the photo can’t be signed', async () => {
    const { search, sign } = setup({ person: [hit('person', 1)] })
    sign.mockRejectedValueOnce(new Error('no cdn'))
    const { body } = await read(await search.search(viewer, get('?q=anna&type=people')))
    expect((body.people as Array<{ avatarUrl: string | null }>)[0]!.avatarUrl).toBeNull()
  })
})
