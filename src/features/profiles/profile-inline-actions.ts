'use server'

import { actionScope } from '@/lib/server/action-scope'
import { revalidatePath } from 'next/cache'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { moderationBlockMessage } from '@/features/moderation/automated'
import { getAwsOwnProfile } from './aws-queries'
import { optionalOrganizationIdSchema } from './organization-link'
import { organizationLinkRepository } from './organization-link-repository'
import { parseProfileRoleFields, profileRoleFieldsSubmitted } from '@/features/roles/profile-role-input'
import {
  setProfileCurrentOrganizationWithAurora,
  updateProfileRoleWithAurora,
} from './profile-inline-edit-service'
import { personaForProfile } from './profile-persona-rules'
import {
  assessProfileSection,
  flagProfileModeration,
  updateProfileAboutSectionFor,
  updateProfileGoalsSectionFor,
  updateProfileIdentitySectionFor,
  updateProfileProfessionalSectionFor,
  type ProfileSectionOutcome,
} from './profile-section-updates'
import { refreshPeopleSuggestionsQuietly } from '@/features/ranking/people-refresh'

export type ProfileInlineActionState = {
  error?: string
  fieldErrors?: Record<string, string[]>
  success?: boolean
  revision?: number
}

function nextFailure(
  previousState: ProfileInlineActionState,
  failure: Pick<ProfileInlineActionState, 'error' | 'fieldErrors'>,
): ProfileInlineActionState {
  return { ...failure, revision: (previousState.revision ?? 0) + 1 }
}

function successState(previousState: ProfileInlineActionState): ProfileInlineActionState {
  return { success: true, revision: (previousState.revision ?? 0) + 1 }
}

function revalidateProfilePaths(slug: string) {
  revalidatePath('/profile')
  revalidatePath('/home')
  revalidatePath(`/people/${slug}`)
}

/** A section outcome from profile-section-updates as the form's state (the error, or the field errors). */
function outcomeState(previousState: ProfileInlineActionState, outcome: Exclude<ProfileSectionOutcome, { ok: true }>) {
  return nextFailure(previousState, outcome.fieldErrors ? { fieldErrors: outcome.fieldErrors } : { error: outcome.error })
}

/**
 * The header pencil: profile type, name, username, headline, location, current organization,
 * rank and contact visibility (round 11). A profile type change saves through the preferences
 * service in the same transaction.
 */
export async function updateProfileIdentitySection(
  previousState: ProfileInlineActionState,
  submittedForm: FormData,
): Promise<ProfileInlineActionState> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const user = await requireAwsUser()
    const profile = await getAwsOwnProfile()
    if (!profile) return nextFailure(previousState, { error: 'We could not load your profile. Please refresh and try again.' })

    const outcome = await updateProfileIdentitySectionFor(user, profile, submittedForm)
    if (!outcome.ok) return outcomeState(previousState, outcome)

    revalidateProfilePaths(profile.slug)
    if (outcome.slug && outcome.slug !== profile.slug) revalidatePath(`/people/${outcome.slug}`)
    return successState(previousState)
  })
}

/**
 * The Profile box of "Access & goals" (round 11), and the profile type & goals form on Edit
 * profile: profile type, goals and the persona details, plus the organization and rank it shows.
 */
export async function updateProfileGoalsSection(
  previousState: ProfileInlineActionState,
  submittedForm: FormData,
): Promise<ProfileInlineActionState> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const user = await requireAwsUser()
    const profile = await getAwsOwnProfile()
    if (!profile) return nextFailure(previousState, { error: 'We could not load your profile. Please refresh and try again.' })

    const outcome = await updateProfileGoalsSectionFor(user, profile, submittedForm)
    if (!outcome.ok) return outcomeState(previousState, outcome)

    if (outcome.saved) revalidateProfilePaths(profile.slug)
    return successState(previousState)
  })
}

/**
 * The Organizations card pencil (round 11): which of the member's organizations the header shows
 * as their current one, keep the organization already saved, or show none. Only organizations the
 * member belongs to on Sea N Shore can be chosen.
 */
export async function updateProfileCurrentOrganization(
  previousState: ProfileInlineActionState,
  formData: FormData,
): Promise<ProfileInlineActionState> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const user = await requireAwsUser()
    const profile = await getAwsOwnProfile()
    if (!profile) return nextFailure(previousState, { error: 'We could not load your profile. Please refresh and try again.' })
    if (profile.identityRoot === 'organisation') {
      return nextFailure(previousState, { error: 'Organisation accounts do not show a current organization.' })
    }
  
    const choice = formData.get('currentOrganization')
    if (choice === 'keep') return successState(previousState)
  
    let organization: { currentCompany?: string; currentCompanyId?: string }
    if (choice === 'none') {
      organization = {}
    } else {
      const id = optionalOrganizationIdSchema.safeParse(choice)
      if (!id.success || !id.data) {
        return nextFailure(previousState, { fieldErrors: { currentOrganization: ['Choose one of your organizations, or none.'] } })
      }
      try {
        const memberships = await organizationLinkRepository.listProfileOrganizations(user.id, 50)
        const membership = memberships.find((entry) => entry.id === id.data)
        if (!membership) {
          return nextFailure(previousState, { fieldErrors: { currentOrganization: ['You can only choose an organization you belong to.'] } })
        }
        organization = { currentCompany: membership.name, currentCompanyId: membership.id }
      } catch {
        return nextFailure(previousState, { error: 'We could not check your organizations. Please try again.' })
      }
    }
  
    try {
      await setProfileCurrentOrganizationWithAurora(user.id, organization)
    } catch {
      return nextFailure(previousState, { error: 'We could not save your current organization. Please try again.' })
    }
  
    revalidateProfilePaths(profile.slug)
    return successState(previousState)
  })
}

export async function updateProfileAboutSection(
  previousState: ProfileInlineActionState,
  formData: FormData,
): Promise<ProfileInlineActionState> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const user = await requireAwsUser()
    const profile = await getAwsOwnProfile()
    if (!profile) return nextFailure(previousState, { error: 'We could not load your profile. Please refresh and try again.' })

    const outcome = await updateProfileAboutSectionFor(user, profile, formData)
    if (!outcome.ok) return outcomeState(previousState, outcome)

    revalidateProfilePaths(profile.slug)
    return successState(previousState)
  })
}

export async function updateProfileProfessionalSection(
  previousState: ProfileInlineActionState,
  submittedForm: FormData,
): Promise<ProfileInlineActionState> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const user = await requireAwsUser()
    const profile = await getAwsOwnProfile()
    if (!profile) return nextFailure(previousState, { error: 'We could not load your profile. Please refresh and try again.' })

    const outcome = await updateProfileProfessionalSectionFor(user, profile, submittedForm)
    if (!outcome.ok) return outcomeState(previousState, outcome)

    revalidateProfilePaths(profile.slug)
    return successState(previousState)
  })
}

/**
 * Round 12 "Select your rank so jobs can match you" banner on Home and My Profile: saves only the
 * Department → Rank (or a cadet's stage and target role) for the member's profile type.
 */
export async function updateProfileRoleSection(
  previousState: ProfileInlineActionState,
  formData: FormData,
): Promise<ProfileInlineActionState> {
  // Round CAP: one auth and access read per call.
  return actionScope(async () => {
    const user = await requireAwsUser()
    const profile = await getAwsOwnProfile()
    if (!profile) return nextFailure(previousState, { error: 'We could not load your profile. Please refresh and try again.' })
    if (!profileRoleFieldsSubmitted(formData)) return nextFailure(previousState, { error: 'Choose your rank from the list.' })
  
    const persona = personaForProfile(profile)
    const parsed = parseProfileRoleFields(Object.fromEntries(formData), persona)
    if (!parsed.ok) return nextFailure(previousState, { fieldErrors: parsed.fieldErrors })
    const moderation = assessProfileSection({ other: parsed.data.roleOtherText ?? '' })
    if (moderation.decision === 'block') return nextFailure(previousState, { error: moderationBlockMessage() })
  
    try {
      await updateProfileRoleWithAurora(user.id, parsed.data, persona === 'seafarer' ? parsed.rankText : null)
      await flagProfileModeration(user.id, moderation)
    } catch {
      return nextFailure(previousState, { error: 'We could not save your rank. Please try again.' })
    }
    await refreshPeopleSuggestionsQuietly(user.id)
  
    revalidateProfilePaths(profile.slug)
    revalidatePath('/jobs')
    return successState(previousState)
  })
}
