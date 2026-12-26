import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listPublicCourseUrls: vi.fn(),
  listPublicIncidentUrls: vi.fn(),
  listSitemapJobs: vi.fn(),
  listSearchIndexableProfiles: vi.fn(),
  listPublicSitemapOrganizations: vi.fn(),
  listGuides: vi.fn(),
  listEvents: vi.fn(),
  listCommunities: vi.fn(),
}))

vi.mock('@/features/learning/public-course-repository', () => ({
  publicCourseRepository: { listPublicCourseUrls: mocks.listPublicCourseUrls, listPublicIncidentUrls: mocks.listPublicIncidentUrls },
}))
vi.mock('@/features/jobs/repository', () => ({ listSitemapJobs: mocks.listSitemapJobs }))
vi.mock('@/features/profiles/repository', () => ({ listSearchIndexableProfiles: mocks.listSearchIndexableProfiles }))
vi.mock('@/features/organizations/workspace-repository', () => ({
  organizationWorkspaceRepository: { listPublicSitemapOrganizations: mocks.listPublicSitemapOrganizations },
}))

vi.mock('@/features/guides/repository', () => ({ guidesRepository: { listSitemap: mocks.listGuides } }))
vi.mock('@/features/community/repository', () => ({ communityRepository: { listPublicSitemapGroups: mocks.listCommunities } }))
vi.mock('@/features/events/calendar-repository', () => ({ calendarEventRepository: { listPublicEventsForSitemap: mocks.listEvents } }))

import robots from './robots'
import { GET as sitemapIndex } from './sitemap.xml/route'
import sitemap, { generateSitemaps } from './sitemaps/sitemap'

/** Round H (H5): /sitemap.xml is an index; each page type is its own sitemap. */
async function allEntries() {
  const sections = await generateSitemaps()
  const lists = await Promise.all(sections.map(({ id }) => sitemap({ id: Promise.resolve(id) })))
  return lists.flat()
}

describe('sitemap.xml and robots.txt', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://seanshore.in/')
    mocks.listPublicCourseUrls.mockResolvedValue([])
    mocks.listPublicIncidentUrls.mockResolvedValue([])
    mocks.listSitemapJobs.mockResolvedValue([])
    mocks.listSearchIndexableProfiles.mockResolvedValue([])
    mocks.listPublicSitemapOrganizations.mockResolvedValue([])
    mocks.listGuides.mockResolvedValue([])
    mocks.listEvents.mockResolvedValue([])
    mocks.listCommunities.mockResolvedValue([])
  })

  it('lists the public pages and every public course', async () => {
    mocks.listPublicCourseUrls.mockResolvedValue([{ slug: 'sire-2-readiness', updatedAt: '2026-10-01T08:00:00.000Z' }])

    const entries = await allEntries()

    const urls = entries.map((entry) => entry.url)
    expect(urls).toEqual(expect.arrayContaining(['https://seanshore.in', 'https://seanshore.in/learn', 'https://seanshore.in/pricing']))
    expect(entries).toContainEqual({ url: 'https://seanshore.in/learn/courses/sire-2-readiness', lastModified: '2026-10-01T08:00:00.000Z', changeFrequency: 'weekly', priority: 0.8 })
    expect(urls.some((url) => /\/(auth|admin|api|home)\b|\/preview\//.test(url))).toBe(false)
  })

  it('lists /learn/incidents once an incident is published, but never an incident page (members only) or the old Incident Investigation page', async () => {
    const list = 'https://seanshore.in/learn/incidents'
    const pages = async () => (await sitemap({ id: Promise.resolve('pages') })).map((entry) => entry.url)
    expect(await pages()).not.toContain(list)
    mocks.listPublicIncidentUrls.mockResolvedValue([{ slug: 'lem-verbena-engine-room-fire', updatedAt: '2026-12-20T08:00:00.000Z' }])
    const entries = await sitemap({ id: Promise.resolve('pages') })
    expect(entries.map((entry) => entry.url)).toContain(list)
    // Owner, 26 Dec evening: incident pages are members only, so none is in the sitemap.
    expect(entries.map((entry) => entry.url).some((url) => url.startsWith('https://seanshore.in/learn/incidents/'))).toBe(false)
    expect(entries.map((entry) => entry.url).some((url) => url.includes('incident-investigation') || url.includes('/learn/courses/lem-verbena'))).toBe(false)
    mocks.listPublicIncidentUrls.mockRejectedValue(new Error('db down'))
    expect(await pages()).toEqual(expect.arrayContaining(['https://seanshore.in/learn']))
    expect(await pages()).not.toContain(list)
  })

  it('still lists the fixed pages if the course lookup fails', async () => {
    mocks.listPublicCourseUrls.mockRejectedValue(new Error('db down'))
    const urls = (await allEntries()).map((entry) => entry.url)
    expect(urls).toContain('https://seanshore.in/learn')
    expect(urls.some((url) => url.includes('/learn/courses/'))).toBe(false)
  })

  it('splits by page type: pages, courses, jobs, public profiles and public organizations', async () => {
    expect(await generateSitemaps()).toEqual([{ id: 'pages' }, { id: 'courses' }, { id: 'jobs' }, { id: 'people' }, { id: 'organizations' }, { id: 'guides' }, { id: 'events' }, { id: 'communities' }])
    mocks.listSitemapJobs.mockResolvedValue([{ id: 'job-1', updatedAt: '2026-10-10T00:00:00.000Z' }])

    const jobs = await sitemap({ id: Promise.resolve('jobs') })
    expect(jobs).toEqual([{ url: 'https://seanshore.in/jobs/job-1', lastModified: '2026-10-10T00:00:00.000Z', changeFrequency: 'daily', priority: 0.8 }])
    expect(mocks.listSitemapJobs).toHaveBeenCalledWith(50_000)
    const pages = (await sitemap({ id: Promise.resolve('pages') })).map((entry) => entry.url)
    expect(pages).toContain('https://seanshore.in/jobs')
    expect(pages.every((url) => !url.includes('/jobs/'))).toBe(true)
    expect(await sitemap({ id: Promise.resolve('unknown') })).toEqual([])
  })

  it('lists a live job and only the profiles whose owner allowed search engines', async () => {
    mocks.listSitemapJobs.mockResolvedValue([{ id: 'live-job', updatedAt: '2026-10-12T00:00:00.000Z' }])
    // The repository returns opted-in profiles only; a profile without the opt-in never reaches the sitemap.
    mocks.listSearchIndexableProfiles.mockResolvedValue([{ slug: 'opted-in-member', updatedAt: '2026-10-05T00:00:00.000Z' }])

    const urls = (await allEntries()).map((entry) => entry.url)

    expect(urls).toContain('https://seanshore.in/jobs/live-job')
    expect(urls).toContain('https://seanshore.in/people/opted-in-member')
    expect(urls).not.toContain('https://seanshore.in/people/not-opted-in')
    expect(mocks.listSearchIndexableProfiles).toHaveBeenCalledWith(50_000)
  })

  it('leaves out events and communities the public-page rules do not return', async () => {
    const urls = (await allEntries()).map((entry) => entry.url)
    expect(urls.some((url) => /\/(events|community)(\/|$)/.test(url))).toBe(false)
    // Round ARCH (Phase 2): no organization reaches the sitemap unless the public-page rule returns it.
    expect(urls.some((url) => /\/organizations(\/|$)/.test(url))).toBe(false)
  })

  it('lists the claimed organizations the public-page rule returns, and only those (Round ARCH, Phase 2)', async () => {
    // The repository applies the rule (claimed and listed to members); unclaimed, pending, suspended and
    // rejected organizations never come back from it, so they never reach the sitemap.
    mocks.listPublicSitemapOrganizations.mockResolvedValue([
      { slug: 'harbour-minds', updatedAt: '2026-11-01T00:00:00.000Z' },
      { slug: 'oceanic-ship-management', updatedAt: null },
    ])
    const organizations = await sitemap({ id: Promise.resolve('organizations') })
    expect(organizations).toEqual([
      { url: 'https://seanshore.in/organizations/harbour-minds', lastModified: '2026-11-01T00:00:00.000Z', changeFrequency: 'weekly', priority: 0.6 },
      { url: 'https://seanshore.in/organizations/oceanic-ship-management', changeFrequency: 'weekly', priority: 0.6 },
    ])
    expect(mocks.listPublicSitemapOrganizations).toHaveBeenCalledWith(50_000)
    const urls = (await allEntries()).map((entry) => entry.url)
    expect(urls.filter((url) => url.includes('/organizations/'))).toHaveLength(2)
    expect(urls.some((url) => /\/organizations\/[^/]+\//.test(url))).toBe(false)
  })

  it('lists published guides and the guides page (SEO round 1, item 8)', async () => {
    mocks.listGuides.mockResolvedValue([{ slug: 'how-to-renew-your-coc', updatedAt: '2026-12-01T00:00:00.000Z' }])
    expect(await sitemap({ id: Promise.resolve('guides') })).toEqual([
      { url: 'https://seanshore.in/guides/how-to-renew-your-coc', lastModified: '2026-12-01T00:00:00.000Z', changeFrequency: 'monthly', priority: 0.7 },
    ])
    expect(mocks.listGuides).toHaveBeenCalledWith(50_000)
    expect((await sitemap({ id: Promise.resolve('pages') })).map((entry) => entry.url)).toContain('https://seanshore.in/guides')
    mocks.listGuides.mockRejectedValue(new Error('relation "public.guides" does not exist'))
    expect(await sitemap({ id: Promise.resolve('guides') })).toEqual([])
  })

  it('lists upcoming public events (SEO round 1, item 6)', async () => {
    mocks.listEvents.mockResolvedValue([{ id: '22222222-2222-4222-8222-222222222222', updatedAt: '2026-12-01T00:00:00.000Z' }])
    expect(await sitemap({ id: Promise.resolve('events') })).toEqual([
      { url: 'https://seanshore.in/events/22222222-2222-4222-8222-222222222222', lastModified: '2026-12-01T00:00:00.000Z', changeFrequency: 'daily', priority: 0.6 },
    ])
    expect(mocks.listEvents).toHaveBeenCalledWith(50_000)
    mocks.listEvents.mockRejectedValue(new Error('db down'))
    expect(await sitemap({ id: Promise.resolve('events') })).toEqual([])
  })

  it('lists public communities (SEO round 1, item 6b)', async () => {
    mocks.listCommunities.mockResolvedValue([{ slug: 'sire-readiness', updatedAt: '2026-12-01T00:00:00.000Z' }, { slug: 'deck-cadets', updatedAt: null }])
    expect(await sitemap({ id: Promise.resolve('communities') })).toEqual([
      { url: 'https://seanshore.in/community/sire-readiness', lastModified: '2026-12-01T00:00:00.000Z', changeFrequency: 'weekly', priority: 0.5 },
      { url: 'https://seanshore.in/community/deck-cadets', changeFrequency: 'weekly', priority: 0.5 },
    ])
    expect(mocks.listCommunities).toHaveBeenCalledWith(50_000)
    mocks.listCommunities.mockRejectedValue(new Error('db down'))
    expect(await sitemap({ id: Promise.resolve('communities') })).toEqual([])
  })

  it('leaves the app view (/app-view, the pages the store apps open) out of every sitemap', async () => {
    const urls = (await allEntries()).map((entry) => entry.url)
    expect(urls).toContain('https://seanshore.in/terms')
    expect(urls.some((url) => url.includes('/app-view'))).toBe(false)
  })

  it('keeps the other sitemaps when one lookup fails', async () => {
    mocks.listSitemapJobs.mockRejectedValue(new Error('db down'))
    mocks.listSearchIndexableProfiles.mockRejectedValue(new Error('db down'))
    mocks.listPublicSitemapOrganizations.mockRejectedValue(new Error('db down'))
    expect(await sitemap({ id: Promise.resolve('jobs') })).toEqual([])
    expect(await sitemap({ id: Promise.resolve('people') })).toEqual([])
    expect(await sitemap({ id: Promise.resolve('organizations') })).toEqual([])
    expect((await sitemap({ id: Promise.resolve('pages') })).length).toBeGreaterThan(5)
  })

  it('serves /sitemap.xml as an index of every per-type sitemap', async () => {
    const response = sitemapIndex()
    expect(response.headers.get('Content-Type')).toContain('application/xml')
    const xml = await response.text()
    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')
    for (const id of ['pages', 'courses', 'jobs', 'people', 'organizations', 'guides', 'events', 'communities']) {
      expect(xml).toContain(`<loc>https://seanshore.in/sitemaps/sitemap/${id}.xml</loc>`)
    }
  })

  it('keeps crawlers out of sign-in, APIs and member areas, and points them at the sitemaps', () => {
    expect(robots()).toEqual({
      rules: expect.objectContaining({ userAgent: '*', allow: ['/', '/auth/sign-in'], disallow: expect.arrayContaining(['/api/', '/auth/', '/admin', '/learn/my-learning', '/learn/courses/*/learn']) }),
      sitemap: [
        'https://seanshore.in/sitemap.xml',
        'https://seanshore.in/sitemaps/sitemap/pages.xml',
        'https://seanshore.in/sitemaps/sitemap/courses.xml',
        'https://seanshore.in/sitemaps/sitemap/jobs.xml',
        'https://seanshore.in/sitemaps/sitemap/people.xml',
        'https://seanshore.in/sitemaps/sitemap/organizations.xml',
        'https://seanshore.in/sitemaps/sitemap/guides.xml',
        'https://seanshore.in/sitemaps/sitemap/events.xml',
        'https://seanshore.in/sitemaps/sitemap/communities.xml',
      ],
    })
    const disallow = (robots().rules as { disallow: string[] }).disallow
    expect(disallow).not.toContain('/learn')
    // Round H (H5): job and profile pages stay crawlable.
    expect(disallow.some((rule) => rule.startsWith('/jobs') || rule.startsWith('/people'))).toBe(false)
    // Previews must stay fetchable so crawlers see their noindex.
    expect(disallow.some((rule) => rule.includes('preview'))).toBe(false)
  })

  it('lets crawlers fetch the sign-in page (to read its noindex) but no other /auth/ page (SEO round 1)', async () => {
    const rules = robots().rules as { allow: string[]; disallow: string[] }
    // Google applies the most specific (longest) matching rule.
    const allowed = (path: string) => {
      const match = (rule: string) => path.startsWith(rule)
      const allow = rules.allow.filter(match).sort((a, b) => b.length - a.length)[0] ?? ''
      const block = rules.disallow.filter(match).sort((a, b) => b.length - a.length)[0] ?? ''
      return allow.length >= block.length
    }
    expect(allowed('/auth/sign-in')).toBe(true)
    expect(allowed('/auth/sign-in?next=%2Fjobs')).toBe(true)
    for (const path of ['/auth/sign-up', '/auth/forgot-password', '/auth/mfa', '/auth/google', '/auth/phone', '/api/health', '/admin']) {
      expect(allowed(path)).toBe(false)
    }
    expect(allowed('/jobs')).toBe(true)
    const { metadata } = await import('./auth/sign-in/page')
    expect(metadata.robots).toEqual({ index: false, follow: true })
  })
})
