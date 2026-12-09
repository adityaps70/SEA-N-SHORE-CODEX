import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  allowed: true,
  revalidatePath: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`) }),
  verifyGuideCover: vi.fn(async () => true),
  prepareGuideCoverUpload: vi.fn(async () => ({ path: 'site/guides/5f1c1b52-3f0e-4d7c-9b39-2f8f3a1c5e10.png', uploadUrl: 'https://upload.example.com/signed' })),
  repo: {
    getById: vi.fn(),
    create: vi.fn(async () => '2b9a4a52-6f0e-4d7c-9b39-2f8f3a1c5e10'),
    update: vi.fn(async () => true),
    setStatus: vi.fn(),
    remove: vi.fn(),
    audit: vi.fn(async () => undefined),
    existingJobIds: vi.fn(async (ids: string[]) => new Set(ids)),
    courseIdsBySlugs: vi.fn(async (slugs: string[]) => new Map(slugs.map((slug) => [slug, `id-${slug}`]))),
  },
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('@/features/admin/access', () => ({
  requirePlatformAdministratorUser: vi.fn(async () => {
    if (!mocks.allowed) throw new Error('admin_forbidden')
    return { id: '44444444-4444-4444-8444-444444444444' }
  }),
}))
vi.mock('./guide-cover', () => ({ verifyGuideCover: mocks.verifyGuideCover, prepareGuideCoverUpload: mocks.prepareGuideCoverUpload }))
vi.mock('./repository', async (importOriginal) => ({
  ...await importOriginal<typeof import('./repository')>(),
  guidesRepository: mocks.repo,
}))

import { createGuideCoverUploadAction, deleteGuideAction, saveGuideAction, setGuideStatusAction } from './admin-actions'
import { GuideSlugTakenError, GuidesUnavailableError } from './repository'

const ADMIN = '44444444-4444-4444-8444-444444444444'
const GUIDE_ID = '1b9a4a52-6f0e-4d7c-9b39-2f8f3a1c5e10'
const JOB = '0b9a4a52-6f0e-4d7c-9b39-2f8f3a1c5e10'
const COVER = 'site/guides/5f1c1b52-3f0e-4d7c-9b39-2f8f3a1c5e10.webp'
const LONG_BODY = `<p>${'Sea service and documents. '.repeat(20)}</p>`

function form(entries: Record<string, string>) {
  const data = new FormData()
  for (const [key, value] of Object.entries(entries)) data.append(key, value)
  return data
}

const VALID = {
  title: 'How to renew your CoC in India',
  slug: '',
  summary: 'The documents and steps to renew a Certificate of Competency.',
  bodyHtml: '<h1>Steps</h1><p>First <script>x()</script>apply.</p>',
  coverPath: '',
  coverAlt: '',
  relatedLinks: '',
}

function existing(overrides: Record<string, unknown> = {}) {
  return {
    id: GUIDE_ID, slug: 'how-to-renew-your-coc-in-india', title: VALID.title, summary: VALID.summary, bodyHtml: LONG_BODY,
    coverPath: null, coverAlt: null, relatedJobIds: [], relatedCourseIds: [], status: 'draft', publishedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.allowed = true
  mocks.repo.getById.mockResolvedValue(null)
})

describe('Admin › Guides actions (SEO round 1, item 8)', () => {
  it('refuses anyone who is not a platform administrator with admin MFA', async () => {
    mocks.allowed = false
    expect((await saveGuideAction({ status: 'idle' }, form(VALID))).status).toBe('error')
    expect((await setGuideStatusAction({ status: 'idle' }, form({ guideId: GUIDE_ID, status: 'published' }))).status).toBe('error')
    expect((await deleteGuideAction({ status: 'idle' }, form({ guideId: GUIDE_ID, confirm: 'delete' }))).status).toBe('error')
    expect(await createGuideCoverUploadAction({ contentType: 'image/png', size: 1000 })).toMatchObject({ ok: false })
    expect(mocks.repo.create).not.toHaveBeenCalled()
    expect(mocks.repo.setStatus).not.toHaveBeenCalled()
    expect(mocks.repo.remove).not.toHaveBeenCalled()
  })

  it('creates a draft with a slug from the title and a cleaned article, audits it and opens its edit page', async () => {
    await expect(saveGuideAction({ status: 'idle' }, form(VALID))).rejects.toThrow(`redirect:/admin/guides/2b9a4a52-6f0e-4d7c-9b39-2f8f3a1c5e10?created=1`)
    expect(mocks.repo.create).toHaveBeenCalledWith({
      slug: 'how-to-renew-your-coc-in-india',
      title: VALID.title,
      summary: VALID.summary,
      bodyHtml: '<h2>Steps</h2><p>First apply.</p>',
      coverPath: null,
      coverAlt: null,
      relatedJobIds: [],
      relatedCourseIds: [],
    }, ADMIN)
    expect(mocks.repo.audit).toHaveBeenCalledWith(ADMIN, 'guide.saved', '2b9a4a52-6f0e-4d7c-9b39-2f8f3a1c5e10', 'how-to-renew-your-coc-in-india')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/guides')
  })

  it('names each field to fix', async () => {
    const state = await saveGuideAction({ status: 'idle' }, form({ ...VALID, title: '', summary: 'x'.repeat(301) }))
    expect(state.status).toBe('error')
    expect(state.fieldErrors).toMatchObject({ title: 'Add a title.', summary: 'Keep the summary to 300 characters.' })
    expect(state.values?.summary).toHaveLength(301)

    const slug = await saveGuideAction({ status: 'idle' }, form({ ...VALID, slug: 'Not a slug!' }))
    expect(slug.fieldErrors?.slug).toMatch(/lowercase letters/)
    expect(mocks.repo.create).not.toHaveBeenCalled()
  })

  it('links only jobs and courses that exist', async () => {
    mocks.repo.existingJobIds.mockResolvedValueOnce(new Set())
    const missing = await saveGuideAction({ status: 'idle' }, form({ ...VALID, relatedLinks: `https://seanshore.in/jobs/${JOB}` }))
    expect(missing.fieldErrors?.relatedLinks).toBe(`Not found on Sea N Shore: job ${JOB}`)

    const unreadable = await saveGuideAction({ status: 'idle' }, form({ ...VALID, relatedLinks: 'https://example.com/a page' }))
    expect(unreadable.fieldErrors?.relatedLinks).toMatch(/not a job or course link/)

    await expect(saveGuideAction({ status: 'idle' }, form({ ...VALID, relatedLinks: `/jobs/${JOB}\nhttps://seanshore.in/learn/courses/sire-2` }))).rejects.toThrow('redirect:')
    expect(mocks.repo.create).toHaveBeenCalledWith(expect.objectContaining({ relatedJobIds: [JOB], relatedCourseIds: ['id-sire-2'] }), ADMIN)
  })

  it('checks a new cover and asks for its description', async () => {
    mocks.verifyGuideCover.mockResolvedValueOnce(false)
    const bad = await saveGuideAction({ status: 'idle' }, form({ ...VALID, coverPath: COVER, coverAlt: 'Bridge' }))
    expect(bad.fieldErrors?.coverPath).toMatch(/Upload it again/)

    const noAlt = await saveGuideAction({ status: 'idle' }, form({ ...VALID, coverPath: COVER }))
    expect(noAlt.fieldErrors?.coverAlt).toMatch(/Describe the cover image/)

    const forged = await saveGuideAction({ status: 'idle' }, form({ ...VALID, coverPath: 'site/about/5f1c1b52-3f0e-4d7c-9b39-2f8f3a1c5e10.webp', coverAlt: 'x' }))
    expect(forged.fieldErrors?.coverPath).toBeTruthy()
    expect(mocks.repo.create).not.toHaveBeenCalled()
  })

  it('saves changes to a guide, and keeps the address of a published guide', async () => {
    mocks.repo.getById.mockResolvedValue(existing({ status: 'published', publishedAt: '2026-12-02T00:00:00.000Z', coverPath: COVER, coverAlt: 'Bridge' }))
    const saved = await saveGuideAction({ status: 'idle' }, form({ ...VALID, guideId: GUIDE_ID, slug: 'how-to-renew-your-coc-in-india', coverPath: COVER, coverAlt: 'Bridge' }))
    expect(saved).toMatchObject({ status: 'success', message: 'Saved. The public page shows the changes now.' })
    // The stored cover is not checked again.
    expect(mocks.verifyGuideCover).not.toHaveBeenCalled()
    expect(mocks.repo.update).toHaveBeenCalledWith(GUIDE_ID, expect.objectContaining({ coverPath: COVER, coverAlt: 'Bridge' }), ADMIN)
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/guides/how-to-renew-your-coc-in-india')

    const moved = await saveGuideAction({ status: 'idle' }, form({ ...VALID, guideId: GUIDE_ID, slug: 'new-address' }))
    expect(moved.fieldErrors?.slug).toBe('The address cannot change once the guide has been published.')
    expect(mocks.repo.update).toHaveBeenCalledTimes(1)
  })

  it('says when another guide has the address, or when guides are not switched on yet', async () => {
    mocks.repo.create.mockRejectedValueOnce(new GuideSlugTakenError())
    expect((await saveGuideAction({ status: 'idle' }, form(VALID))).fieldErrors?.slug).toBe('Another guide already uses this address.')
    mocks.repo.create.mockRejectedValueOnce(new GuidesUnavailableError())
    expect((await saveGuideAction({ status: 'idle' }, form(VALID))).message).toMatch(/not switched on yet/)
  })

  it('publishes only a written guide, and unpublishes', async () => {
    mocks.repo.getById.mockResolvedValue(existing({ bodyHtml: '<p>Too short</p>' }))
    const short = await setGuideStatusAction({ status: 'idle' }, form({ guideId: GUIDE_ID, status: 'published' }))
    expect(short.status).toBe('error')
    expect(mocks.repo.setStatus).not.toHaveBeenCalled()

    mocks.repo.getById.mockResolvedValue(existing())
    mocks.repo.setStatus.mockResolvedValue({ id: GUIDE_ID })
    const published = await setGuideStatusAction({ status: 'idle' }, form({ guideId: GUIDE_ID, status: 'published' }))
    expect(published).toMatchObject({ status: 'success', message: 'Published. It is live at /guides/how-to-renew-your-coc-in-india.' })
    expect(mocks.repo.setStatus).toHaveBeenCalledWith(GUIDE_ID, 'published', ADMIN)
    expect(mocks.repo.audit).toHaveBeenCalledWith(ADMIN, 'guide.published', GUIDE_ID, 'how-to-renew-your-coc-in-india')

    await setGuideStatusAction({ status: 'idle' }, form({ guideId: GUIDE_ID, status: 'draft' }))
    expect(mocks.repo.setStatus).toHaveBeenLastCalledWith(GUIDE_ID, 'draft', ADMIN)
    expect(mocks.repo.audit).toHaveBeenLastCalledWith(ADMIN, 'guide.unpublished', GUIDE_ID, 'how-to-renew-your-coc-in-india')
  })

  it('deletes only after the admin types delete', async () => {
    expect((await deleteGuideAction({ status: 'idle' }, form({ guideId: GUIDE_ID, confirm: 'yes' }))).status).toBe('error')
    expect(mocks.repo.remove).not.toHaveBeenCalled()
    mocks.repo.remove.mockResolvedValue({ id: GUIDE_ID, slug: 'old-guide' })
    await expect(deleteGuideAction({ status: 'idle' }, form({ guideId: GUIDE_ID, confirm: 'delete' }))).rejects.toThrow('redirect:/admin/guides?deleted=1')
    expect(mocks.repo.audit).toHaveBeenCalledWith(ADMIN, 'guide.deleted', GUIDE_ID, 'old-guide')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/guides/old-guide')
  })

  it('gives a cover upload link only for a supported image', async () => {
    mocks.prepareGuideCoverUpload.mockResolvedValueOnce(null as never)
    expect(await createGuideCoverUploadAction({ contentType: 'image/gif', size: 1000 })).toMatchObject({ ok: false })
    expect(await createGuideCoverUploadAction({ contentType: 'image/png', size: 1000 })).toMatchObject({ ok: true, uploadUrl: 'https://upload.example.com/signed' })
  })
})
