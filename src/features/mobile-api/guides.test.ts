import { describe, expect, it, vi } from 'vitest'
import { createMobileGuides, type MobileGuidesDependencies } from './guides'

const viewer = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const guide = {
  id: 'g1', slug: 'ballast-water-basics', title: 'Ballast water basics', summary: 'What every cadet should know.', bodyHtml: '<p>Hello</p><script>x</script>',
  coverPath: 'guides/cover.webp', coverAlt: 'A ship', relatedJobIds: ['j1'], relatedCourseIds: ['c1'], status: 'published' as const,
  publishedAt: '2026-11-01T00:00:00.000Z', createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z',
}

function setup(overrides: Partial<MobileGuidesDependencies> = {}) {
  const deps: MobileGuidesDependencies = {
    listPublished: vi.fn(async () => [guide]),
    getPublishedBySlug: vi.fn(async () => guide),
    relatedJobs: vi.fn(async () => [{ id: 'j1', title: 'Second Officer', companyName: 'Placeholder Shipping', location: null }]),
    relatedCourses: vi.fn(async () => [{ id: 'c1', slug: 'ballast', title: 'Ballast', publisherName: 'Placeholder Academy' }]),
    coverUrl: vi.fn(async (path: string | null) => (path ? `https://media.example/${path}` : null)),
    sanitize: vi.fn((html: string) => html.replace(/<script>.*<\/script>/, '')),
    readingMinutes: vi.fn(() => 1),
    isGuideSlug: (slug: string) => /^[a-z0-9-]+$/.test(slug),
    webUrl: (slug: string) => `https://seanshore.example/guides/${slug}`,
    ...overrides,
  }
  return { guides: createMobileGuides(deps), deps }
}

describe('mobile guides', () => {
  it('lists the published guides as cards', async () => {
    const { guides } = setup()
    expect(await (await guides.list()).json()).toEqual({ guides: [{
      slug: 'ballast-water-basics', title: 'Ballast water basics', summary: 'What every cadet should know.', coverUrl: 'https://media.example/guides/cover.webp',
      coverAlt: 'A ship', publishedAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z',
    }] })
  })

  it('shows one guide with the website’s sanitised body and its open related jobs and public courses', async () => {
    const { guides, deps } = setup()
    const body = await (await guides.guide(viewer, 'ballast-water-basics')).json()
    expect(body.guide.bodyHtml).toBe('<p>Hello</p>')
    expect(body.guide.readingMinutes).toBe(1)
    expect(body.guide.webUrl).toBe('https://seanshore.example/guides/ballast-water-basics')
    expect(body.relatedJobs).toHaveLength(1)
    expect(body.relatedCourses).toHaveLength(1)
    expect(deps.relatedJobs).toHaveBeenCalledWith(['j1'])
    expect(deps.relatedCourses).toHaveBeenCalledWith(['c1'])
  })

  it('404s for a draft, missing or malformed guide, and still shows a guide when related items fail', async () => {
    expect((await setup({ getPublishedBySlug: vi.fn(async () => null) }).guides.guide(viewer, 'draft')).status).toBe(404)
    const { guides, deps } = setup()
    expect((await guides.guide(viewer, '../x')).status).toBe(404)
    expect(deps.getPublishedBySlug).not.toHaveBeenCalled()
    const partial = await setup({ relatedJobs: vi.fn(async () => { throw new Error('db') }) }).guides.guide(viewer, 'ballast-water-basics')
    expect((await partial.json()).relatedJobs).toEqual([])
  })
})
