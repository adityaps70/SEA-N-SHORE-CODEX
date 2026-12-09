'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { requirePlatformAdministratorUser } from '@/features/admin/access'
import { siteOrigin } from '@/lib/site-url'
import { plainIssueMessage } from '@/lib/validation/plain-messages'
import { prepareGuideCoverUpload, verifyGuideCover } from './guide-cover'
import { guidePlainText, sanitizeGuideHtml } from './guide-html'
import { GUIDE_LIMITS, GUIDES_INDEX_PATH, guidePath, guideSlugFrom, isGuideCoverPath, isGuideSlug, parseRelatedLinks } from './guide-policy'
import { GuideSlugTakenError, GuidesUnavailableError, guidesRepository } from './repository'
import type { GuideInput } from './types'

/**
 * SEO round 1 (8): Admin › Guides. Platform administrators with admin MFA only (requirePlatformAdministratorUser),
 * like Admin › Site settings. Every change is audited and refreshes the public guide pages.
 */
export type GuideFormValues = {
  title: string
  slug: string
  summary: string
  bodyHtml: string
  coverPath: string
  coverAlt: string
  relatedLinks: string
}

export type GuideFormState = {
  status: 'idle' | 'success' | 'error'
  message?: string
  fieldErrors?: Partial<Record<keyof GuideFormValues | 'form', string>>
  values?: GuideFormValues
}

const NOT_ALLOWED = 'Only platform administrators with an authenticator app can change guides.'
const SAVE_FAILED = 'The guide could not be saved. Nothing was changed. Please try again.'
const NOT_READY = 'Guides are not switched on yet (the database update is still to be applied).'

const guideSchema = z.object({
  title: z.string().trim().min(1, 'Add a title.').max(GUIDE_LIMITS.title, `Keep the title to ${GUIDE_LIMITS.title} characters.`),
  slug: z.string().trim().max(GUIDE_LIMITS.slug, `Keep the address to ${GUIDE_LIMITS.slug} characters.`),
  summary: z.string().trim().min(1, 'Add a short summary.').max(GUIDE_LIMITS.summary, `Keep the summary to ${GUIDE_LIMITS.summary} characters.`),
  bodyHtml: z.string().max(GUIDE_LIMITS.bodyHtml, 'The article is too long. Split it into two guides.'),
  coverPath: z.string().trim(),
  coverAlt: z.string().trim().max(GUIDE_LIMITS.coverAlt, `Keep the image description to ${GUIDE_LIMITS.coverAlt} characters.`),
  relatedLinks: z.string(),
})

function formValues(formData: FormData): GuideFormValues {
  const text = (name: string) => String(formData.get(name) ?? '')
  return {
    title: text('title'),
    slug: text('slug'),
    summary: text('summary'),
    bodyHtml: text('bodyHtml'),
    coverPath: text('coverPath'),
    coverAlt: text('coverAlt'),
    relatedLinks: text('relatedLinks'),
  }
}

function siteHost() {
  try {
    return new URL(siteOrigin()).host
  } catch {
    return null
  }
}

function refresh(slugs: Array<string | null | undefined>) {
  revalidatePath(GUIDES_INDEX_PATH)
  for (const slug of new Set(slugs)) if (slug) revalidatePath(guidePath(slug))
  revalidatePath('/admin/guides')
}

function failure(error: unknown, values?: GuideFormValues): GuideFormState {
  if (error instanceof GuidesUnavailableError) return { status: 'error', message: NOT_READY, values }
  if (error instanceof GuideSlugTakenError) {
    return { status: 'error', message: 'Please fix the highlighted fields and try again.', fieldErrors: { slug: 'Another guide already uses this address.' }, values }
  }
  console.error('[guide_save_failed]', { code: (error as { code?: string } | null)?.code ?? null })
  return { status: 'error', message: SAVE_FAILED, values }
}

/** Checks the form and turns it into a guide row, or returns the fields to fix. */
async function guideInputFrom(values: GuideFormValues, existing: { slug: string; publishedAt: string | null; coverPath: string | null } | null) {
  const fieldErrors: NonNullable<GuideFormState['fieldErrors']> = {}
  const parsed = guideSchema.safeParse(values)
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? 'form') as keyof NonNullable<GuideFormState['fieldErrors']>
      fieldErrors[key] ??= plainIssueMessage(issue)
    }
    return { fieldErrors }
  }
  const data = parsed.data

  const slug = data.slug ? data.slug.toLowerCase() : guideSlugFrom(data.title)
  if (!isGuideSlug(slug)) fieldErrors.slug = 'Use lowercase letters, numbers and dashes, like "how-to-renew-your-coc".'
  // A published guide keeps its address, so links and search results to it keep working.
  if (existing?.publishedAt && slug !== existing.slug) fieldErrors.slug = 'The address cannot change once the guide has been published.'

  const bodyHtml = sanitizeGuideHtml(data.bodyHtml, siteHost())

  let coverPath: string | null = data.coverPath || null
  if (coverPath && coverPath !== existing?.coverPath) {
    if (!isGuideCoverPath(coverPath) || !(await verifyGuideCover(coverPath))) {
      fieldErrors.coverPath = 'The cover image could not be checked. Upload it again.'
      coverPath = null
    }
  }
  const coverAlt = coverPath ? data.coverAlt || null : null
  if (coverPath && !coverAlt) fieldErrors.coverAlt = 'Describe the cover image in a few words (for people using screen readers).'

  const related = parseRelatedLinks(data.relatedLinks)
  let relatedJobIds: string[] = []
  let relatedCourseIds: string[] = []
  if (related.unreadable.length) {
    fieldErrors.relatedLinks = `These lines are not a job or course link: ${related.unreadable.slice(0, 3).join(', ')}`
  } else if (related.jobIds.length > GUIDE_LIMITS.related || related.courseSlugs.length > GUIDE_LIMITS.related) {
    fieldErrors.relatedLinks = `Link at most ${GUIDE_LIMITS.related} jobs and ${GUIDE_LIMITS.related} courses.`
  } else {
    const [jobs, courses] = await Promise.all([
      guidesRepository.existingJobIds(related.jobIds),
      guidesRepository.courseIdsBySlugs(related.courseSlugs),
    ])
    const missingJobs = related.jobIds.filter((id) => !jobs.has(id))
    const missingCourses = related.courseSlugs.filter((slugValue) => !courses.has(slugValue))
    if (missingJobs.length || missingCourses.length) {
      const missing = [...missingJobs.map((id) => `job ${id}`), ...missingCourses.map((slugValue) => `course ${slugValue}`)]
      fieldErrors.relatedLinks = `Not found on Sea N Shore: ${missing.slice(0, 3).join(', ')}`
    }
    relatedJobIds = related.jobIds.filter((id) => jobs.has(id))
    relatedCourseIds = related.courseSlugs.flatMap((slugValue) => courses.get(slugValue) ?? [])
  }

  if (Object.keys(fieldErrors).length) return { fieldErrors }
  const guide: GuideInput = { slug, title: data.title, summary: data.summary, bodyHtml, coverPath, coverAlt, relatedJobIds, relatedCourseIds }
  return { guide }
}

/** Creates a guide (as a draft) or saves changes to one. A new guide then opens in its own edit page. */
export async function saveGuideAction(_previous: GuideFormState, formData: FormData): Promise<GuideFormState> {
  const values = formValues(formData)
  const guideId = String(formData.get('guideId') ?? '') || null
  let adminId: string
  try {
    adminId = (await requirePlatformAdministratorUser()).id
  } catch {
    return { status: 'error', message: NOT_ALLOWED, values }
  }

  let createdId: string | null = null
  try {
    const existing = guideId ? await guidesRepository.getById(guideId) : null
    if (guideId && !existing) return { status: 'error', message: 'This guide no longer exists.', values }
    const checked = await guideInputFrom(values, existing)
    if (!checked.guide) return { status: 'error', message: 'Please fix the highlighted fields and try again.', fieldErrors: checked.fieldErrors, values }

    if (existing) {
      await guidesRepository.update(existing.id, checked.guide, adminId)
      await guidesRepository.audit(adminId, 'guide.saved', existing.id, checked.guide.slug).catch(() => undefined)
      refresh([existing.slug, checked.guide.slug])
      const saved = { ...values, slug: checked.guide.slug, bodyHtml: checked.guide.bodyHtml }
      const live = existing.status === 'published' ? ' The public page shows the changes now.' : ''
      return { status: 'success', message: `Saved.${live}`, values: saved }
    }
    createdId = await guidesRepository.create(checked.guide, adminId)
    await guidesRepository.audit(adminId, 'guide.saved', createdId, checked.guide.slug).catch(() => undefined)
    refresh([checked.guide.slug])
  } catch (error) {
    return failure(error, values)
  }
  redirect(`/admin/guides/${createdId}?created=1`)
}

/** Publishes a draft (public, listed and in the sitemap) or turns a published guide back into a draft. */
export async function setGuideStatusAction(_previous: GuideFormState, formData: FormData): Promise<GuideFormState> {
  const guideId = String(formData.get('guideId') ?? '')
  const publish = formData.get('status') === 'published'
  let adminId: string
  try {
    adminId = (await requirePlatformAdministratorUser()).id
  } catch {
    return { status: 'error', message: NOT_ALLOWED }
  }
  try {
    const guide = await guidesRepository.getById(guideId)
    if (!guide) return { status: 'error', message: 'This guide no longer exists.' }
    if (publish && guidePlainText(guide.bodyHtml).length < 200) {
      return { status: 'error', message: 'Write the article first: a guide needs at least a few paragraphs before it is published.' }
    }
    const updated = await guidesRepository.setStatus(guide.id, publish ? 'published' : 'draft', adminId)
    if (!updated) return { status: 'error', message: 'This guide no longer exists.' }
    await guidesRepository.audit(adminId, publish ? 'guide.published' : 'guide.unpublished', guide.id, guide.slug).catch(() => undefined)
    refresh([guide.slug])
    return {
      status: 'success',
      message: publish ? `Published. It is live at ${guidePath(guide.slug)}.` : 'Unpublished. The guide is a draft again and no longer public.',
    }
  } catch (error) {
    return failure(error)
  }
}

/** Deletes a guide for good. Its cover stays in storage (covers are small and the path is not reused). */
export async function deleteGuideAction(_previous: GuideFormState, formData: FormData): Promise<GuideFormState> {
  const guideId = String(formData.get('guideId') ?? '')
  if (formData.get('confirm') !== 'delete') return { status: 'error', message: 'Type delete to confirm.' }
  let adminId: string
  try {
    adminId = (await requirePlatformAdministratorUser()).id
  } catch {
    return { status: 'error', message: NOT_ALLOWED }
  }
  try {
    const removed = await guidesRepository.remove(guideId)
    if (!removed) return { status: 'error', message: 'This guide no longer exists.' }
    await guidesRepository.audit(adminId, 'guide.deleted', removed.id, removed.slug).catch(() => undefined)
    refresh([removed.slug])
  } catch (error) {
    return failure(error)
  }
  redirect('/admin/guides?deleted=1')
}

export type GuideCoverUploadResult = { ok: true; uploadUrl: string; path: string } | { ok: false; error: string }

/** A short-lived upload link for a guide cover (PNG, JPEG or WebP, 5 MB or less). */
export async function createGuideCoverUploadAction(input: { contentType: string; size: number }): Promise<GuideCoverUploadResult> {
  try {
    await requirePlatformAdministratorUser()
  } catch {
    return { ok: false, error: NOT_ALLOWED }
  }
  try {
    const prepared = await prepareGuideCoverUpload({ contentType: String(input?.contentType ?? ''), size: Number(input?.size) })
    if (!prepared) return { ok: false, error: 'Choose a PNG, JPEG or WebP image of 5 MB or less.' }
    return { ok: true, ...prepared }
  } catch (error) {
    console.error('[guide_cover_presign_failed]', { code: (error as { code?: string } | null)?.code ?? null })
    return { ok: false, error: 'The upload could not be prepared. Please try again.' }
  }
}
