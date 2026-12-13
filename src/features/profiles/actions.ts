'use server'

import { privacyPreferences } from './privacy-preferences'
import { actionScope } from '@/lib/server/action-scope'
import { isTestRunAccount, reservedNameFieldErrors, reservedWords } from '@/features/auth/name-rules-server'
import { reservedWordIn } from '@/features/auth/signup-rules'
import { redirect } from 'next/navigation'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { homeOrReturnPath } from '@/features/auth/return-path-cookie'
import { assessPlatformText, automatedModerationDetails, moderationBlockMessage, type AutomatedModerationAssessment } from '@/features/moderation/automated'
import { moderationRepository } from '@/features/moderation/repository'
import { getAwsOwnProfile } from './aws-queries'
import { completeActivationWithAurora, completeOnboardingWithAurora } from './onboarding-service'
import { updateProfileWithAurora } from './profile-edit-service'
import { editableRankSchema, onboardingActivationSchema, onboardingSchema } from './schemas'
import { organizationLinkRepository } from './organization-link-repository'
import { resolveCurrentOrganizationLink } from './organization-link-service'
import { PERSONAS, PERSONA_LABELS, type Persona } from './persona'
import { personaForProfile } from './profile-persona-rules'
import { applyProfileRoleFields, type ProfileRoleSelection } from '@/features/roles/profile-role-input'
import { cadetStageLabel, roleDisplayLabel } from '@/features/roles/taxonomy'
import { profilePreferencesSchema } from './profile-preferences'
import { updateProfilePreferencesWithAurora } from './profile-preferences-service'
import { PROFILE_TYPES, type ProfileType } from './types'
import { removeDgProfileDocumentForProfile } from './profile-document-service'
import { normalizeUsername, usernameSchema } from './username'
import { checkUsernameAvailabilityFromAurora, suggestAvailableUsernameFromAurora } from './username-availability'
import type { ZodError } from 'zod'
import { plainFieldErrors } from '@/lib/validation/plain-messages'
import { TERMS_ACCEPTANCE_REQUIRED_MESSAGE, termsAcceptanceRepository } from '@/features/legal/terms-acceptance'
import { refreshPeopleSuggestionsQuietly } from '@/features/ranking/people-refresh'

export type OnboardingFormValues = {
  profileType?: ProfileType
  persona?: Persona
  profileIntents?: string
  identityRoot?: 'professional' | 'organisation'
  primaryIdentity?: string
  primaryIdentityFamily?: string
  secondaryIdentities?: string
  fullName?: string
  slug?: string
  usernameSuggestion?: string
  location?: string
  /** Round GP: ISO country codes, kept on a failed submit. */
  countryOfResidence?: string
  nationality?: string
  headline?: string
  summary?: string
  contactVisibility?: 'private' | 'members' | 'public'
  /** SEO round 1 (7): "Show my profile on search engines like Google", kept on a failed submit. */
  allowSearchIndexing?: boolean
  /** Dec 2026: the 18+ / Terms of Use / Privacy Policy tick-box, kept on a failed submit. */
  acceptTerms?: boolean
  skills?: string
  rank?: string
  currentCompany?: string
  currentCompanyId?: string
  specialization?: string
  institutionName?: string
  familyRelationship?: string
  currentVessel?: string
  sailingExperienceYears?: string
  vesselTypes?: string
  tradingAreas?: string
  shoreCareerPreference?: boolean
  /** Round 12: structured role fields, kept on a failed submit. */
  roleDepartmentKey?: string
  roleKey?: string
  roleOtherText?: string
  cadetStageKey?: string
  cadetCourseKey?: string
  targetDepartmentKey?: string
  targetRoleKey?: string
  occupationText?: string
}

export type ProfileActionState = {
  error?: string
  fieldErrors?: Record<string, string[]>
  revision?: number
  values?: OnboardingFormValues
}

const boundedTextFields = {
  profileIntents: 512,
  usernameSuggestion: 80,
  primaryIdentity: 120,
  primaryIdentityFamily: 120,
  secondaryIdentities: 1600,
  fullName: 160,
  slug: 80,
  location: 120,
  countryOfResidence: 2,
  nationality: 2,
  headline: 160,
  summary: 2000,
  skills: 2000,
  rank: 100,
  currentCompany: 160,
  currentCompanyId: 64,
  specialization: 500,
  institutionName: 160,
  familyRelationship: 80,
  currentVessel: 160,
  sailingExperienceYears: 32,
  vesselTypes: 2000,
  tradingAreas: 2000,
  roleDepartmentKey: 64,
  roleKey: 64,
  roleOtherText: 100,
  cadetStageKey: 64,
  cadetCourseKey: 64,
  targetDepartmentKey: 64,
  targetRoleKey: 64,
  occupationText: 120,
} as const

function readBoundedText(formData: FormData, name: string, maximum: number) {
  const value = formData.get(name)
  return typeof value === 'string' && value.length <= maximum ? value : undefined
}

function captureSafeValues(formData: FormData): OnboardingFormValues {
  const values: OnboardingFormValues = {
    shoreCareerPreference: ['on', 'true'].includes(String(formData.get('shoreCareerPreference') ?? '')),
    allowSearchIndexing: formData.get('allowSearchIndexing') === 'on',
    acceptTerms: formData.get('acceptTerms') === 'on',
  }
  const profileType = PROFILE_TYPES.find((value) => value === formData.get('profileType'))
  const persona = PERSONAS.find((value) => value === formData.get('persona'))
  const identityRoot = (['professional', 'organisation'] as const).find((value) => value === formData.get('identityRoot'))
  const contactVisibility = (['private', 'members', 'public'] as const)
    .find((value) => value === formData.get('contactVisibility'))

  if (profileType) values.profileType = profileType
  if (persona) values.persona = persona
  if (identityRoot) values.identityRoot = identityRoot
  if (contactVisibility) values.contactVisibility = contactVisibility

  for (const [name, maximum] of Object.entries(boundedTextFields)) {
    const value = readBoundedText(formData, name, maximum)
    if (value !== undefined) values[name as keyof typeof boundedTextFields] = value as never
  }

  return values
}

function failureState(
  previousState: ProfileActionState,
  formData: FormData,
  failure: Pick<ProfileActionState, 'error' | 'fieldErrors'>,
): ProfileActionState {
  return {
    ...failure,
    revision: (previousState.revision ?? 0) + 1,
    values: captureSafeValues(formData),
  }
}

function isUniqueViolation(error: unknown) {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === '23505')
}

function isServiceError(error: unknown, code: string) {
  return error instanceof Error && error.message === code
}

function profileModerationAssessment(value: object): AutomatedModerationAssessment {
  const parts = Object.values(value).flatMap((entry) => {
    if (typeof entry === 'string') return [entry]
    if (Array.isArray(entry)) return entry.filter((item): item is string => typeof item === 'string')
    return []
  })
  return assessPlatformText(parts)
}

async function flagProfileModeration(profileId: string, assessment: AutomatedModerationAssessment) {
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
    console.error('profile_automated_moderation_flag_failed', {
      profileId,
      message: error instanceof Error ? error.message : null,
    })
  }
}

const ORGANIZATION_LOOKUP_FAILED = 'We could not check the organization you chose. Your entries are still here; please try again.'

/** Confirms a picked organization is listed on Sea N Shore; null when the lookup itself failed. */
async function linkCurrentOrganization<T extends { currentCompany?: string; currentCompanyId?: string }>(data: T, userId: string) {
  try {
    return await resolveCurrentOrganizationLink(data, organizationLinkRepository, { userId })
  } catch {
    return null
  }
}

function validationFailure(previousState: ProfileActionState, formData: FormData, error: ZodError) {
  return failureState(previousState, formData, {
    fieldErrors: plainFieldErrors(error),
  })
}

export async function completeOnboarding(
  previousState: ProfileActionState,
  formData: FormData,
): Promise<ProfileActionState> {
  const parsed = onboardingSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return validationFailure(previousState, formData, parsed.error)

  const moderation = profileModerationAssessment(parsed.data)
  if (moderation.decision === 'block') {
    return failureState(previousState, formData, { error: moderationBlockMessage() })
  }
  let user
  try {
    user = await requireAwsUser()
  } catch {
    return failureState(previousState, formData, {
      error: 'Your session may have expired. Sign in again, return to onboarding, and submit this step again.',
    })
  }

  const linked = await linkCurrentOrganization(parsed.data, user.id)
  if (!linked) return failureState(previousState, formData, { error: ORGANIZATION_LOOKUP_FAILED })
  if (!linked.ok) return failureState(previousState, formData, { fieldErrors: linked.fieldErrors })
  const data = linked.data

  try {
    await completeOnboardingWithAurora(user.id, data)
    await flagProfileModeration(user.id, moderation)
  } catch (error) {
    if (isUniqueViolation(error)) {
      return failureState(previousState, formData, {
        fieldErrors: { slug: ['That username is already in use. Choose a different username and try again.'] },
      })
    }
    return failureState(previousState, formData, {
      error: 'We could not save your profile. Your entries are still here; please try again.',
    })
  }

  // SEO round 1 (7): only a member who ticked "Show my profile on search engines" turns it on; the default stays off.
  // A failed save does not stop onboarding: Settings › Privacy and the profile page offer it again.
  if (formData.get('allowSearchIndexing') === 'on') {
    await privacyPreferences.set(user.id, 'allowSearchIndexing', true).catch(() => undefined)
  }

  // Round G (G2): a new member gets People you may know straight away, not after the nightly run.
  await refreshPeopleSuggestionsQuietly(user.id)
  redirect(await homeOrReturnPath())
}

type OnboardingUsernameChoice = { slug: string; autoGenerated: boolean }

/**
 * A first-time member never has to fix a username to finish onboarding: a
 * valid, available handle they typed or kept is used as-is, and anything else
 * (empty, invalid, reserved, taken) is replaced with a generated handle they
 * can change later from their profile.
 */
async function resolveOnboardingUsername(
  profileId: string,
  input: { submitted: unknown; suggested: unknown; fullName: unknown; email: string | null },
  options: { forceGenerated?: boolean } = {},
): Promise<OnboardingUsernameChoice> {
  const suggested = typeof input.suggested === 'string' ? normalizeUsername(input.suggested) : ''
  const submitted = usernameSchema.safeParse(input.submitted)
  if (!options.forceGenerated && submitted.success) {
    const availability = await checkUsernameAvailabilityFromAurora(profileId, submitted.data)
    if (availability.available) {
      return { slug: submitted.data, autoGenerated: submitted.data === suggested }
    }
  }

  // Sign-up protection (owner 1 Dec): never suggest a username containing a reserved word.
  const words = await isTestRunAccount(input.email) ? [] : await reservedWords()
  const slug = await suggestAvailableUsernameFromAurora(profileId, {
    fullName: typeof input.fullName === 'string' ? input.fullName : null,
    email: input.email,
  }, (candidate) => reservedWordIn(candidate, words) !== null)
  return { slug, autoGenerated: true }
}

/** Adds the structured role to a service call only when the form carried one. */
function withRole(role: ProfileRoleSelection | null) {
  return role ? { role } : {}
}

/**
 * Without a typed headline, a profile is introduced by its picked role (or occupation, or cadet stage)
 * rather than the bare profile type label.
 */
function withRoleHeadline<T extends { persona: Persona; headline: string }>(data: T, role: ProfileRoleSelection | null): T {
  if (!role || data.headline !== PERSONA_LABELS[data.persona]) return data
  const label = roleDisplayLabel({ roleKey: role.roleKey, otherText: role.roleOtherText })
    ?? role.occupationText
    ?? cadetStageLabel(role.cadetStageKey)
  return label ? { ...data, headline: label.slice(0, 160) } : data
}

async function discardDgProfileForNonSeafarer(profileId: string, persona: Persona) {
  if (persona === 'seafarer') return
  try {
    await removeDgProfileDocumentForProfile(profileId)
  } catch (error) {
    console.error('onboarding_dg_profile_cleanup_failed', {
      profileId,
      message: error instanceof Error ? error.message : null,
    })
  }
}

export async function completeActivation(
  previousState: ProfileActionState,
  formData: FormData,
): Promise<ProfileActionState> {
  let user
  try {
    user = await requireAwsUser()
  } catch {
    return failureState(previousState, formData, {
      error: 'Your session may have expired. Sign in again, return to onboarding, and submit this step again.',
    })
  }

  // Round 12: Department → Rank / Role, cadet stage and target role, or occupation, per persona.
  const activationPersona = PERSONAS.find((entry) => entry === formData.get('persona'))
  const appliedRole = activationPersona ? applyProfileRoleFields(formData, activationPersona) : null
  if (appliedRole && !appliedRole.ok) return failureState(previousState, formData, { fieldErrors: appliedRole.fieldErrors })
  const role = appliedRole?.ok ? appliedRole.role : null

  const rawValues = Object.fromEntries(appliedRole?.ok ? appliedRole.formData : formData)
  const usernameInput = {
    submitted: rawValues.slug,
    suggested: rawValues.usernameSuggestion,
    fullName: rawValues.fullName,
    email: user.email,
  }

  let username: OnboardingUsernameChoice
  try {
    username = await resolveOnboardingUsername(user.id, usernameInput)
  } catch {
    return failureState(previousState, formData, {
      error: 'We could not save your profile. Your entries are still here; please try again.',
    })
  }

  const parsed = onboardingActivationSchema.safeParse({ ...rawValues, slug: username.slug })
  // App Store 1.2 / Play UGC (Dec 2026): every new member confirms they are 18+ and accepts the Terms and Privacy
  // Policy before their profile is created, whichever way they signed up (email, Google, Apple, the app).
  const termsError = formData.get('acceptTerms') === 'on' ? null : TERMS_ACCEPTANCE_REQUIRED_MESSAGE
  if (!parsed.success) {
    const failure = validationFailure(previousState, formData, parsed.error)
    return termsError ? { ...failure, fieldErrors: { ...failure.fieldErrors, acceptTerms: [termsError] } } : failure
  }
  if (termsError) return failureState(previousState, formData, { fieldErrors: { acceptTerms: [termsError] } })
  // Sign-up protection (owner 1 Dec): reserved words in the name or username (Google sign-ups included).
  const reserved = await reservedNameFieldErrors({ fullName: parsed.data.fullName, slug: parsed.data.slug, email: user.email })
  if (reserved) return failureState(previousState, formData, { fieldErrors: reserved })

  const linked = await linkCurrentOrganization(withRoleHeadline(parsed.data, role), user.id)
  if (!linked) return failureState(previousState, formData, { error: ORGANIZATION_LOOKUP_FAILED })
  if (!linked.ok) return failureState(previousState, formData, { fieldErrors: linked.fieldErrors })
  const activation = linked.data

  const moderation = profileModerationAssessment(activation)
  if (moderation.decision === 'block') {
    return failureState(previousState, formData, { error: moderationBlockMessage() })
  }

  try {
    try {
      await completeActivationWithAurora(user.id, activation, { usernameAutoGenerated: username.autoGenerated, ...withRole(role) })
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      // Someone claimed the handle between the check and the save: pick another one and finish anyway.
      username = await resolveOnboardingUsername(user.id, usernameInput, { forceGenerated: true })
      await completeActivationWithAurora(user.id, { ...activation, slug: username.slug }, { usernameAutoGenerated: true, ...withRole(role) })
    }
    await flagProfileModeration(user.id, moderation)
  } catch {
    return failureState(previousState, formData, {
      error: 'We could not save your profile. Your entries are still here; please try again.',
    })
  }

  await discardDgProfileForNonSeafarer(user.id, activation.persona)
  // Best effort: the profile is saved; before migration 0123 there is nowhere to record it yet.
  await termsAcceptanceRepository.record(user.id, 'web_onboarding').catch((error: unknown) => {
    console.error('[terms_acceptance_record_failed]', { code: (error as { code?: string } | null)?.code ?? null })
  })
  redirect(await homeOrReturnPath())
}

export async function updateProfilePreferences(
  previousState: ProfileActionState,
  formData: FormData,
): Promise<ProfileActionState> {
  const parsed = profilePreferencesSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return validationFailure(previousState, formData, parsed.error)

  const moderation = profileModerationAssessment(parsed.data)
  if (moderation.decision === 'block') {
    return failureState(previousState, formData, { error: moderationBlockMessage() })
  }

  let user
  try {
    user = await requireAwsUser()
  } catch {
    return failureState(previousState, formData, {
      error: 'Your session may have expired. Sign in again and try saving your profile preferences.',
    })
  }

  try {
    await updateProfilePreferencesWithAurora(user.id, parsed.data)
    await flagProfileModeration(user.id, moderation)
  } catch {
    return failureState(previousState, formData, {
      error: 'We could not save your profile preferences. Your selections are still here; please try again.',
    })
  }

  redirect('/profile')
}

export async function updateProfile(
  previousState: ProfileActionState,
  submittedForm: FormData,
): Promise<ProfileActionState> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const user = await requireAwsUser()
    const profile = await getAwsOwnProfile()
    if (!profile) {
      return failureState(previousState, submittedForm, {
        error: 'We could not load your profile. Please refresh and try again.',
      })
    }
  
    const appliedRole = applyProfileRoleFields(submittedForm, personaForProfile(profile))
    if (!appliedRole.ok) return failureState(previousState, submittedForm, { fieldErrors: appliedRole.fieldErrors })
    const formData = appliedRole.formData
  
    const rawValues = Object.fromEntries(formData)
    const parsed = onboardingSchema.safeParse({ ...rawValues, profileType: profile.profileType })
    if (!parsed.success) return validationFailure(previousState, formData, parsed.error)
    // Sign-up protection (owner 1 Dec): only a changed name or username is checked, so nobody is locked out of editing.
    const reserved = await reservedNameFieldErrors({
      fullName: parsed.data.fullName !== profile.fullName ? parsed.data.fullName : null,
      slug: 'slug' in parsed.data && typeof parsed.data.slug === 'string' && parsed.data.slug !== profile.slug ? parsed.data.slug : null,
      email: user.email,
    })
    if (reserved) return failureState(previousState, formData, { fieldErrors: reserved })
  
    // A rank left from an earlier profile is saved as typed, or cleared, even for profile types whose schema drops rank.
    const rankSubmitted = formData.has('rank')
    const rank = rankSubmitted ? editableRankSchema.safeParse({ rank: rawValues.rank }) : null
    if (rank && !rank.success) return validationFailure(previousState, formData, rank.error)
    const input = rank?.success ? { ...parsed.data, rank: rank.data.rank } : parsed.data
  
    const linked = await linkCurrentOrganization(input, user.id)
    if (!linked) return failureState(previousState, formData, { error: ORGANIZATION_LOOKUP_FAILED })
    if (!linked.ok) return failureState(previousState, formData, { fieldErrors: linked.fieldErrors })
    const data = linked.data
  
    const moderation = profileModerationAssessment(data)
    if (moderation.decision === 'block') {
      return failureState(previousState, formData, { error: moderationBlockMessage() })
    }
  
    try {
      // A cleared organization field clears the saved organization; an absent field leaves it alone.
      await updateProfileWithAurora(user.id, data, true, {
        currentCompanySubmitted: formData.has('currentCompany'),
        rankSubmitted,
        ...withRole(appliedRole.role),
      })
      await flagProfileModeration(user.id, moderation)
    } catch (error) {
      if (isUniqueViolation(error)) {
        return failureState(previousState, formData, {
          fieldErrors: { slug: ['That username is already in use.'] },
        })
      }
      if (isServiceError(error, 'username_change_limit')) {
        return failureState(previousState, formData, {
          fieldErrors: { slug: ['You have used both username changes. Your username is now locked.'] },
        })
      }
      return failureState(previousState, formData, {
        error: 'We could not save your profile. Your entries are still here; please try again.',
      })
    }
  
    redirect('/profile')
  })
}
