import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { moderationBlockMessage, type AutomatedModerationAssessment } from '@/features/moderation/automated'
import { HEADLINE_URL_MESSAGE, isUrlOnlyHeadline } from '@/features/profiles/headline'
import { PROFILE_IMAGE_MAX_BYTES, profileMediaErrorMessage, validateProfileImage } from '@/features/profiles/profile-media'
import { personaForProfile, personaOffersSeaService } from '@/features/profiles/profile-persona-rules'
import {
  profileCredentialInputSchema,
  profileExperienceInputSchema,
  type ProfileCredentialInput,
  type ProfileExperienceInput,
} from '@/features/profiles/profile-portfolio-schemas'
import type { ProfilePortfolio } from '@/features/profiles/profile-portfolio-types'
import type { OwnProfile } from '@/features/profiles/types'
import { FILE_SIGNATURE_BYTES } from '@/lib/uploads/file-signature'
import { plainFieldErrors, plainIssueMessage } from '@/lib/validation/plain-messages'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): the member's own profile, editable. The website's rules, words and writes (features/profiles).
 *
 * GET  /profile                               what the edit screens show
 * POST /profile/photo-upload { mimeType, size }   a link to upload a new profile photo to (JPG, PNG or WebP, 5 MB)
 * POST /profile { action, ... }               every change, with every id in the JSON body:
 *   headline { headline } · about { summary } · photo { storagePath } · removePhoto
 *   addExperience { experience } · updateExperience { id, experience } · deleteExperience { id }
 *   addCredential { credential } · updateCredential { id, credential } · deleteCredential { id }
 *
 * POST /profile is the one path that carries the member's text, so the edge firewall's exact-path exemption (as for
 * messages and posts) covers it. Each change answers with the profile as it now is.
 */

export type MobileEditableProfile = {
  headline: string | null
  summary: string | null
  avatarUrl: string | null
  canAddSeaService: boolean
  experiences: Array<{
    id: string; track: string; title: string; organization: string | null; vessel: string | null; vesselType: string | null
    location: string | null; startedOn: string | null; endedOn: string | null; isCurrent: boolean; description: string | null
    /** Sea service details the app doesn't edit yet: sent back unchanged with an update, so nothing is lost. */
    cargoExperience: string[]; engineExperience: string[]; tradingAreas: string[]
  }>
  credentials: Array<{
    id: string; name: string; issuer: string; credentialNumber: string | null; issuedOn: string | null; expiresOn: string | null
    noExpiry: boolean; verificationState: string
  }>
}

export type MobileProfileEditDependencies = {
  ownProfile: (user: AwsVerifiedUser) => Promise<OwnProfile | null>
  portfolio: (profileId: string) => Promise<ProfilePortfolio>
  updateHeadline: (profileId: string, headline: string) => Promise<unknown>
  updateSummary: (profileId: string, summary: string) => Promise<unknown>
  assess: (parts: string[]) => AutomatedModerationAssessment
  /** Sends a "review" result to the moderators (best effort). */
  flag: (profileId: string, assessment: AutomatedModerationAssessment) => Promise<void>
  /** Rank, company and headline feed People you may know (best effort). */
  refreshSuggestions: (profileId: string) => Promise<void>
  experiences: {
    create: (profileId: string, data: ProfileExperienceInput) => Promise<unknown>
    update: (profileId: string, id: string, data: ProfileExperienceInput) => Promise<boolean>
    remove: (profileId: string, id: string) => Promise<boolean>
  }
  credentials: {
    create: (profileId: string, data: ProfileCredentialInput) => Promise<unknown>
    update: (profileId: string, id: string, data: ProfileCredentialInput) => Promise<boolean>
    remove: (profileId: string, id: string) => Promise<boolean>
  }
  photo: {
    /** A new key under the member's own folder (profiles/<id>/avatar-<uuid>.<ext>). */
    newKey: (profileId: string, contentType: string) => string
    /** Signed for exactly this type and size. */
    uploadUrl: (key: string, contentType: string, size: number) => Promise<string>
    head: (key: string) => Promise<{ contentType: string | null; contentLength: number | null }>
    readPrefix: (key: string, bytes: number) => Promise<Uint8Array>
    prepareForCdn: (key: string, contentType: string) => Promise<void>
    /** Sets (or clears) the photo and returns the previous key. */
    replace: (profileId: string, key: string | null) => Promise<string | null>
    remove: (key: string) => Promise<void>
  }
}

const uuid = z.string().uuid()
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const
const headlineSchema = z.string().trim().min(4, 'Add a professional headline.').max(160)
  .refine((value) => !isUrlOnlyHeadline(value), HEADLINE_URL_MESSAGE)
const summarySchema = z.string().trim().min(20, 'Write at least 20 characters.').max(2000)
const changeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('headline'), headline: z.string() }).strict(),
  z.object({ action: z.literal('about'), summary: z.string() }).strict(),
  z.object({ action: z.literal('photo'), storagePath: z.string().min(1).max(300) }).strict(),
  z.object({ action: z.literal('removePhoto') }).strict(),
  z.object({ action: z.literal('addExperience'), experience: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('updateExperience'), id: uuid, experience: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('deleteExperience'), id: uuid }).strict(),
  z.object({ action: z.literal('addCredential'), credential: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('updateCredential'), id: uuid, credential: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('deleteCredential'), id: uuid }).strict(),
])
const uploadSchema = z.object({ mimeType: z.string().max(40), size: z.number().int() }).strict()
const SEA_SERVICE_NOT_OFFERED = 'Sea service is for seafarer and cadet profiles. Choose the type that fits this role.'

function fieldFailure(fields: Record<string, string[]>) {
  const message = Object.values(fields).flat()[0] ?? 'Check the highlighted fields.'
  return mobileJson({ error: { code: 'invalid_request', message, fields } }, { status: 400 })
}

function ownPhotoKey(profileId: string, key: string) {
  const match = /^profiles\/([0-9a-f-]{36})\/avatar-[0-9a-f-]{36}\.(jpg|png|webp)$/.exec(key)
  return match?.[1] === profileId ? (Object.entries(PHOTO_TYPES).find(([, extension]) => extension === match[2])?.[0] ?? null) : null
}

export function createMobileProfileEdit(deps: MobileProfileEditDependencies) {
  async function editable(user: AwsVerifiedUser): Promise<MobileEditableProfile | null> {
    const profile = await deps.ownProfile(user)
    if (!profile) return null
    const portfolio = await deps.portfolio(user.id)
    return {
      headline: profile.headline ?? null,
      summary: profile.summary ?? null,
      avatarUrl: profile.avatarUrl ?? null,
      canAddSeaService: personaOffersSeaService(personaForProfile(profile)),
      experiences: portfolio.experiences.map((record) => ({
        id: record.id, track: record.track, title: record.title, organization: record.organization, vessel: record.vessel,
        vesselType: record.vesselType, location: record.location, startedOn: record.startedOn, endedOn: record.endedOn,
        isCurrent: record.isCurrent, description: record.description,
        cargoExperience: record.cargoExperience, engineExperience: record.engineExperience, tradingAreas: record.tradingAreas,
      })),
      credentials: portfolio.credentials.map((record) => ({
        id: record.id, name: record.name, issuer: record.issuer, credentialNumber: record.credentialNumber,
        issuedOn: record.issuedOn, expiresOn: record.expiresOn, noExpiry: record.noExpiry, verificationState: record.verificationState,
      })),
    }
  }

  async function answer(user: AwsVerifiedUser) {
    const profile = await editable(user)
    return profile ? mobileJson({ profile }) : mobileError(403, 'onboarding_required', 'Finish your profile on the website first.')
  }

  async function moderated(user: AwsVerifiedUser, text: string, save: () => Promise<unknown>, failure: string) {
    const assessment = deps.assess([text])
    if (assessment.decision === 'block') return mobileError(400, 'content_blocked', moderationBlockMessage())
    try {
      await save()
    } catch {
      return mobileError(500, 'server_error', failure)
    }
    await deps.flag(user.id, assessment)
    await deps.refreshSuggestions(user.id).catch(() => undefined)
    return answer(user)
  }

  async function setPhoto(user: AwsVerifiedUser, key: string) {
    const contentType = ownPhotoKey(user.id, key)
    if (!contentType) return mobileError(400, 'invalid_request', 'Choose an image first.')
    const discard = () => deps.photo.remove(key).catch(() => undefined)
    let size: number
    try {
      const stored = await deps.photo.head(key)
      if ((stored.contentType ?? '').split(';', 1)[0]!.trim().toLowerCase() !== contentType) {
        await discard()
        return mobileError(400, 'invalid_request', 'Please upload a JPG, PNG or WebP image.')
      }
      if (stored.contentLength === null) throw new Error('profile_photo_unavailable')
      size = stored.contentLength
    } catch {
      return mobileError(400, 'invalid_request', 'Choose an image first.')
    }
    try {
      const bytes = await deps.photo.readPrefix(key, Math.min(FILE_SIGNATURE_BYTES, size))
      const checked = validateProfileImage({ type: contentType, size, bytes })
      if (!checked.ok) {
        await discard()
        return mobileError(400, 'invalid_request', checked.error)
      }
      await deps.photo.prepareForCdn(key, contentType)
      const previous = await deps.photo.replace(user.id, key)
      if (previous && previous !== key) await deps.photo.remove(previous).catch(() => undefined)
    } catch (error) {
      await discard()
      return mobileError(500, 'server_error', profileMediaErrorMessage(error, 'We could not upload this image. Please try again.'))
    }
    return answer(user)
  }

  return {
    async get(user: AwsVerifiedUser) {
      return answer(user)
    },

    async photoUpload(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = uploadSchema.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Choose an image first.')
      const checked = validateProfileImage({ type: parsed.data.mimeType, size: parsed.data.size })
      if (!checked.ok) return mobileError(400, 'invalid_request', checked.error)
      if (!await deps.ownProfile(user)) return mobileError(403, 'onboarding_required', 'Finish your profile on the website first.')
      const storagePath = deps.photo.newKey(user.id, parsed.data.mimeType)
      const uploadUrl = await deps.photo.uploadUrl(storagePath, parsed.data.mimeType, parsed.data.size)
      return mobileJson({ upload: { uploadUrl, storagePath, maxBytes: PROFILE_IMAGE_MAX_BYTES } })
    },

    async change(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = changeSchema.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Invalid change.')
      const profile = await deps.ownProfile(user)
      if (!profile) return mobileError(403, 'onboarding_required', 'Finish your profile on the website first.')
      const change = parsed.data

      switch (change.action) {
        case 'headline': {
          const headline = headlineSchema.safeParse(change.headline)
          if (!headline.success) return fieldFailure({ headline: headline.error.issues.map((issue) => plainIssueMessage(issue)) })
          return moderated(user, headline.data, () => deps.updateHeadline(user.id, headline.data), 'We could not save this section. Please try again.')
        }
        case 'about': {
          const summary = summarySchema.safeParse(change.summary)
          if (!summary.success) return fieldFailure({ summary: summary.error.issues.map((issue) => plainIssueMessage(issue)) })
          return moderated(user, summary.data, () => deps.updateSummary(user.id, summary.data), 'We could not save this section. Please try again.')
        }
        case 'photo':
          return setPhoto(user, change.storagePath)
        case 'removePhoto': {
          try {
            const previous = await deps.photo.replace(user.id, null)
            if (previous) await deps.photo.remove(previous).catch(() => undefined)
          } catch {
            return mobileError(500, 'server_error', 'We could not remove this image. Please try again.')
          }
          return answer(user)
        }
        case 'addExperience':
        case 'updateExperience': {
          const data = profileExperienceInputSchema.safeParse(change.experience)
          if (!data.success) return fieldFailure(plainFieldErrors(data.error))
          const updating = change.action === 'updateExperience'
          if (data.data.track === 'sea_service' && !personaOffersSeaService(personaForProfile(profile))) {
            // As on the website: an existing sea-service record stays editable for any profile type.
            const existing = updating ? (await deps.portfolio(user.id)).experiences.find((record) => record.id === change.id) : null
            if (existing?.track !== 'sea_service') return fieldFailure({ track: [SEA_SERVICE_NOT_OFFERED] })
          }
          try {
            if (!updating) await deps.experiences.create(user.id, data.data)
            else if (!await deps.experiences.update(user.id, change.id, data.data)) return mobileError(404, 'not_found', 'That career record is no longer available.')
          } catch {
            return mobileError(500, 'server_error', updating ? 'We could not save this experience. Please try again.' : 'We could not add this experience. Please try again.')
          }
          return answer(user)
        }
        case 'deleteExperience': {
          try {
            if (!await deps.experiences.remove(user.id, change.id)) return mobileError(404, 'not_found', 'That career record is no longer available.')
          } catch {
            return mobileError(500, 'server_error', 'We could not delete this experience. Please try again.')
          }
          return answer(user)
        }
        case 'addCredential':
        case 'updateCredential': {
          const data = profileCredentialInputSchema.safeParse(change.credential)
          if (!data.success) return fieldFailure(plainFieldErrors(data.error))
          const updating = change.action === 'updateCredential'
          try {
            if (!updating) await deps.credentials.create(user.id, data.data)
            else if (!await deps.credentials.update(user.id, change.id, data.data)) return mobileError(404, 'not_found', 'That credential is no longer available.')
          } catch {
            return mobileError(500, 'server_error', updating ? 'We could not save this credential. Please try again.' : 'We could not add this credential. Please try again.')
          }
          return answer(user)
        }
        case 'deleteCredential': {
          try {
            if (!await deps.credentials.remove(user.id, change.id)) return mobileError(404, 'not_found', 'That credential is no longer available.')
          } catch {
            return mobileError(500, 'server_error', 'We could not delete this credential. Please try again.')
          }
          return answer(user)
        }
      }
    },
  }
}
