import { reservedNameFieldErrors } from '@/features/auth/name-rules-server'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { z } from 'zod'
import { assessPlatformText, automatedModerationDetails, moderationBlockMessage, type AutomatedModerationAssessment } from '@/features/moderation/automated'
import { moderationRepository } from '@/features/moderation/repository'
import { optionalOrganizationIdSchema } from './organization-link'
import { organizationLinkRepository } from './organization-link-repository'
import { resolveCurrentOrganizationLink } from './organization-link-service'
import { applyProfileRoleFields, type ProfileRoleSelection } from '@/features/roles/profile-role-input'
import { PERSONAS, personaUsesProfessionalCompany, type Persona, type ProfileIntent } from './persona'
import {
  updateProfileAboutSectionWithAurora,
  updateProfileGoalsSectionWithAurora,
  updateProfileIdentitySectionWithAurora,
  updateProfileProfessionalSectionWithAurora,
  type ProfileCardPreferences,
} from './profile-inline-edit-service'
import {
  profileAboutSectionSchema,
  profileIdentitySectionSchema,
  profileProfessionalSectionSchema,
} from './profile-inline-schemas'
import { isSeafarerProfile, personaForProfile } from './profile-persona-rules'
import { profilePreferencesSchema, retainedPersonaDetailsSchema } from './profile-preferences'
import { editableRankSchema } from './schemas'
import type { OwnProfile } from './types'
import { plainFieldErrors } from '@/lib/validation/plain-messages'
import { refreshPeopleSuggestionsQuietly } from '@/features/ranking/people-refresh'

/**
 * The rules, words and writes of the website's profile section forms (the header pencil, About, Maritime experience
 * and Profile type & goals), for a member the caller has already identified. The website's server actions
 * (profile-inline-actions.ts) resolve the member from the cookie session and call these; the mobile app (POST
 * /api/mobile/v1/profile) calls them for the member behind the bearer token. Nothing here reads a session or
 * revalidates a page.
 */
export type ProfileSectionOutcome =
  | { ok: true; saved: boolean; slug?: string }
  | {
      ok: false
      /** invalid: field errors · blocked: the safety filter · not_permitted: not this profile type · failed: not saved. */
      reason: 'invalid' | 'blocked' | 'not_permitted' | 'failed'
      error?: string
      fieldErrors?: Record<string, string[]>
    }

export const PROFILE_SECTION_SAVE_FAILED = 'We could not save this section. Please try again.'
export const PROFILE_GOALS_SAVE_FAILED = 'We could not save your profile type and goals. Please try again.'
export const ORGANIZATION_CHECK_FAILED = 'We could not check the organization you chose. Please try again.'
export const MARITIME_EXPERIENCE_SEAFARERS_ONLY = 'Maritime experience is available only for Seafarer profiles.'

function invalid(fieldErrors: Record<string, string[]>): ProfileSectionOutcome {
  return { ok: false, reason: 'invalid', fieldErrors }
}

function failed(error: string): ProfileSectionOutcome {
  return { ok: false, reason: 'failed', error }
}

function blocked(): ProfileSectionOutcome {
  return { ok: false, reason: 'blocked', error: moderationBlockMessage() }
}

export function assessProfileSection(value: object): AutomatedModerationAssessment {
  const parts = Object.values(value).flatMap((entry) => {
    if (typeof entry === 'string') return [entry]
    if (Array.isArray(entry)) return entry.filter((item): item is string => typeof item === 'string')
    return []
  })
  return assessPlatformText(parts)
}

export async function flagProfileModeration(profileId: string, assessment: AutomatedModerationAssessment) {
  if (assessment.decision !== 'review' || !assessment.reason) return
  const details = automatedModerationDetails(assessment)
  if (!details) return
  try {
    await moderationRepository.flagContentAutomatically({
      targetType: 'profile',
      targetId: profileId,
      reason: assessment.reason,
      details,
    })
  } catch (error) {
    console.error('profile_inline_automated_moderation_flag_failed', {
      profileId,
      message: error instanceof Error ? error.message : null,
    })
  }
}

function isUniqueViolation(error: unknown) {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === '23505')
}

function isServiceError(error: unknown, code: string) {
  return error instanceof Error && error.message === code
}

type CardPreferencesResult =
  | { ok: true; preferences?: ProfileCardPreferences }
  | { ok: false; fieldErrors: Record<string, string[]> }

function sameText(left: unknown, right: string | null | undefined) {
  const submitted = typeof left === 'string' ? left.trim() : ''
  return submitted === (right?.trim() ?? '')
}

/**
 * Reads a profile type (persona) change submitted with a card, validated by the same schema as the
 * profile type & goals form. Saved persona details that the editor kept on screen are retained.
 * A profile from before personas existed only takes a persona when the member changed something.
 */
function readCardPreferences(
  profile: OwnProfile,
  formData: FormData,
  intents: ProfileIntent[] | string,
): CardPreferencesResult {
  const raw = Object.fromEntries(formData)
  const parsed = profilePreferencesSchema.safeParse({ ...raw, profileIntents: intents })
  if (!parsed.success) return { ok: false, fieldErrors: plainFieldErrors(parsed.error) }
  const retained = retainedPersonaDetailsSchema.safeParse(raw)
  if (!retained.success) return { ok: false, fieldErrors: plainFieldErrors(retained.error) }

  if (parsed.data.persona === 'seafarer') {
    const rank = typeof raw.rank === 'string' ? raw.rank.trim() : ''
    if (rank.length < 2) return { ok: false, fieldErrors: { rank: ['Add your current or most recent rank.'] } }
  }

  if (!profile.persona && typeof intents !== 'string') {
    const unchanged = parsed.data.persona === personaForProfile(profile)
      && sameText(raw.familyRelationship, profile.communityRelationship)
      && sameText(raw.institutionName, profile.institutionName)
      && sameText(raw.specialization, profile.specialization)
    if (unchanged) return { ok: true }
  }

  return {
    ok: true,
    preferences: {
      data: parsed.data,
      retained: {
        communityRelationship: formData.has('familyRelationship') ? retained.data.familyRelationship ?? null : null,
        institutionName: formData.has('institutionName') ? retained.data.institutionName ?? null : null,
        specialization: formData.has('specialization') ? retained.data.specialization ?? null : null,
      },
    },
  }
}

/** Adds the structured role to a service call only when the form carried one. */
function withRole(role: ProfileRoleSelection | null) {
  return role ? { role } : {}
}

/** The persona a form saves as: the submitted profile type, else the saved one. */
function submittedPersona(profile: OwnProfile, formData: FormData): Persona {
  const submitted = PERSONAS.find((entry) => entry === formData.get('persona'))
  return submitted ?? personaForProfile(profile)
}

function savedIntents(profile: OwnProfile): ProfileIntent[] {
  return profile.profileIntents?.length ? profile.profileIntents : ['community']
}

const organizationFieldsSchema = z.object({
  currentCompany: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined),
    z.string().max(160, 'Keep the organization name to 160 characters or fewer.').optional(),
  ),
  currentCompanyId: optionalOrganizationIdSchema,
})

/**
 * The header pencil: profile type, name, username, headline, location, current organization,
 * rank and contact visibility (round 11). A profile type change saves through the preferences
 * service in the same transaction.
 */
export async function updateProfileIdentitySectionFor(
  user: AwsVerifiedUser,
  profile: OwnProfile,
  submittedForm: FormData,
): Promise<ProfileSectionOutcome> {
  // Round 12: Department → Rank / Role pickers; the rank text follows the picked rank.
  const applied = applyProfileRoleFields(submittedForm, submittedPersona(profile, submittedForm))
  if (!applied.ok) return invalid(applied.fieldErrors)
  const formData = applied.formData

  const parsed = profileIdentitySectionSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return invalid(plainFieldErrors(parsed.error))

  const organisationAccount = profile.identityRoot === 'organisation'
  let preferences: ProfileCardPreferences | undefined
  if (!organisationAccount && formData.has('persona')) {
    const read = readCardPreferences(profile, formData, savedIntents(profile))
    if (!read.ok) return invalid(read.fieldErrors)
    preferences = read.preferences
  }

  let identity = parsed.data
  try {
    const linked = await resolveCurrentOrganizationLink(parsed.data, organizationLinkRepository, { userId: user.id })
    if (!linked.ok) return invalid(linked.fieldErrors)
    identity = linked.data
  } catch {
    return failed(ORGANIZATION_CHECK_FAILED)
  }

  // Sign-up protection (owner 1 Dec): a changed name or username may not contain a reserved word.
  const reserved = await reservedNameFieldErrors({
    fullName: identity.fullName !== profile.fullName ? identity.fullName : null,
    slug: identity.slug !== profile.slug ? identity.slug : null,
    email: user.email,
  })
  if (reserved) return invalid(reserved)

  const moderation = assessProfileSection({ ...identity, ...preferences?.data, ...preferences?.retained })
  if (moderation.decision === 'block') return blocked()

  const persona = preferences?.data.persona ?? profile.persona
  try {
    await updateProfileIdentitySectionWithAurora(
      user.id,
      identity,
      // Round 10: a saved organization stays editable even when the persona does not ask for one.
      (persona ? personaUsesProfessionalCompany(persona) : true) || formData.has('currentCompany'),
      preferences
        ? { rankSubmitted: formData.has('rank'), preferences, ...withRole(applied.role) }
        : { rankSubmitted: formData.has('rank'), ...withRole(applied.role) },
    )
    await flagProfileModeration(user.id, moderation)
  } catch (error) {
    if (isUniqueViolation(error)) return invalid({ slug: ['That username is already in use.'] })
    if (isServiceError(error, 'username_change_limit')) {
      return invalid({ slug: ['You have used both username changes. Your username is now locked.'] })
    }
    return failed(PROFILE_SECTION_SAVE_FAILED)
  }
  return { ok: true, saved: true, slug: parsed.data.slug }
}

/**
 * The Profile box of "Access & goals" (round 11), and the profile type & goals form on Edit
 * profile: profile type, goals and the persona details, plus the organization and rank it shows.
 */
export async function updateProfileGoalsSectionFor(
  user: AwsVerifiedUser,
  profile: OwnProfile,
  submittedForm: FormData,
): Promise<ProfileSectionOutcome> {
  const applied = applyProfileRoleFields(submittedForm, submittedPersona(profile, submittedForm))
  if (!applied.ok) return invalid(applied.fieldErrors)
  const formData = applied.formData

  const intents = formData.get('profileIntents')
  const read = readCardPreferences(profile, formData, typeof intents === 'string' ? intents : '')
  if (!read.ok) return invalid(read.fieldErrors)
  const preferences = read.preferences
  if (!preferences) {
    // An older profile that kept its profile type can still pick its rank / role.
    if (!applied.role) return { ok: true, saved: false }
    try {
      await updateProfileGoalsSectionWithAurora(user.id, null, { role: applied.role })
    } catch {
      return failed(PROFILE_GOALS_SAVE_FAILED)
    }
    return { ok: true, saved: true }
  }

  const rankSubmitted = formData.has('rank')
  const rank = rankSubmitted ? editableRankSchema.safeParse({ rank: formData.get('rank') }) : null
  if (rank && !rank.success) return invalid(plainFieldErrors(rank.error))

  let organization: { currentCompany?: string; currentCompanyId?: string } | undefined
  if (formData.has('currentCompany') && profile.identityRoot !== 'organisation') {
    const submitted = organizationFieldsSchema.safeParse(Object.fromEntries(formData))
    if (!submitted.success) return invalid(plainFieldErrors(submitted.error))
    try {
      const linked = await resolveCurrentOrganizationLink(submitted.data, organizationLinkRepository, { userId: user.id })
      if (!linked.ok) return invalid(linked.fieldErrors)
      organization = linked.data
    } catch {
      return failed(ORGANIZATION_CHECK_FAILED)
    }
  }

  const moderation = assessProfileSection({ ...preferences.data, ...preferences.retained, ...organization, rank: rank?.data?.rank })
  if (moderation.decision === 'block') return blocked()

  try {
    await updateProfileGoalsSectionWithAurora(user.id, preferences, {
      organization,
      rankSubmitted,
      rank: rank?.success ? rank.data.rank : undefined,
      ...withRole(applied.role),
    })
    await flagProfileModeration(user.id, moderation)
  } catch {
    return failed(PROFILE_GOALS_SAVE_FAILED)
  }
  return { ok: true, saved: true }
}

/** About: the summary and the skills (both replaced), then People you may know is refreshed. */
export async function updateProfileAboutSectionFor(
  user: AwsVerifiedUser,
  _profile: OwnProfile,
  formData: FormData,
): Promise<ProfileSectionOutcome> {
  const parsed = profileAboutSectionSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return invalid(plainFieldErrors(parsed.error))
  const moderation = assessProfileSection(parsed.data)
  if (moderation.decision === 'block') return blocked()

  try {
    await updateProfileAboutSectionWithAurora(user.id, parsed.data)
    await flagProfileModeration(user.id, moderation)
  } catch {
    return failed(PROFILE_SECTION_SAVE_FAILED)
  }

  // Round G (G2): rank and company drive People you may know.
  await refreshPeopleSuggestionsQuietly(user.id)
  return { ok: true, saved: true }
}

/** Maritime experience (Seafarer profiles only): rank, vessel, sea time, vessel types, trading areas, availability. */
export async function updateProfileProfessionalSectionFor(
  user: AwsVerifiedUser,
  profile: OwnProfile,
  submittedForm: FormData,
): Promise<ProfileSectionOutcome> {
  if (!isSeafarerProfile(profile)) return { ok: false, reason: 'not_permitted', error: MARITIME_EXPERIENCE_SEAFARERS_ONLY }
  const applied = applyProfileRoleFields(submittedForm, 'seafarer')
  if (!applied.ok) return invalid(applied.fieldErrors)
  const formData = applied.formData

  const parsed = profileProfessionalSectionSchema.safeParse({
    ...Object.fromEntries(formData),
    profileType: profile.profileType,
  })
  if (!parsed.success) return invalid(plainFieldErrors(parsed.error))
  const moderation = assessProfileSection(parsed.data)
  if (moderation.decision === 'block') return blocked()

  try {
    if (applied.role) await updateProfileProfessionalSectionWithAurora(user.id, parsed.data, applied.role)
    else await updateProfileProfessionalSectionWithAurora(user.id, parsed.data)
    await flagProfileModeration(user.id, moderation)
  } catch {
    return failed(PROFILE_SECTION_SAVE_FAILED)
  }
  return { ok: true, saved: true }
}
