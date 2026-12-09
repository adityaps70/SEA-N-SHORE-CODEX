'use client'

import Image from 'next/image'
import { useActionState, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { ImageUp } from 'lucide-react'
import { FormErrorSummary } from '@/components/ui/form-error-summary'
import { ImageCropDialog } from '@/components/ui/image-crop-dialog'
import { submitWithoutReset } from '@/lib/forms/submit-without-reset'
import { downscaleImage, imageReencodeErrorMessage, isDownscalableImage } from '@/lib/images/downscale-image'
import { updateOrganizationBranding, requestOrganizationMediaUploadAction, completeOrganizationMediaUploadAction, type OrganizationBrandingActionState } from '../workspace-actions'
import type { OrganizationWorkspace } from '../workspace-repository'
import { WELLBEING_SERVICES, isWellbeingType, organizationTypeHasField } from '../organization-types'
import {
  BRANDING_IMAGE_TYPES,
  COMPANY_SIZES,
  TAGLINE_MAX_LENGTH,
  brandingImagesProblem,
  organizationCoverUrl,
  organizationLogoUrl,
} from '../organization-page-profile'
import { pluralize } from '@/lib/format'
import { CountrySelect } from '@/features/countries/components/country-select'
import { HEAD_OFFICE_LIMITS } from '../head-office'

const initialState: OrganizationBrandingActionState = {}
const IMAGE_TYPES = new Set<string>(BRANDING_IMAGE_TYPES)

type BrandingImageKind = 'logo' | 'cover'

/** Logos sit in a square tile; covers are the 4:1 banner (1584 × 396) recommended below. */
const CROP: Record<BrandingImageKind, { aspect: number; title: string }> = {
  logo: { aspect: 1, title: 'Adjust your logo' },
  cover: { aspect: 4, title: 'Adjust your cover photo' },
}

function usePreview() {
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview)
  }, [preview])
  function previewFile(file: File | null | undefined) {
    setPreview(file && IMAGE_TYPES.has(file.type) && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null)
  }
  return [preview, previewFile] as const
}

function chosenFile(value: FormDataEntryValue | null) {
  return value instanceof File && value.size > 0 ? value : null
}

export function OrganizationBrandingForm({ workspace }: { workspace: OrganizationWorkspace }) {
  const [state, formAction, pending] = useActionState(updateOrganizationBranding, initialState)
  const [clientError, setClientError] = useState<string | null>(null)
  const [mediaUploading, setMediaUploading] = useState(false)
  const [mediaSuccess, setMediaSuccess] = useState<BrandingImageKind | null>(null)
  const [logoPreview, previewLogo] = usePreview()
  const [coverPreview, previewCover] = usePreview()
  const [cropping, setCropping] = useState<{ kind: BrandingImageKind; file: File } | null>(null)
  const logoInputRef = useRef<HTMLInputElement>(null)
  const coverInputRef = useRef<HTMLInputElement>(null)
  const [removeCover, setRemoveCover] = useState(false)
  const [tagline, setTagline] = useState(workspace.tagline ?? '')
  const inputClass = 'mt-1 min-h-11 w-full rounded-xl border border-mist-100 bg-white px-3 text-sm font-normal text-navy-950 outline-none focus:border-ocean-500 focus:ring-2 focus:ring-ocean-100'
  const labelClass = 'block text-sm font-semibold text-navy-950'
  const hintClass = 'mt-1 block text-xs font-normal text-muted'
  const fileClass = 'block w-full cursor-pointer text-sm text-muted file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-navy-950 file:px-3 file:py-2 file:text-xs file:font-bold file:text-white hover:file:bg-navy-900'
  const error = (name: string) => state.fieldErrors?.[name]?.[0]
  const headOffice = workspace.details.headOffice
  // Keep maritime fields for types that use them, or when older data is already stored.
  const showOperations = organizationTypeHasField(workspace.organizationType, 'fleetSummary') || Boolean(workspace.fleetSummary)
  const showVesselTypes = organizationTypeHasField(workspace.organizationType, 'vesselTypes') || workspace.vesselTypes.length > 0
  const wellbeing = isWellbeingType(workspace.organizationType)
  const logoUrl = organizationLogoUrl(workspace)
  const coverUrl = removeCover ? null : coverPreview ?? organizationCoverUrl(workspace)

  const inputFor = (kind: BrandingImageKind) => (kind === 'logo' ? logoInputRef : coverInputRef).current
  const previewFor = (kind: BrandingImageKind) => (kind === 'logo' ? previewLogo : previewCover)

  /** A photo the browser can re-encode is framed in the crop dialog first; anything else previews as picked. */
  async function uploadMedia(kind: BrandingImageKind, picked: File) {
    setMediaUploading(true)
    setClientError(null)
    setMediaSuccess(null)
    try {
      // Round P3: always re-encoded in the browser, so EXIF metadata (GPS included) is removed.
      const file = await downscaleImage(picked, kind === 'logo' ? 'logo' : 'cover')
      const ticket = await requestOrganizationMediaUploadAction({
        companyId: workspace.id, kind, contentType: file.type, size: file.size,
      })
      if (!ticket.success || !ticket.uploadUrl || !ticket.key) throw new Error('Upload failed, try again')
      const result = await fetch(ticket.uploadUrl, {
        method: 'PUT', headers: { 'Content-Type': file.type }, body: file,
      })
      if (!result.ok) throw new Error('Upload failed, try again')
      const complete = await completeOrganizationMediaUploadAction({ companyId: workspace.id, kind, key: ticket.key })
      if (!complete.success) throw new Error('Upload failed, try again')
      previewFor(kind)(file)
      setMediaSuccess(kind)
      if (kind === 'cover') setRemoveCover(false)
      const input = inputFor(kind)
      if (input) input.value = ''
    } finally {
      setMediaUploading(false)
    }
  }

  function onImageChange(kind: BrandingImageKind, event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    if (IMAGE_TYPES.has(file.type) && isDownscalableImage(file)) {
      setCropping({ kind, file })
      return
    }
    void uploadMedia(kind, file).catch((uploadError) => setClientError(imageReencodeErrorMessage(uploadError, 'Upload failed, try again')))
  }

  function cancelCrop() {
    if (!cropping) return
    const input = inputFor(cropping.kind)
    if (input) input.value = ''
    previewFor(cropping.kind)(null)
    setCropping(null)
  }

  async function saveCrop(cropped: File) {
    if (!cropping) return
    await uploadMedia(cropping.kind, cropped)
    setCropping(null)
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget)
    const message = brandingImagesProblem(chosenFile(data.get('logo')), chosenFile(data.get('cover')))
    setClientError(message)
    if (message || mediaUploading || cropping) {
      event.preventDefault()
      return
    }
    // Hotfix P2: no React form reset, so an error never wipes the other fields.
    submitWithoutReset(event, formAction)
  }

  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-5">
      <input type="hidden" name="companyId" value={workspace.id} />
      <FormErrorSummary
        error={cropping ? state.error : clientError ?? state.error}
        fieldErrors={clientError ? undefined : state.fieldErrors}
        fieldLabels={{
          website: 'Website',
          description: 'Organization description',
          tagline: 'Tagline',
          companySize: 'Company size',
          specialties: 'Specialities',
          fleetSummary: 'Operations summary',
          vesselTypes: 'Vessel types',
          officeLocations: 'Office locations',
          headOfficeStreet: 'Head office street address',
          headOfficeLocality: 'Head office town or city',
          headOfficeRegion: 'Head office state or region',
          headOfficePostalCode: 'Head office postal code',
          headOfficeCountry: 'Head office country',
          servicesOffered: 'Services offered',
          languages: 'Languages',
          helpline24x7: '24/7 helpline',
        }}
      />

      {state.success && !clientError ? <p role="status" className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-900">Page details saved. Members see the changes on your organization page now.</p> : null}

      {mediaSuccess ? <p role="status" className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-900">{mediaSuccess === "logo" ? "Logo updated" : "Cover updated"}</p> : null}
      <section aria-labelledby="branding-images-heading" className="rounded-2xl border border-mist-100 bg-white p-5 shadow-[var(--shadow-card)] sm:p-6">
        <h2 id="branding-images-heading" className="text-base font-bold text-navy-950">Logo and cover image</h2>
        <div className="mt-4 overflow-hidden rounded-2xl border border-mist-100">
          <div aria-hidden="true" className="relative h-28 bg-[linear-gradient(115deg,var(--navy-950),var(--ocean-700)_58%,var(--teal-500))] sm:h-36">
            {coverUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- local preview or private media route
              <img src={coverUrl} alt="" className="size-full object-cover" />
            ) : null}
          </div>
          <div className="-mt-9 px-4 pb-3">
            <span className="relative grid size-18 place-items-center overflow-hidden rounded-2xl border-4 border-white bg-white shadow-sm">
              {logoPreview ? (
                // eslint-disable-next-line @next/next/no-img-element -- local preview of the chosen file
                <img src={logoPreview} alt="" className="size-full object-contain" />
              ) : logoUrl ? (
                <Image src={logoUrl} alt="" width={72} height={72} unoptimized className="size-full bg-white object-contain" />
              ) : (
                <ImageUp aria-hidden="true" className="size-6 text-ocean-700" />
              )}
            </span>
            <p className="mt-1 text-xs text-muted">Preview of your page header</p>
          </div>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className={labelClass}>
            Organization logo
            <input ref={logoInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => onImageChange('logo', event)} className={`${fileClass} mt-2`} />
            <span className={hintClass}>Square image works best. JPG, PNG or WebP, up to 5 MB. Leave empty to keep the current logo.</span>
          </label>
          <div>
            <label className={labelClass}>
              Cover image
              <input ref={coverInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => onImageChange('cover', event)} className={`${fileClass} mt-2`} />
              <span className={hintClass}>Wide image, about 1584 × 396 pixels. JPG, PNG or WebP, up to 5 MB.</span>
            </label>
            {workspace.coverPath ? (
              <label className="mt-2 inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-mist-100 px-3 text-sm text-navy-900 hover:bg-mist-50 has-[:checked]:border-red-200 has-[:checked]:bg-red-50">
                <input type="checkbox" name="removeCover" checked={removeCover} onChange={(event) => setRemoveCover(event.target.checked)} className="size-4 accent-red-700" />
                Remove the cover image
              </label>
            ) : null}
          </div>
        </div>
      </section>

      <section aria-labelledby="branding-details-heading" className="rounded-2xl border border-mist-100 bg-white p-5 shadow-[var(--shadow-card)] sm:p-6">
        <h2 id="branding-details-heading" className="text-base font-bold text-navy-950">Page details</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className={labelClass + ' sm:col-span-2'}>
            Tagline
            <input
              name="tagline"
              maxLength={TAGLINE_MAX_LENGTH}
              value={tagline}
              onChange={(event) => setTagline(event.target.value)}
              className={inputClass}
              placeholder="For example: Ship management for tankers and gas carriers since 1998"
              aria-describedby="tagline-hint"
            />
            <span id="tagline-hint" className={hintClass}>
              One line shown under your name. {pluralize(TAGLINE_MAX_LENGTH - tagline.length, 'character')} left. Leave empty to use the first line of the description.
            </span>
            {error('tagline') ? <span className="mt-1 block text-xs text-red-700">{error('tagline')}</span> : null}
          </label>

          <label className={labelClass}>
            Company size
            <select name="companySize" defaultValue={workspace.companySize ?? ''} className={inputClass}>
              <option value="">Not shown</option>
              {COMPANY_SIZES.map((size) => <option key={size.value} value={size.value}>{size.label}</option>)}
            </select>
            {error('companySize') ? <span className="mt-1 block text-xs text-red-700">{error('companySize')}</span> : null}
          </label>

          <label className={labelClass}>
            Website
            <input name="website" type="url" maxLength={320} defaultValue={workspace.website ?? ''} className={inputClass} placeholder="https://" />
            {error('website') ? <span className="mt-1 block text-xs text-red-700">{error('website')}</span> : null}
          </label>

          <label className={labelClass + ' sm:col-span-2'}>
            Office locations
            <input name="officeLocations" maxLength={2000} defaultValue={workspace.officeLocations.join(', ')} className={inputClass} placeholder="Mumbai, Singapore" />
            <span className={hintClass}>Separate with commas. The first location is shown as your headquarters.</span>
            {error('officeLocations') ? <span className="mt-1 block text-xs text-red-700">{error('officeLocations')}</span> : null}
          </label>

          {/* SEO round 1 (2b): the head office postal address search engines show for the organization and its jobs. */}
          <fieldset className="grid gap-4 rounded-2xl border border-mist-100 p-4 sm:col-span-2 sm:grid-cols-2">
            <legend className="px-1 text-sm font-semibold text-navy-950">Head office address (optional)</legend>
            <p className={hintClass + ' sm:col-span-2 -mt-1'}>Google uses it to place your jobs in Google Jobs and on maps. It is public, like your office locations.</p>
            <label className={labelClass + ' sm:col-span-2'}>
              Street address
              <input name="headOfficeStreet" maxLength={HEAD_OFFICE_LIMITS.street} autoComplete="street-address" defaultValue={headOffice?.street ?? ''} className={inputClass} placeholder="Building, street" />
              {error('headOfficeStreet') ? <span className="mt-1 block text-xs text-red-700">{error('headOfficeStreet')}</span> : null}
            </label>
            <label className={labelClass}>
              Town or city
              <input name="headOfficeLocality" maxLength={HEAD_OFFICE_LIMITS.locality} autoComplete="address-level2" defaultValue={headOffice?.locality ?? ''} className={inputClass} placeholder="Mumbai" />
              {error('headOfficeLocality') ? <span className="mt-1 block text-xs text-red-700">{error('headOfficeLocality')}</span> : null}
            </label>
            <label className={labelClass}>
              State or region
              <input name="headOfficeRegion" maxLength={HEAD_OFFICE_LIMITS.region} autoComplete="address-level1" defaultValue={headOffice?.region ?? ''} className={inputClass} placeholder="Maharashtra" />
              {error('headOfficeRegion') ? <span className="mt-1 block text-xs text-red-700">{error('headOfficeRegion')}</span> : null}
            </label>
            <label className={labelClass}>
              Postal code
              <input name="headOfficePostalCode" maxLength={HEAD_OFFICE_LIMITS.postalCode} autoComplete="postal-code" defaultValue={headOffice?.postalCode ?? ''} className={inputClass} placeholder="400001" />
              {error('headOfficePostalCode') ? <span className="mt-1 block text-xs text-red-700">{error('headOfficePostalCode')}</span> : null}
            </label>
            <label className={labelClass} htmlFor="headOfficeCountry">
              Country
              <CountrySelect id="headOfficeCountry" name="headOfficeCountry" defaultValue={headOffice?.country ?? null} className={inputClass} invalid={Boolean(error('headOfficeCountry'))} errorId="headOfficeCountry-error" />
              {error('headOfficeCountry') ? <span id="headOfficeCountry-error" className="mt-1 block text-xs text-red-700">{error('headOfficeCountry')}</span> : null}
            </label>
          </fieldset>

          <label className={labelClass + ' sm:col-span-2'}>
            Specialities
            <input name="specialties" maxLength={1400} defaultValue={workspace.specialties.join(', ')} className={inputClass} placeholder="Tanker management, Crew training, SIRE 2.0 preparation" />
            <span className={hintClass}>Up to 20, separated with commas.</span>
            {error('specialties') ? <span className="mt-1 block text-xs text-red-700">{error('specialties')}</span> : null}
          </label>

          <label className={labelClass + ' sm:col-span-2'}>
            Organization description
            <textarea name="description" maxLength={4000} defaultValue={workspace.description ?? ''} className={inputClass + ' min-h-36 py-3'} />
            {error('description') ? <span className="mt-1 block text-xs text-red-700">{error('description')}</span> : null}
          </label>

          {showOperations ? (
            <label className={labelClass + ' sm:col-span-2'}>
              Operations / fleet summary
              <textarea name="fleetSummary" maxLength={2000} defaultValue={workspace.fleetSummary ?? ''} className={inputClass + ' min-h-28 py-3'} />
              {error('fleetSummary') ? <span className="mt-1 block text-xs text-red-700">{error('fleetSummary')}</span> : null}
            </label>
          ) : null}

          {showVesselTypes ? (
            <label className={labelClass + ' sm:col-span-2'}>
              Vessel / service types
              <input name="vesselTypes" maxLength={3000} defaultValue={workspace.vesselTypes.join(', ')} className={inputClass} placeholder="Oil Tanker, Bulk Carrier, Training, Survey" />
              {error('vesselTypes') ? <span className="mt-1 block text-xs text-red-700">{error('vesselTypes')}</span> : null}
            </label>
          ) : null}

          {wellbeing ? (
            <>
              <fieldset className="sm:col-span-2">
                <legend className={labelClass}>Services offered</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {WELLBEING_SERVICES.map((service) => (
                    <label key={service.value} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-mist-100 px-3 text-sm text-navy-900 hover:bg-mist-50 has-[:checked]:border-teal-300 has-[:checked]:bg-teal-50">
                      <input type="checkbox" name="servicesOffered" value={service.value} defaultChecked={workspace.details.servicesOffered?.includes(service.value) ?? false} className="size-4 accent-teal-700" />
                      {service.label}
                    </label>
                  ))}
                </div>
                {error('servicesOffered') ? <span className="mt-1 block text-xs text-red-700">{error('servicesOffered')}</span> : null}
              </fieldset>
              <label className={labelClass}>
                Languages
                <input name="languages" maxLength={600} defaultValue={workspace.details.languages?.join(', ') ?? ''} className={inputClass} placeholder="English, Hindi, Tagalog" />
                {error('languages') ? <span className="mt-1 block text-xs text-red-700">{error('languages')}</span> : null}
              </label>
              <fieldset>
                <legend className={labelClass}>24/7 helpline</legend>
                <div className="mt-1 flex gap-2">
                  {(['yes', 'no'] as const).map((value) => (
                    <label key={value} className="flex min-h-11 flex-1 cursor-pointer items-center gap-2 rounded-lg border border-mist-100 px-3 text-sm text-navy-900 hover:bg-mist-50 has-[:checked]:border-teal-300 has-[:checked]:bg-teal-50">
                      <input type="radio" name="helpline24x7" value={value} defaultChecked={workspace.details.helpline24x7 === (value === 'yes')} className="size-4 accent-teal-700" />
                      {value === 'yes' ? 'Yes, 24/7' : 'No'}
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          ) : null}
        </div>

        <div className="mt-5 flex justify-end">
          <button type="submit" disabled={pending || mediaUploading || Boolean(cropping)} className="min-h-11 cursor-pointer rounded-xl bg-navy-950 px-5 text-sm font-bold text-white transition hover:bg-navy-900 disabled:cursor-wait disabled:opacity-60">
            {pending ? 'Saving…' : 'Save page details'}
          </button>
        </div>
      </section>

      {cropping ? (
        <ImageCropDialog
          file={cropping.file}
          shape="rect"
          aspect={CROP[cropping.kind].aspect}
          title={CROP[cropping.kind].title}
          onCancel={cancelCrop}
          onSave={saveCrop}
        />
      ) : null}
    </form>
  )
}
