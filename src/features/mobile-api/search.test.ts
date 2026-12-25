import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'
import type { NetworkProfile, RelationshipState } from '@/features/network/types'
import type { SearchHit } from '@/features/search/search-repository'
import { createMobileSearch } from './search'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }

function hit(kind: SearchHit['kind'], n: number, overrides: Partial<SearchHit> = {}): SearchHit {
  return { kind, id: `${kind}-${n}`, name: `${kind} ${n}`, subtitle: 'Sub', avatarPath: `media/${kind}-${n}.webp`, slug: `${kind}-${n}`, ownerId: null, score: 1, createdAt: null, ...overrides }
}

const NONE: RelationshipState = { following: false, connection: { kind: 'none', connectionId: null } }
const card = (id: string, relationship: RelationshipState = NONE) => ({ id, relationship }) as NetworkProfile
const course = (id: string, overrides: Partial<MarketplaceCourse> = {}) => ({ id, accessType: 'free', priceMinor: 0, courseFormat: 'recorded', ...overrides }) as MarketplaceCourse

function setup(groups: Partial<Record<SearchHit['kind'], SearchHit[]>> = {}, extra: { hasMore?: boolean; partial?: boolean } = {}) {
  const page = vi.fn(async () => ({ groups, hasMore: extra.hasMore ?? false, partial: extra.partial ?? false }))
  const sign = vi.fn(async (path: string) => `/m/i/${path}?sig=1`)
  // By default every person has a card with no relationship, every course is free and recorded, and no tag matches.
  const people = vi.fn(async (_user: AwsVerifiedUser, ids: readonly string[]) => ids.map((id) => card(id)))
  const coursesByIds = vi.fn(async (ids: readonly string[]) => ids.map((id) => course(id)))
  const searchHashtags = vi.fn<(query: string, limit: number) => Promise<Array<{ tag: string; postCount: number }>>>(async () => [])
  return { page, sign, people, coursesByIds, searchHashtags, search: createMobileSearch({ page, sign, people, coursesByIds, searchHashtags }) }
}

const get = (query: string) => new Request(`https://seanshore.net/api/mobile/v1/search${query}`)
const read = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> })

describe('GET /api/mobile/v1/search', () => {
  it('returns a few of every kind for All, with signed photos', async () => {
    const { search, page } = setup({ person: [hit('person', 1, { connected: true })], job: [hit('job', 1, { avatarPath: null })], org: [hit('org', 1)], post: [hit('post', 1)], community: [hit('community', 1)], course: [hit('course', 1)], event: [hit('event', 1)] })
    const { status, body } = await read(await search.search(viewer, get('?q=chief%20eng')))
    expect(status).toBe(200)
    expect(page).toHaveBeenCalledWith(viewer.id, 'chief eng', 'all', 1)
    expect(body).toEqual({
      query: 'chief eng', type: 'all', page: 1, hasMore: false, partial: false,
      people: [{ id: 'person-1', slug: 'person-1', name: 'person 1', subtitle: 'Sub', avatarUrl: '/m/i/media/person-1.webp?sig=1', connected: true, relationship: NONE, canMessage: false }],
      jobs: [{ id: 'job-1', slug: null, name: 'job 1', subtitle: 'Sub', avatarUrl: null }],
      orgs: [{ id: 'org-1', slug: 'org-1', name: 'org 1', subtitle: 'Sub', avatarUrl: '/m/i/media/org-1.webp?sig=1' }],
      // A post opens by id and has no picture (the website's search); a community opens by its slug.
      posts: [{ id: 'post-1', slug: null, name: 'post 1', subtitle: 'Sub', avatarUrl: null }],
      communities: [{ id: 'community-1', slug: 'community-1', name: 'community 1', subtitle: 'Sub', avatarUrl: '/m/i/media/community-1.webp?sig=1' }],
      // G1: a course opens by its slug (GET /learn/courses/:slug), an event by id (GET /events/:id).
      courses: [{ id: 'course-1', slug: 'course-1', name: 'course 1', subtitle: 'Sub', avatarUrl: '/m/i/media/course-1.webp?sig=1' }],
      events: [{ id: 'event-1', slug: null, name: 'event 1', subtitle: 'Sub', avatarUrl: '/m/i/media/event-1.webp?sig=1' }],
      hashtags: [],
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
    expect((await read(await search.search(viewer, get('?q=%20%20')))).body).toMatchObject({ people: [], jobs: [], orgs: [], posts: [], communities: [], courses: [], events: [], hashtags: [] })
    expect((await read(await search.search(viewer, get('?q=a&type=groups')))).body).toEqual({
      error: { code: 'invalid_request', message: 'Choose people, jobs, organisations, posts, communities, courses, events or hashtags.' },
    })
    for (const query of ['?q=a&type=groups', '?q=a&type=Courses', '?q=a&page=0', '?q=a&page=51', '?q=a&page=x', `?q=${'a'.repeat(81)}`]) {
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

  it('keeps the answer old app builds read: the same keys and values, the new lists empty unless asked (G1)', async () => {
    const groups = { job: [hit('job', 1)], course: [hit('course', 1)], event: [hit('event', 1)] }
    const { search, searchHashtags, coursesByIds } = setup(groups, { hasMore: true })
    const { body } = await read(await search.search(viewer, get('?q=master&type=jobs&page=2')))
    expect(body).toEqual({
      query: 'master', type: 'jobs', page: 2, hasMore: true, partial: false,
      people: [], jobs: [{ id: 'job-1', slug: null, name: 'job 1', subtitle: 'Sub', avatarUrl: '/m/i/media/job-1.webp?sig=1' }], orgs: [], posts: [], communities: [],
      courses: [], events: [], hashtags: [],
    })
    // One tab never looks up hashtags or courses it does not show.
    expect(searchHashtags).not.toHaveBeenCalled()
    expect(coursesByIds).not.toHaveBeenCalled()
  })

  it('lists only the courses the app shows: free and recorded (G1)', async () => {
    const { search, page, coursesByIds } = setup({ course: [hit('course', 1), hit('course', 2), hit('course', 3), hit('course', 4)] }, { hasMore: true })
    coursesByIds.mockResolvedValue([course('course-1'), course('course-2', { accessType: 'paid', priceMinor: 50_000 }), course('course-3', { courseFormat: 'live_cohort' })])
    const { body } = await read(await search.search(viewer, get('?q=sire&type=courses&page=2')))
    expect(page).toHaveBeenCalledWith(viewer.id, 'sire', 'courses', 2)
    expect(coursesByIds).toHaveBeenCalledWith(['course-1', 'course-2', 'course-3', 'course-4'])
    // Paid, live and no-longer-published courses stay out; the search's own paging is kept.
    expect(body).toMatchObject({ type: 'courses', page: 2, hasMore: true, partial: false, courses: [{ id: 'course-1', slug: 'course-1' }], people: [], events: [], hashtags: [] })
    expect((body.courses as unknown[]).length).toBe(1)
  })

  it('shows no course rather than risk a paid one when the course lookup fails, and says the results are partial', async () => {
    const { search, coursesByIds } = setup({ course: [hit('course', 1)], person: [hit('person', 1)] })
    coursesByIds.mockRejectedValue(new Error('db down'))
    const { status, body } = await read(await search.search(viewer, get('?q=sire')))
    expect(status).toBe(200)
    expect(body).toMatchObject({ courses: [], partial: true, people: [{ id: 'person-1' }] })
  })

  it('pages the events tab, each event opened by id', async () => {
    const { search, page } = setup({ event: [hit('event', 7)] }, { hasMore: true })
    const { body } = await read(await search.search(viewer, get('?q=webinar&type=events&page=3')))
    expect(page).toHaveBeenCalledWith(viewer.id, 'webinar', 'events', 3)
    expect(body).toMatchObject({ type: 'events', page: 3, hasMore: true, events: [{ id: 'event-7', slug: null }], courses: [], people: [] })
  })

  it('finds hashtags with the website’s older search rule: a leading # ignored, 20 most used, one page (G1)', async () => {
    const { search, page, searchHashtags } = setup()
    const tags = Array.from({ length: 20 }, (_, index) => ({ tag: `sire${index}`, postCount: 20 - index }))
    searchHashtags.mockResolvedValue(tags)
    const { body } = await read(await search.search(viewer, get('?q=%23%23sire&type=hashtags')))
    expect(searchHashtags).toHaveBeenCalledWith('sire', 20)
    expect(page).not.toHaveBeenCalled()
    expect(body).toEqual({
      query: '##sire', type: 'hashtags', page: 1, hasMore: false, partial: false,
      people: [], jobs: [], orgs: [], posts: [], communities: [], courses: [], events: [], hashtags: tags,
    })
    searchHashtags.mockClear()
    expect((await read(await search.search(viewer, get('?q=sire&type=hashtags&page=2')))).body).toMatchObject({ page: 2, hashtags: [], hasMore: false })
    expect(searchHashtags).not.toHaveBeenCalled()
  })

  it('shows the first 3 hashtags under All, and a failed lookup only empties them with partial', async () => {
    const { search, searchHashtags } = setup({ job: [hit('job', 1)] })
    searchHashtags.mockResolvedValue([{ tag: 'a', postCount: 9 }, { tag: 'b', postCount: 5 }, { tag: 'c', postCount: 1 }, { tag: 'd', postCount: 1 }])
    expect((await read(await search.search(viewer, get('?q=%23tank')))).body).toMatchObject({ hashtags: [{ tag: 'a', postCount: 9 }, { tag: 'b', postCount: 5 }, { tag: 'c', postCount: 1 }], partial: false })
    expect(searchHashtags).toHaveBeenCalledWith('tank', 20)
    searchHashtags.mockRejectedValue(new Error('timeout'))
    const { status, body } = await read(await search.search(viewer, get('?q=tank')))
    expect(status).toBe(200)
    expect(body).toMatchObject({ hashtags: [], partial: true, jobs: [{ id: 'job-1' }] })
    const tagsOnly = await read(await search.search(viewer, get('?q=tank&type=hashtags')))
    expect(tagsOnly).toMatchObject({ status: 200, body: { hashtags: [], partial: true } })
  })

  it('gives each person the member’s relationship and Message for accepted connections only (G1)', async () => {
    const { search, people } = setup({ person: [hit('person', 1, { connected: true }), hit('person', 2), hit('person', 3)] })
    people.mockResolvedValue([
      card('person-1', { following: true, connection: { kind: 'connected', connectionId: 'c-1' } }),
      card('person-2', { following: false, connection: { kind: 'outgoing_pending', connectionId: 'c-2' } }),
      card('person-3', { following: true, connection: { kind: 'incoming_pending', connectionId: 'c-3' } }),
    ])
    const { body } = await read(await search.search(viewer, get('?q=anna&type=people')))
    expect(people).toHaveBeenCalledWith(viewer, ['person-1', 'person-2', 'person-3'])
    expect(body.people).toEqual([
      expect.objectContaining({ id: 'person-1', connected: true, relationship: { following: true, connection: { kind: 'connected', connectionId: 'c-1' } }, canMessage: true }),
      expect.objectContaining({ id: 'person-2', connected: false, relationship: { following: false, connection: { kind: 'outgoing_pending', connectionId: 'c-2' } }, canMessage: false }),
      expect.objectContaining({ id: 'person-3', relationship: { following: true, connection: { kind: 'incoming_pending', connectionId: 'c-3' } }, canMessage: false }),
    ])
  })

  it('leaves out a person the website’s cards leave out (blocked, hidden or suspended since indexing)', async () => {
    const { search, people } = setup({ person: [hit('person', 1), hit('person', 2), hit('person', 3)] })
    // The card read applies blocks both ways and hidden or suspended profiles; only person-2 is shown.
    people.mockResolvedValue([card('person-2')])
    const { body } = await read(await search.search(viewer, get('?q=anna&type=people')))
    expect((body.people as Array<{ id: string }>).map((person) => person.id)).toEqual(['person-2'])
  })

  it('keeps the people rows as before, without the new fields, when the cards can’t be read', async () => {
    const { search, people } = setup({ person: [hit('person', 1, { connected: true })] })
    people.mockRejectedValue(new Error('db down'))
    const { status, body } = await read(await search.search(viewer, get('?q=anna&type=people')))
    expect(status).toBe(200)
    expect(body.people).toEqual([{ id: 'person-1', slug: 'person-1', name: 'person 1', subtitle: 'Sub', avatarUrl: '/m/i/media/person-1.webp?sig=1', connected: true }])
  })
})
