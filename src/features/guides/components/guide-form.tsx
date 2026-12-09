'use client'

import { useActionState, useEffect, useRef, useState } from 'react'
import { FormErrorSummary, focusFirstFormError } from '@/components/ui/form-error-summary'
import { supportInputClass, supportPrimaryButtonClass, supportSecondaryButtonClass } from '@/features/support/components/form-styles'
import { downscaleImage, imageReencodeErrorMessage } from '@/lib/images/downscale-image'
import { createGuideCoverUploadAction, saveGuideAction, type GuideFormState, type GuideFormValues } from '../admin-actions'
import { GUIDE_COVER_MAX_BYTES, GUIDE_COVER_MIME_TYPES, GUIDE_LIMITS, guideSlugFrom } from '../guide-policy'
import { GuideBodyEditor } from './guide-body-editor'

/** SEO round 1 (8): Admin › Guides › new or edit. */
const FIELD_LABELS: Record<keyof GuideFormValues, string> = {
  title: 'Title',
  slug: 'Address',
  summary: 'Summary',
  bodyHtml: 'Article',
  coverPath: 'Cover image',
  coverAlt: 'Cover image description',
  relatedLinks: 'Related jobs and courses',
}

const labelClass = 'text-sm font-medium text-navy-900'
const hintClass = 'text-xs text-muted'
const errorClass = 'text-sm text-red-700'

async function uploadCover(picked: File): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const refused = { ok: false, error: 'Choose a PNG, JPEG or WebP image of 5 MB or less.' } as const
  if (!(picked.type in GUIDE_COVER_MIME_TYPES)) return refused
  let file: File
  try {
    // Re-encoded in the browser (like every other upload), so EXIF metadata such as GPS is removed.
    file = await downscaleImage(picked, 'cover')
  } catch (prepareError) {
    return { ok: false, error: imageReencodeErrorMessage(prepareError, 'The image could not be uploaded. Please try again.') }
  }
  if (!(file.type in GUIDE_COVER_MIME_TYPES) || file.size > GUIDE_COVER_MAX_BYTES) return refused
  const prepared = await createGuideCoverUploadAction({ contentType: file.type, size: file.size })
  if (!prepared.ok) return prepared
  try {
    const response = await fetch(prepared.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file })
    if (!response.ok) return { ok: false, error: 'The image could not be uploaded. Please try again.' }
  } catch {
    return { ok: false, error: 'The image could not be uploaded. Check your connection and try again.' }
  }
  return { ok: true, path: prepared.path }
}

function describedBy(...ids: Array<string | false | null | undefined>) {
  return ids.filter(Boolean).join(' ') || undefined
}

export function GuideForm({ guideId, initial, coverSrc, slugLocked, siteOrigin }: {
  guideId: string | null
  initial: GuideFormValues
  coverSrc: string | null
  /** A published guide keeps its address. */
  slugLocked: boolean
  siteOrigin: string
}) {
  const [values, setValues] = useState<GuideFormValues>(initial)
  const [state, formAction, pending] = useActionState<GuideFormState, FormData>(async (previous, formData) => {
    const next = await saveGuideAction(previous, formData)
    // The saved address and article as the server cleaned them.
    if (next.status === 'success' && next.values) setValues(next.values)
    return next
  }, { status: 'idle' })
  const formRef = useRef<HTMLFormElement>(null)
  const [slugTouched, setSlugTouched] = useState(Boolean(initial.slug))
  const [coverPreview, setCoverPreview] = useState<string | null>(coverSrc)
  const [coverMessage, setCoverMessage] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const errors = state.status === 'error' ? state.fieldErrors ?? {} : {}

  useEffect(() => {
    if (state.status === 'error') focusFirstFormError(formRef.current)
  }, [state])

  const set = (key: keyof GuideFormValues) => (value: string) => setValues((current) => ({ ...current, [key]: value }))
  const slugShown = slugTouched || slugLocked ? values.slug : guideSlugFrom(values.title)

  return (
    <form ref={formRef} action={formAction} noValidate className="grid gap-6">
      {guideId ? <input type="hidden" name="guideId" value={guideId} /> : null}
      <input type="hidden" name="bodyHtml" value={values.bodyHtml} />
      <input type="hidden" name="coverPath" value={values.coverPath} />

      <FormErrorSummary
        error={state.status === 'error' ? state.message : null}
        fieldErrors={Object.fromEntries(Object.entries(errors).map(([key, message]) => [key, message ? [message] : undefined]))}
        fieldLabels={FIELD_LABELS}
      />
      {state.status === 'success' ? <p role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900">{state.message}</p> : null}

      <div className="grid gap-1.5">
        <label htmlFor="guide-title" className={labelClass}>Title</label>
        <input id="guide-title" name="title" value={values.title} maxLength={GUIDE_LIMITS.title} onChange={(event) => set('title')(event.target.value)}
          aria-invalid={Boolean(errors.title)} aria-describedby={describedBy(errors.title && 'guide-title-error', 'guide-title-hint')} className={supportInputClass} />
        {errors.title ? <p id="guide-title-error" className={errorClass}>{errors.title}</p> : null}
        <p id="guide-title-hint" className={hintClass}>What a seafarer would search for, e.g. “How to renew your CoC in India”. {values.title.length}/{GUIDE_LIMITS.title}</p>
      </div>

      <div className="grid gap-1.5">
        <label htmlFor="guide-slug" className={labelClass}>Address</label>
        <div className="flex min-w-0 items-center gap-1 text-sm text-muted">
          <span className="shrink-0">{siteOrigin.replace(/^https?:\/\//, '')}/guides/</span>
          <input id="guide-slug" name="slug" value={slugShown} maxLength={GUIDE_LIMITS.slug} readOnly={slugLocked}
            onChange={(event) => { setSlugTouched(true); set('slug')(event.target.value) }}
            aria-invalid={Boolean(errors.slug)} aria-describedby={describedBy(errors.slug && 'guide-slug-error', 'guide-slug-hint')}
            className={`${supportInputClass} ${slugLocked ? 'bg-mist-50' : ''}`} />
        </div>
        {errors.slug ? <p id="guide-slug-error" className={errorClass}>{errors.slug}</p> : null}
        <p id="guide-slug-hint" className={hintClass}>
          {slugLocked ? 'Published guides keep their address, so links to them keep working.' : 'Lowercase letters, numbers and dashes. Made from the title unless you change it.'}
        </p>
      </div>

      <div className="grid gap-1.5">
        <label htmlFor="guide-summary" className={labelClass}>Summary</label>
        <textarea id="guide-summary" name="summary" rows={3} value={values.summary} maxLength={GUIDE_LIMITS.summary} onChange={(event) => set('summary')(event.target.value)}
          aria-invalid={Boolean(errors.summary)} aria-describedby={describedBy(errors.summary && 'guide-summary-error', 'guide-summary-hint')} className={`${supportInputClass} py-2.5`} />
        {errors.summary ? <p id="guide-summary-error" className={errorClass}>{errors.summary}</p> : null}
        <p id="guide-summary-hint" className={hintClass}>
          Shown on the guides list and in Google results (the first 160 characters). {values.summary.length}/{GUIDE_LIMITS.summary}
        </p>
      </div>

      <div className="grid gap-1.5">
        <p id="guide-body-label" className={labelClass}>Article</p>
        <GuideBodyEditor id="guide-body" value={initial.bodyHtml} onChange={set('bodyHtml')} invalid={Boolean(errors.bodyHtml)}
          describedBy={describedBy(errors.bodyHtml && 'guide-body-error', 'guide-body-hint')} />
        {errors.bodyHtml ? <p id="guide-body-error" className={errorClass}>{errors.bodyHtml}</p> : null}
        <p id="guide-body-hint" className={hintClass}>Use Heading for each main step. The title is the page’s main heading, so the article starts with text or a Heading.</p>
      </div>

      <fieldset className="grid gap-3 rounded-2xl border border-mist-100 p-4">
        <legend className="px-1 text-sm font-semibold text-navy-950">Cover image (optional)</legend>
        <div className="flex flex-wrap items-center gap-3">
          {values.coverPath && coverPreview ? (
            // eslint-disable-next-line @next/next/no-img-element -- an admin preview of a signed or local (blob:) image
            <img src={coverPreview} alt="" className="h-20 w-36 rounded-lg border border-mist-100 bg-white object-cover" />
          ) : null}
          <input id="guide-cover" type="file" accept={Object.keys(GUIDE_COVER_MIME_TYPES).join(',')} disabled={uploading}
            aria-label="Cover image" aria-invalid={Boolean(errors.coverPath)} aria-describedby="guide-cover-status"
            className="min-w-0 max-w-full text-sm text-navy-900 file:mr-3 file:min-h-11 file:cursor-pointer file:rounded-lg file:border file:border-mist-200 file:bg-white file:px-3 file:text-sm file:font-semibold"
            onChange={async (event) => {
              const file = event.target.files?.[0]
              if (!file) return
              setUploading(true)
              setCoverMessage('Uploading…')
              const result = await uploadCover(file)
              setUploading(false)
              if (!result.ok) {
                setCoverMessage(result.error)
                event.target.value = ''
                return
              }
              set('coverPath')(result.path)
              setCoverPreview(URL.createObjectURL(file))
              setCoverMessage('Uploaded. Save the guide to keep it.')
            }} />
          {values.coverPath ? (
            <button type="button" className={supportSecondaryButtonClass} onClick={() => { set('coverPath')(''); setCoverPreview(null); setCoverMessage('Cover removed. Save the guide to keep the change.') }}>
              Remove cover
            </button>
          ) : null}
        </div>
        <p id="guide-cover-status" role="status" aria-live="polite" className={errors.coverPath ? errorClass : hintClass}>
          {errors.coverPath ?? coverMessage ?? 'PNG, JPEG or WebP, 5 MB or less. Wide images (about 1200 × 630) look best when shared.'}
        </p>
        <div className="grid gap-1.5">
          <label htmlFor="guide-cover-alt" className={labelClass}>Describe the image</label>
          <input id="guide-cover-alt" name="coverAlt" value={values.coverAlt} maxLength={GUIDE_LIMITS.coverAlt} onChange={(event) => set('coverAlt')(event.target.value)}
            aria-invalid={Boolean(errors.coverAlt)} aria-describedby={errors.coverAlt ? 'guide-cover-alt-error' : undefined} className={supportInputClass} />
          {errors.coverAlt ? <p id="guide-cover-alt-error" className={errorClass}>{errors.coverAlt}</p> : null}
        </div>
      </fieldset>

      <div className="grid gap-1.5">
        <label htmlFor="guide-related" className={labelClass}>Related jobs and courses (optional)</label>
        <textarea id="guide-related" name="relatedLinks" rows={4} value={values.relatedLinks} onChange={(event) => set('relatedLinks')(event.target.value)}
          aria-invalid={Boolean(errors.relatedLinks)} aria-describedby={describedBy(errors.relatedLinks && 'guide-related-error', 'guide-related-hint')}
          className={`${supportInputClass} py-2.5 font-mono text-sm`} />
        {errors.relatedLinks ? <p id="guide-related-error" className={errorClass}>{errors.relatedLinks}</p> : null}
        <p id="guide-related-hint" className={hintClass}>
          One link per line: a job (…/jobs/…) or a course (…/learn/courses/…). Up to {GUIDE_LIMITS.related} of each. The guide shows only the jobs that are still open.
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={pending || uploading} className={supportPrimaryButtonClass}>
          {pending ? 'Saving…' : guideId ? 'Save changes' : 'Save draft'}
        </button>
      </div>
    </form>
  )
}
