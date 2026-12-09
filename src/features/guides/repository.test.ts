import type { QueryResultRow } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import { createGuidesRepository, GuideSlugTakenError, GuidesUnavailableError } from './repository'

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

const missingTable = Object.assign(new Error('relation "public.guides" does not exist'), { code: '42P01' })
const ROW = {
  id: '1b9a4a52-6f0e-4d7c-9b39-2f8f3a1c5e10',
  slug: 'how-to-renew-your-coc',
  title: 'How to renew your CoC',
  summary: 'Steps.',
  cover_path: null,
  cover_alt: null,
  status: 'published',
  published_at: new Date('2026-12-01T00:00:00.000Z'),
  updated_at: new Date('2026-12-05T00:00:00.000Z'),
  created_at: new Date('2026-11-30T00:00:00.000Z'),
  body_html: '<p>Body</p>',
  related_job_ids: null,
  related_course_ids: ['2b9a4a52-6f0e-4d7c-9b39-2f8f3a1c5e10'],
}

describe('guides repository (SEO round 1, item 8)', () => {
  it('reads published guides only, with ISO dates', async () => {
    const query = vi.fn<Query>(async () => [ROW])
    const repository = createGuidesRepository({ query })
    const guide = await repository.getPublishedBySlug('how-to-renew-your-coc')
    expect(query.mock.calls[0]![0]).toContain("g.status = 'published'")
    expect(guide).toMatchObject({ publishedAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-05T00:00:00.000Z', relatedJobIds: [], relatedCourseIds: [ROW.related_course_ids[0]] })
    expect(await repository.listSitemap()).toEqual([{ slug: ROW.slug, updatedAt: '2026-12-05T00:00:00.000Z' }])
  })

  it('shows no guides on public pages until the migration is applied, and tells admins why', async () => {
    const repository = createGuidesRepository({ query: vi.fn(async () => { throw missingTable }) })
    expect(await repository.listPublished()).toEqual([])
    expect(await repository.getPublishedBySlug('x')).toBeNull()
    expect(await repository.listSitemap()).toEqual([])
    await expect(repository.listAll()).rejects.toBeInstanceOf(GuidesUnavailableError)
  })

  it('reports a taken address and passes other errors on', async () => {
    const taken = createGuidesRepository({ query: vi.fn(async () => { throw Object.assign(new Error('duplicate'), { code: '23505' }) }) })
    const input = { slug: 'a', title: 'A', summary: 'B', bodyHtml: '', coverPath: null, coverAlt: null, relatedJobIds: [], relatedCourseIds: [] }
    await expect(taken.create(input, 'admin')).rejects.toBeInstanceOf(GuideSlugTakenError)
    const down = createGuidesRepository({ query: vi.fn(async () => { throw new Error('db down') }) })
    await expect(down.listPublished()).rejects.toThrow('db down')
  })

  it('keeps the first publication date when a guide is published again', async () => {
    const query = vi.fn<Query>(async () => [ROW])
    await createGuidesRepository({ query }).setStatus(ROW.id, 'published', 'admin')
    expect(query.mock.calls[0]![0]).toContain("when $2 = 'published' then coalesce(g.published_at, now())")
  })

  it('shows only related jobs that are live and courses that are public', async () => {
    const query = vi.fn<Query>(async () => [])
    const repository = createGuidesRepository({ query })
    expect(await repository.liveRelatedJobs([])).toEqual([])
    expect(query).not.toHaveBeenCalled()
    await repository.liveRelatedJobs([ROW.id])
    await repository.publicRelatedCourses([ROW.id])
    expect(query.mock.calls[0]![0]).toMatch(/j\.status = 'published'|deleted_at is null/)
    expect(query.mock.calls[1]![0]).toContain('course.is_discoverable = true')
  })

  it('audits admin changes against the guide', async () => {
    const query = vi.fn<Query>(async () => [])
    await createGuidesRepository({ query }).audit('admin', 'guide.published', ROW.id, ROW.slug)
    expect(query).toHaveBeenCalledWith(expect.stringContaining('insert into public.audit_events'), ['admin', 'guide.published', ROW.id, JSON.stringify({ slug: ROW.slug })])
  })
})
