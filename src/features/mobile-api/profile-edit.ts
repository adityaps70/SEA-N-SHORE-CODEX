import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { moderationBlockMessage, type AutomatedModerationAssessment } from '@/features/moderation/automated'
import { HEADLINE_URL_MESSAGE, isUrlOnlyHeadline } from '@/features/profiles/headline'
import { PROFILE_IMAGE_MAX_BYTES, profileMediaErrorMessage, validateProfileImage } from '@/features/profiles/profile-media'
import type { OrganizationSearchOutcome } from '@/features/profiles/organization-search-service'
import { PERSONAS, type Persona, type ProfileIntent } from '@/features/profiles/persona'
import {
  isSeafarerProfile,
  personaDetailFields,
  personaForProfile,
  personaOffersSeaService,
  type PersonaDetailFields,
} from '@/features/profiles/profile-persona-rules'
import {
  profileCredentialInputSchema,
  profileExperienceInputSchema,
  type ProfileCredentialInput,
  type ProfileExperienceInput,
} from '@/features/profiles/profile-portfolio-schemas'
import type { ProfilePortfolio } from '@/features/profiles/profile-portfolio-types'
import type { ProfileSectionOutcome } from '@/features/profiles/profile-section-updates'
import type { ContactVisibility, OwnProfile } from '@/features/profiles/types'
import type { TaxonomyKind } from '@/features/taxonomy/components/taxonomy-datalist'
import { COUNTRY_OPTIONS } from '@/features/countries/catalog'
import { PUBLIC_COMPANY_LOGO_PREFIX } from '@/features/organizations/company-logo-path'
import { organizationTypeGroups } from '@/features/organizations/organization-types'
import type { CreateUnclaimedOrganizationOutcome } from '@/features/organizations/unclaimed-organization-service'
import type { UnclaimedOrganizationInput } from '@/features/organizations/unclaimed-organization-policy'
import { PROFILE_ROLE_FIELD_NAMES } from '@/features/roles/profile-role-input'
import { defaultTargetRoleFor, departmentsFor, normaliseLegacyRankForPersona, roleByKey } from '@/features/roles/taxonomy'
import { FILE_SIGNATURE_BYTES } from '@/lib/uploads/file-signature'
import { plainFieldErrors, plainIssueMessage } from '@/lib/validation/plain-messages'
import { mobileError, mobileJson, readMobileJsonBody } from './http'
import type { MobileOnboardingOptions } from './onboarding'

/**
 * Mobile app (API v1): the member's own profile, editable. The website's rules, words and writes (features/profiles).
 *
 * GET  /profile                               what the edit screens show
 * POST /profile/photo-upload { mimeType, size, kind? }   a link to upload a new profile photo (or, with kind 'cover',
 *                                             cover photo) to (JPG, PNG or WebP, 5 MB)
 * POST /profile { action, ... }               every change, with every id in the JSON body:
 *   headline { headline } · about { summary, skills? } · photo { storagePath } · removePhoto
 *   cover { storagePath } · removeCover (part B1)
 *   identity { fullName, headline, location?, currentCompany?, currentCompanyId?, rank?, contactVisibility, role keys? } (B2)
 *   professional { rank, currentVessel?, … } · goals { persona, profileIntents, … } (B3), both with the role fields? (B3, 25 Dec)
 *   addOrganization { name, organizationType, location, country, website? } "Add your organization" (B6, 25 Dec)
 *   addExperience { experience } · updateExperience { id, experience } · deleteExperience { id }
 *   addCredential { credential } · updateCredential { id, credential } · deleteCredential { id }
 * GET  /profile/organization-search?q=        the website's organization picker search (B2)
 * GET  /profile/cv                            the website's Download CV PDF (B5)
 * GET  /taxonomy?kind=vessel|certificate|rank the website's suggestion lists for the experience and certificate forms (B4)
 * GET  /taxonomy?kind=role|organization_type|country  the role pickers' lists, the organization types and the countries
 *                                             (B3 and B6, 25 Dec)
 *
 * identity, about (with skills), professional and goals run the website's own section rules and writes
 * (features/profiles/profile-section-updates, the code behind its profile cards). An optional field the app leaves out
 * keeps its saved value, as the website's forms show it filled in; an empty string clears it.
 *
 * POST /profile is the one path that carries the member's text, so the edge firewall's exact-path exemption (as for
 * messages and posts) covers it. Each change answers with the profile as it now is.
 */

export type MobileEditableProfile = {
  headline: string | null
  summary: string | null
  avatarUrl: string | null
  /** Part B1: the cover photo (4:1, 1584×396). */
  coverUrl: string | null
  canAddSeaService: boolean
  /** Part B2: the header pencil's values (the username stays POST /profile { action: 'username' }). */
  fullName: string
  location: string | null
  currentCompany: string | null
  /** The Sea N Shore page the organization links to, while Sea N Shore lists it. */
  currentOrganization: { id: string; slug: string; name: string } | null
  rank: string | null
  contactVisibility: ContactVisibility
  /** The profile type the editors show (a profile from before profile types reads as the website maps it). */
  persona: Persona
  roleDepartmentKey: string | null
  roleKey: string | null
  roleOtherText: string | null
  /** 25 Dec: the rest of the website's role pickers (features/roles/components/profile-role-fields.tsx). */
  cadetStageKey: string | null
  cadetCourseKey: string | null
  targetDepartmentKey: string | null
  targetRoleKey: string | null
  occupationText: string | null
  /**
   * The saved rank text when no rank was picked from the list (the website's `legacyRank`), else null: the website's
   * "Saved as “…”" hint, and "Remove “…” from next to my name" (clearRank) for profile types without a rank list.
   */
  legacyRank: string | null
  /**
   * 25 Dec: whether "Profile type & goals" asks the department and role questions: false on an organisation account,
   * where the website shows no rank or role (profile-persona-fields.tsx), true otherwise. `goals` ignores role fields
   * sent from an organisation account.
   */
  showsRole: boolean
  /** Part B3: About, Maritime experience and Profile type & goals. */
  skills: string[]
  currentVessel: string | null
  sailingExperienceYears: number | null
  vesselTypes: string[]
  tradingAreas: string[]
  /** YYYY-MM-DD. */
  availableFrom: string | null
  openToShoreCareer: boolean
  profileIntents: ProfileIntent[]
  specialization: string | null
  institutionName: string | null
  communityRelationship: string | null
  /** The persona detail fields the website's editors show: 'company', 'rank', 'institution', 'relationship', 'specialization'. */
  detailFields: Array<keyof PersonaDetailFields>
  /** The website shows (and saves) Maritime experience on Seafarer profiles only. */
  canEditProfessional: boolean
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
  /** Part B1: the cover photo; uploaded, checked and removed as the photo is (photo.uploadUrl, head, readPrefix…). */
  cover: {
    /** A new key under the member's own folder (profiles/<id>/cover-<uuid>.<ext>). */
    newKey: (profileId: string, contentType: string) => string
    /** Sets (or clears) the cover and returns the previous key. */
    replace: (profileId: string, key: string | null) => Promise<string | null>
  }
  /** Parts B2 and B3: the website's section rules and writes for this member (features/profiles/profile-section-updates). */
  sections: Record<'identity' | 'about' | 'professional' | 'goals', (user: AwsVerifiedUser, profile: OwnProfile, form: FormData) => Promise<ProfileSectionOutcome>>
  /** Part B2: the website's organization picker search (its 60-a-minute limit included). */
  organizationSearch: (profileId: string, query: string) => Promise<OrganizationSearchOutcome>
  /** Part B4: the website's suggestion lists (taxonomyOptions). */
  taxonomyOptions: (kind: TaxonomyKind) => string[]
  /** 25 Dec: the role pickers' lists, as GET /onboarding sends them (the live rank list, added ranks included). */
  roleOptions: () => Promise<MobileRoleOptions>
  /** 25 Dec: loads the added ranks before the role fields are checked (catalog-runtime's ensureRoleCatalog). */
  ensureRoleCatalog?: () => Promise<void>
  /** 25 Dec (B6): the website's "Add your organization" (createUnclaimedOrganizationFor), for the member's id. */
  addOrganization: (profileId: string, input: UnclaimedOrganizationInput) => Promise<CreateUnclaimedOrganizationOutcome>
  /** Part B5: the website's CV PDF. */
  cvPdf: (input: { profile: OwnProfile; portfolio: ProfilePortfolio; publicProfileUrl: string }) => Promise<Uint8Array>
  /** The public website origin (absolute links). */
  siteOrigin: () => string
}

/** The role pickers' lists (GET /taxonomy?kind=role), the same as GET /onboarding's options. */
export type MobileRoleOptions = Pick<MobileOnboardingOptions, 'personas' | 'departmentsByPersona' | 'departments' | 'cadetStages' | 'cadetCourses' | 'otherRoleTextMax'>

const uuid = z.string().uuid()
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const
const headlineSchema = z.string().trim().min(4, 'Add a professional headline.').max(160)
  .refine((value) => !isUrlOnlyHeadline(value), HEADLINE_URL_MESSAGE)
const summarySchema = z.string().trim().min(20, 'Write at least 20 characters.').max(2000)
/** A text field the app may leave out (keep what is saved), send empty or null (clear), or fill in. */
const optionalText = z.string().nullable().optional()
const optionalTerms = z.array(z.string()).max(100).optional()
/**
 * 25 Dec: the website's role picker (features/roles/profile-role-input.ts), on goals and professional. Sending none of
 * these changes nothing (older builds); sending any of them runs the picker, with the saved values for the rest.
 */
const roleFieldShape = {
  roleDepartmentKey: optionalText, roleKey: optionalText, roleOtherText: optionalText, cadetStageKey: optionalText,
  cadetCourseKey: optionalText, targetDepartmentKey: optionalText, targetRoleKey: optionalText, occupationText: optionalText,
  clearRank: z.boolean().optional(),
}
type RoleFieldsSent = { [name in (typeof PROFILE_ROLE_FIELD_NAMES)[number]]?: string | null } & { clearRank?: boolean }
const changeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('headline'), headline: z.string() }).strict(),
  // Part B3: skills too; without them (every older build) only the summary is saved and the skills are kept.
  z.object({ action: z.literal('about'), summary: z.string(), skills: optionalTerms }).strict(),
  z.object({ action: z.literal('photo'), storagePath: z.string().min(1).max(300) }).strict(),
  z.object({ action: z.literal('removePhoto') }).strict(),
  z.object({ action: z.literal('cover'), storagePath: z.string().min(1).max(300) }).strict(),
  z.object({ action: z.literal('removeCover') }).strict(),
  z.object({
    action: z.literal('identity'), fullName: z.string(), headline: z.string(), location: optionalText, currentCompany: optionalText,
    currentCompanyId: optionalText, rank: optionalText, contactVisibility: z.string(),
    roleDepartmentKey: optionalText, roleKey: optionalText, roleOtherText: optionalText,
  }).strict(),
  z.object({
    // `rank` may be left out only when the role fields are sent: the picked rank's label is then the rank.
    action: z.literal('professional'), rank: z.string().optional(), currentVessel: optionalText,
    sailingExperienceYears: z.number().nullable().optional(), vesselTypes: optionalTerms, tradingAreas: optionalTerms,
    availableFrom: optionalText, openToShoreCareer: z.boolean().optional(), ...roleFieldShape,
  }).strict(),
  z.object({
    action: z.literal('goals'), persona: z.string(), profileIntents: z.array(z.string()).max(20), currentCompany: optionalText,
    currentCompanyId: optionalText, specialization: optionalText, institutionName: optionalText, communityRelationship: optionalText,
    rank: optionalText, ...roleFieldShape,
  }).strict(),
  // 25 Dec (B6): "Add your organization" from the profile and onboarding forms (free text: the profile text path).
  z.object({
    action: z.literal('addOrganization'), name: z.string(), organizationType: z.string(), location: z.string(),
    country: z.string().nullable().optional(), website: z.string().nullable().optional(),
  }).strict(),
  z.object({ action: z.literal('addExperience'), experience: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('updateExperience'), id: uuid, experience: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('deleteExperience'), id: uuid }).strict(),
  z.object({ action: z.literal('addCredential'), credential: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('updateCredential'), id: uuid, credential: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('deleteCredential'), id: uuid }).strict(),
])
const uploadSchema = z.object({ mimeType: z.string().max(40), size: z.number().int(), kind: z.enum(['avatar', 'cover']).optional() }).strict()
const TAXONOMY_KINDS = ['vessel', 'certificate', 'rank'] as const satisfies readonly TaxonomyKind[]
/** The website's occupation box (profile-role-fields.tsx, maxLength 120; profile-role-input.ts checks 120). */
const OCCUPATION_TEXT_MAX = 120
const SAVE_FAILED = 'We could not save this section. Please try again.'
const SEA_SERVICE_NOT_OFFERED = 'Sea service is for seafarer and cadet profiles. Choose the type that fits this role.'

function fieldFailure(fields: Record<string, string[]>) {
  const message = Object.values(fields).flat()[0] ?? 'Check the highlighted fields.'
  return mobileJson({ error: { code: 'invalid_request', message, fields } }, { status: 400 })
}

type MediaKind = 'avatar' | 'cover'

/** The content type of the member's own upload of this kind (profiles/<id>/<kind>-<uuid>.<ext>), else null. */
function ownMediaKey(profileId: string, key: string, kind: MediaKind) {
  const match = new RegExp(`^profiles/([0-9a-f-]{36})/${kind}-[0-9a-f-]{36}\\.(jpg|png|webp)$`).exec(key)
  return match?.[1] === profileId ? (Object.entries(PHOTO_TYPES).find(([, extension]) => extension === match[2])?.[0] ?? null) : null
}

/** A website form, as the website's profile cards submit it. Fields left undefined are not submitted. */
function formOf(values: Record<string, string | null | undefined>) {
  const form = new FormData()
  for (const [name, value] of Object.entries(values)) if (value !== undefined) form.set(name, value ?? '')
  return form
}

/** What the app sent, else the saved value (the website's forms open filled in); null clears. */
function sentOrSaved(sent: string | null | undefined, saved: string | null | undefined) {
  return sent !== undefined ? sent ?? '' : saved ?? ''
}

function terms(values: readonly string[]) {
  return values.join(', ')
}

function roleFieldsSent(change: RoleFieldsSent) {
  return PROFILE_ROLE_FIELD_NAMES.some((name) => change[name] !== undefined) || change.clearRank !== undefined
}

/** The website's legacyRank: the saved rank text when no rank was picked from the list. */
function legacyRankOf(profile: OwnProfile) {
  return profile.roleKey ? null : profile.rank ?? null
}

/**
 * A saved Department → Rank / Role pick as the website's picker opens it for this profile type
 * (profile-role-fields.tsx: initialRolePick, effectivePick): the saved keys, else a rank text the list recognises; a
 * department this profile type cannot pick reads as empty.
 */
function savedPick(persona: Persona, departmentKey: string | null | undefined, roleKey: string | null | undefined, legacyRank: string | null) {
  let role = roleByKey(roleKey)
  let department = role?.department ?? departmentKey ?? null
  if (!roleKey && !departmentKey) {
    role = roleByKey(normaliseLegacyRankForPersona(legacyRank, persona))
    department = role?.department ?? null
  }
  if (!department || !departmentsFor(persona).some((entry) => entry.key === department)) return { department: null, role: null }
  return { department, role: role?.key ?? null }
}

/**
 * A sent rank / role pick: a role sent without its department takes the role's own department (the website's pickFor),
 * and a role cleared without its department clears the department too (the website's empty department select).
 */
function sentDepartment(sentDepartmentKey: string | null | undefined, sentRoleKey: string | null | undefined, saved: string | null) {
  if (sentDepartmentKey !== undefined) return sentDepartmentKey ?? ''
  if (sentRoleKey !== undefined) return sentRoleKey ? roleByKey(sentRoleKey)?.department ?? saved ?? '' : ''
  return saved ?? ''
}

/**
 * The website's role picker fields (ROLE_FIELDS_MARKER and PROFILE_ROLE_FIELD_NAMES) as its forms submit them, opened
 * with the saved values: what the app sent, else what is saved; `null` or '' clears. The website's rules
 * (applyProfileRoleFields / parseProfileRoleFields) then decide which fields this profile type keeps.
 */
function roleForm(profile: OwnProfile, persona: Persona, change: RoleFieldsSent): Record<string, string | undefined> {
  const legacyRank = legacyRankOf(profile)
  const pick = savedPick(persona, profile.roleDepartmentKey, profile.roleKey, legacyRank)
  const stage = change.cadetStageKey !== undefined ? change.cadetStageKey : profile.cadetStageKey
  const course = change.cadetCourseKey !== undefined ? change.cadetCourseKey : profile.cadetCourseKey
  const target = profile.targetRoleKey || profile.targetDepartmentKey
    ? savedPick('student_cadet', profile.targetDepartmentKey, profile.targetRoleKey, null)
    : savedPick('student_cadet', null, defaultTargetRoleFor(stage, course), null)
  return {
    roleFields: '1',
    roleDepartmentKey: sentDepartment(change.roleDepartmentKey, change.roleKey, pick.department),
    roleKey: sentOrSaved(change.roleKey, pick.role),
    roleOtherText: sentOrSaved(change.roleOtherText, profile.roleOtherText),
    cadetStageKey: stage ?? '',
    cadetCourseKey: course ?? '',
    targetDepartmentKey: sentDepartment(change.targetDepartmentKey, change.targetRoleKey, target.department),
    targetRoleKey: sentOrSaved(change.targetRoleKey, target.role),
    occupationText: sentOrSaved(change.occupationText, profile.occupationText),
    // The website's "Remove “…” from next to my name" tick-box.
    ...(change.clearRank ? { clearRank: 'on' } : {}),
  }
}

function detailFieldsFor(profile: OwnProfile, persona: Persona): Array<keyof PersonaDetailFields> {
  const visible = personaDetailFields(persona, {
    rank: profile.rank,
    currentCompany: profile.currentCompany,
    hasLinkedOrganization: Boolean(profile.currentOrganization),
    institutionName: profile.institutionName,
    communityRelationship: profile.communityRelationship,
    specialization: profile.specialization,
  }, { organisationAccount: profile.identityRoot === 'organisation' })
  return (Object.keys(visible) as Array<keyof PersonaDetailFields>).filter((field) => visible[field])
}

/** A logo as the website serves it to members without a cookie: a verified organization's public logo, absolute. */
function absoluteLogo(origin: string, organization: { logoUrl: string | null; verified: boolean }) {
  return organization.verified && organization.logoUrl?.startsWith(PUBLIC_COMPANY_LOGO_PREFIX)
    ? new URL(organization.logoUrl, origin).toString()
    : null
}

export function createMobileProfileEdit(deps: MobileProfileEditDependencies) {
  async function editable(user: AwsVerifiedUser): Promise<MobileEditableProfile | null> {
    const profile = await deps.ownProfile(user)
    if (!profile) return null
    const portfolio = await deps.portfolio(user.id)
    const persona = personaForProfile(profile)
    return {
      headline: profile.headline ?? null,
      summary: profile.summary ?? null,
      avatarUrl: profile.avatarUrl ?? null,
      coverUrl: profile.coverUrl ?? null,
      canAddSeaService: personaOffersSeaService(persona),
      fullName: profile.typedFullName ?? profile.fullName,
      location: profile.location ?? null,
      currentCompany: profile.currentCompany ?? null,
      currentOrganization: profile.currentOrganization
        ? { id: profile.currentOrganization.id, slug: profile.currentOrganization.slug, name: profile.currentOrganization.name }
        : null,
      rank: profile.rank ?? null,
      contactVisibility: profile.contactVisibility,
      persona,
      roleDepartmentKey: profile.roleDepartmentKey ?? null,
      roleKey: profile.roleKey ?? null,
      roleOtherText: profile.roleOtherText ?? null,
      cadetStageKey: profile.cadetStageKey ?? null,
      cadetCourseKey: profile.cadetCourseKey ?? null,
      targetDepartmentKey: profile.targetDepartmentKey ?? null,
      targetRoleKey: profile.targetRoleKey ?? null,
      occupationText: profile.occupationText ?? null,
      legacyRank: legacyRankOf(profile),
      showsRole: profile.identityRoot !== 'organisation',
      skills: [...(profile.skills ?? [])],
      currentVessel: profile.currentVessel ?? null,
      sailingExperienceYears: profile.sailingExperienceYears ?? null,
      vesselTypes: [...(profile.vesselTypes ?? [])],
      tradingAreas: [...(profile.tradingAreas ?? [])],
      availableFrom: profile.availableFrom ?? null,
      openToShoreCareer: profile.shoreCareerPreference === true,
      profileIntents: [...(profile.profileIntents ?? [])],
      specialization: profile.specialization ?? null,
      institutionName: profile.institutionName ?? null,
      communityRelationship: profile.communityRelationship ?? null,
      detailFields: detailFieldsFor(profile, persona),
      canEditProfessional: isSeafarerProfile(profile),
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

  /** Website parity: the profile photo's and the cover's checks (type, size, real image bytes), then the swap. */
  async function setMedia(user: AwsVerifiedUser, key: string, kind: MediaKind) {
    const contentType = ownMediaKey(user.id, key, kind)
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
      const previous = await (kind === 'cover' ? deps.cover : deps.photo).replace(user.id, key)
      if (previous && previous !== key) await deps.photo.remove(previous).catch(() => undefined)
    } catch (error) {
      await discard()
      return mobileError(500, 'server_error', profileMediaErrorMessage(error, 'We could not upload this image. Please try again.'))
    }
    return answer(user)
  }

  async function removeMedia(user: AwsVerifiedUser, kind: MediaKind) {
    try {
      const previous = await (kind === 'cover' ? deps.cover : deps.photo).replace(user.id, null)
      if (previous) await deps.photo.remove(previous).catch(() => undefined)
    } catch {
      return mobileError(500, 'server_error', 'We could not remove this image. Please try again.')
    }
    return answer(user)
  }

  /** A website section's outcome as the app's answer: the profile as it now is, or the website's words. */
  async function section(user: AwsVerifiedUser, run: () => Promise<ProfileSectionOutcome>, failure = SAVE_FAILED) {
    let outcome: ProfileSectionOutcome
    try {
      outcome = await run()
    } catch {
      return mobileError(500, 'server_error', failure)
    }
    if (outcome.ok) return answer(user)
    switch (outcome.reason) {
      case 'invalid':
        return fieldFailure(outcome.fieldErrors ?? {})
      case 'blocked':
        return mobileError(400, 'content_blocked', outcome.error ?? moderationBlockMessage())
      case 'not_permitted':
        return mobileError(403, 'not_permitted', outcome.error ?? failure)
      default:
        return mobileError(500, 'server_error', outcome.error ?? failure)
    }
  }

  /**
   * B6 (25 Dec): the website's "Add your organization" (features/profiles/components/unclaimed-organization-form.tsx,
   * createUnclaimedOrganization), with its rules, words and daily limit (createUnclaimedOrganizationFor). Each failure
   * carries `reason`; a duplicate name carries the organization to choose instead.
   */
  async function addOrganization(user: AwsVerifiedUser, input: UnclaimedOrganizationInput) {
    let outcome: CreateUnclaimedOrganizationOutcome
    try {
      outcome = await deps.addOrganization(user.id, {
        name: input.name, organizationType: input.organizationType, location: input.location,
        website: input.website ?? null, country: input.country ?? null,
      })
    } catch {
      outcome = { ok: false, reason: 'failed', error: 'We could not add this organization. Check your connection and try again.' }
    }
    const origin = deps.siteOrigin()
    const linked = (organization: { id: string; slug: string; name: string; logoUrl: string | null; verified: boolean }) => ({
      id: organization.id, slug: organization.slug, name: organization.name, logoUrl: absoluteLogo(origin, organization), verified: organization.verified,
    })
    if (outcome.ok) return mobileJson({ organization: linked(outcome.organization) })
    const error = (status: 400 | 409 | 429 | 500, code: 'invalid_request' | 'conflict' | 'limit_reached' | 'server_error', extra: Record<string, unknown> = {}) => (
      mobileJson({ error: { code, message: outcome.error, reason: outcome.reason, ...extra } }, { status })
    )
    switch (outcome.reason) {
      case 'invalid':
        return error(400, 'invalid_request', { fields: outcome.fieldErrors ?? {} })
      case 'duplicate_name':
        return error(409, 'conflict', { fields: outcome.fieldErrors ?? {}, ...(outcome.existing ? { existing: linked(outcome.existing) } : {}) })
      case 'in_review':
        return error(409, 'conflict')
      case 'daily_limit':
        return error(429, 'limit_reached')
      default:
        return error(500, 'server_error')
    }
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
      const storagePath = (parsed.data.kind === 'cover' ? deps.cover : deps.photo).newKey(user.id, parsed.data.mimeType)
      const uploadUrl = await deps.photo.uploadUrl(storagePath, parsed.data.mimeType, parsed.data.size)
      return mobileJson({ upload: { uploadUrl, storagePath, maxBytes: PROFILE_IMAGE_MAX_BYTES } })
    },

    /** Part B2: GET /profile/organization-search?q= (2–80 characters; shorter answers no organizations, as on the website). */
    async organizationSearch(user: AwsVerifiedUser, request: Request) {
      const query = new URL(request.url).searchParams.get('q') ?? ''
      let result: OrganizationSearchOutcome
      try {
        result = await deps.organizationSearch(user.id, query)
      } catch {
        return mobileError(500, 'server_error', 'We could not search organizations right now. You can keep typing the name and save it as text.')
      }
      if (!result.ok) return mobileError(429, 'rate_limited', result.message, { 'Retry-After': '60' }) // the limit counts the last 60 seconds
      const origin = deps.siteOrigin()
      return mobileJson({
        query: result.query,
        organizations: result.organizations.map((organization) => ({
          id: organization.id,
          slug: organization.slug,
          name: organization.name,
          logoUrl: absoluteLogo(origin, organization),
          verified: organization.verified,
          type: organization.type,
          location: organization.location,
        })),
      })
    },

    /** Part B4: GET /taxonomy?kind=vessel|certificate|rank, the website's suggestion lists (typed text is still accepted). */
    async taxonomy(_user: AwsVerifiedUser, request: Request) {
      const requested = new URL(request.url).searchParams.get('kind')
      // 25 Dec: the role pickers' lists (as GET /onboarding sends them), and "Add your organization"'s type and country
      // lists (features/profiles/components/unclaimed-organization-form.tsx: organizationTypeGroups, CountrySelect).
      if (requested === 'role') return mobileJson({ kind: 'role', ...await deps.roleOptions(), occupationTextMax: OCCUPATION_TEXT_MAX })
      if (requested === 'organization_type') {
        return mobileJson({
          kind: 'organization_type',
          groups: organizationTypeGroups().map((group) => ({
            id: group.id, label: group.label, types: group.types.map((type) => ({ code: type.code, label: type.label })),
          })),
        })
      }
      if (requested === 'country') return mobileJson({ kind: 'country', countries: COUNTRY_OPTIONS.map((country) => ({ code: country.code, name: country.name })) })
      const kind = TAXONOMY_KINDS.find((value) => value === requested)
      if (!kind) return mobileError(400, 'invalid_request', 'Choose vessel, certificate or rank.')
      return mobileJson({ kind, options: deps.taxonomyOptions(kind) })
    },

    /** Part B5: GET /profile/cv, the website's Download CV (app/api/profile/cv/route.ts) for the member behind the token. */
    async cv(user: AwsVerifiedUser) {
      const profile = await deps.ownProfile(user)
      if (!profile) return mobileError(403, 'onboarding_required', 'Finish your profile on the website first.')
      const portfolio = await deps.portfolio(user.id)
      const pdf = await deps.cvPdf({ profile, portfolio, publicProfileUrl: new URL(`/people/${profile.slug}`, deps.siteOrigin()).toString() })
      return new Response(Buffer.from(pdf), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${profile.slug}-maritime-cv.pdf"`,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    },

    async change(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = changeSchema.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Invalid change.')
      // B6: the website offers "Add your organization" in onboarding too, so it needs no finished profile.
      if (parsed.data.action === 'addOrganization') return addOrganization(user, parsed.data)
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
          if (change.skills === undefined) {
            // Older builds send the summary alone: only the summary is saved, so their members' skills are kept.
            const summary = summarySchema.safeParse(change.summary)
            if (!summary.success) return fieldFailure({ summary: summary.error.issues.map((issue) => plainIssueMessage(issue)) })
            return moderated(user, summary.data, () => deps.updateSummary(user.id, summary.data), SAVE_FAILED)
          }
          // Part B3: the website's About card (summary and skills, 20 at most, 80 characters each).
          const form = formOf({ summary: change.summary, skills: terms(change.skills) })
          return section(user, () => deps.sections.about(user, profile, form))
        }
        case 'photo':
          return setMedia(user, change.storagePath, 'avatar')
        case 'removePhoto':
          return removeMedia(user, 'avatar')
        case 'cover':
          return setMedia(user, change.storagePath, 'cover')
        case 'removeCover':
          return removeMedia(user, 'cover')
        case 'identity': {
          // Part B2: the website's header pencil. The username is not part of it (action 'username'); the saved one is sent.
          const companySent = change.currentCompany !== undefined
          const roleSent = [change.roleDepartmentKey, change.roleKey, change.roleOtherText].some((value) => value !== undefined)
          const form = formOf({
            fullName: change.fullName,
            slug: profile.slug,
            headline: change.headline,
            location: sentOrSaved(change.location, profile.location),
            currentCompany: companySent ? change.currentCompany : profile.currentCompany ?? undefined,
            currentCompanyId: companySent ? change.currentCompanyId : profile.currentCompany ? profile.currentOrganization?.id : undefined,
            // As on the website, a rank that is not sent stays as saved.
            rank: change.rank,
            contactVisibility: change.contactVisibility,
            ...(roleSent ? {
              roleFields: '1',
              roleDepartmentKey: change.roleDepartmentKey,
              roleKey: change.roleKey,
              roleOtherText: change.roleOtherText,
            } : {}),
          })
          return section(user, () => deps.sections.identity(user, profile, form))
        }
        case 'professional': {
          // Part B3: the website's Maritime experience card (Seafarer profiles only, checked by the website's rules).
          // 25 Dec: with its rank picker (maritime-profile-card.tsx: ProfileRoleFields persona "seafarer").
          const withRole = roleFieldsSent(change)
          if (change.rank === undefined && !withRole) return mobileError(400, 'invalid_request', 'Invalid change.')
          if (withRole) await deps.ensureRoleCatalog?.()
          const years = change.sailingExperienceYears
          const form = formOf({
            rank: change.rank,
            currentVessel: sentOrSaved(change.currentVessel, profile.currentVessel),
            sailingExperienceYears: years !== undefined ? (years === null ? '' : String(years))
              : profile.sailingExperienceYears === null || profile.sailingExperienceYears === undefined ? '' : String(profile.sailingExperienceYears),
            vesselTypes: terms(change.vesselTypes ?? profile.vesselTypes ?? []),
            tradingAreas: terms(change.tradingAreas ?? profile.tradingAreas ?? []),
            availableFrom: sentOrSaved(change.availableFrom, profile.availableFrom),
            shoreCareerPreference: (change.openToShoreCareer ?? profile.shoreCareerPreference) === true ? 'true' : '',
            ...(withRole ? roleForm(profile, 'seafarer', change) : {}),
          })
          return section(user, () => deps.sections.professional(user, profile, form))
        }
        case 'goals': {
          // Part B3: the website's Profile type & goals form, with the persona details it shows filled in.
          const persona = PERSONAS.find((value) => value === change.persona)
          const shows = detailFieldsFor(profile, persona ?? personaForProfile(profile))
          const companySent = change.currentCompany !== undefined
          // 25 Dec: the form's role picker for the profile type being saved (profile-persona-fields.tsx: never on an
          // organisation account, where the website shows no rank or role).
          const withRole = roleFieldsSent(change) && profile.identityRoot !== 'organisation'
          if (withRole) await deps.ensureRoleCatalog?.()
          const form = formOf({
            persona: change.persona,
            profileIntents: JSON.stringify(change.profileIntents),
            ...(companySent || shows.includes('company') ? {
              currentCompany: companySent ? change.currentCompany : profile.currentCompany ?? '',
              currentCompanyId: companySent ? change.currentCompanyId : profile.currentCompany ? profile.currentOrganization?.id : undefined,
            } : {}),
            rank: change.rank !== undefined ? change.rank : profile.rank ?? undefined,
            specialization: sentOrSaved(change.specialization, profile.specialization),
            institutionName: sentOrSaved(change.institutionName, profile.institutionName),
            familyRelationship: sentOrSaved(change.communityRelationship, profile.communityRelationship),
            ...(withRole ? roleForm(profile, persona ?? personaForProfile(profile), change) : {}),
          })
          return section(user, () => deps.sections.goals(user, profile, form), 'We could not save your profile type and goals. Please try again.')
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
