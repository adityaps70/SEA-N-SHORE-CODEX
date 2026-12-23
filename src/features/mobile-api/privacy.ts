import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import {
  CONNECTIONS_VISIBILITIES,
  CONNECTIONS_VISIBILITY_LABELS,
  MESSAGE_PERMISSIONS,
  MESSAGE_PERMISSION_LABELS,
} from '@/features/profiles/privacy-choices'
import {
  canBeOpenToRecruiters,
  DEFAULT_PRIVACY_CHOICES,
  DEFAULT_PRIVACY_PREFERENCES,
  isPrivacyPreferenceKey,
  type PrivacyChoices,
  type PrivacyPreferences,
} from '@/features/profiles/privacy-preferences'
import {
  OPEN_TO_RECRUITERS_PERSONAS_ONLY,
  UNKNOWN_PRIVACY_SETTING,
  type PrivacyActionResult,
  type PrivacyChoiceActionResult,
} from '@/features/profiles/privacy-settings'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1, batch 2): Settings › Privacy, with the website's own reads and saves
 * (features/profiles/privacy-preferences.ts and privacy-settings.ts).
 *
 * GET  /settings/privacy → { preferences, choices, offerOpenToWork, options }
 * POST /settings/privacy { key, value } → { key, value }, one setting at a time as the website saves them:
 *   switches (value true/false): showInPeopleSuggestions, openToRecruiters, allowSearchIndexing
 *   choices (value a string):    messagePermission (everyone | connections | nobody),
 *                                connectionsVisibility (everyone | connections | only_me)
 * "Let recruiters find me as open to work" is offered to seafarers and shore professionals only (`offerOpenToWork`);
 * switching it on for anyone else is 403 not_permitted, as the website refuses it. No text: no edge exemption needed.
 */
export type MobilePrivacyDependencies = {
  preferences: (profileId: string) => Promise<PrivacyPreferences>
  choices: (profileId: string) => Promise<PrivacyChoices>
  /** The member's persona, read for the member behind the bearer token (null before onboarding). */
  persona: (user: AwsVerifiedUser) => Promise<string | null>
  savePreference: (profileId: string, key: string, value: boolean) => Promise<PrivacyActionResult>
  saveChoice: (profileId: string, key: string, value: string) => Promise<PrivacyChoiceActionResult>
}

const changeBody = z.object({
  key: z.string().max(64),
  value: z.union([z.boolean(), z.string().max(32)]),
}).strict()

export const MOBILE_PRIVACY_OPTIONS = {
  messagePermissions: MESSAGE_PERMISSIONS.map((value) => ({ value, label: MESSAGE_PERMISSION_LABELS[value] })),
  connectionsVisibilities: CONNECTIONS_VISIBILITIES.map((value) => ({ value, label: CONNECTIONS_VISIBILITY_LABELS[value] })),
}

function failure(error: string) {
  if (error === OPEN_TO_RECRUITERS_PERSONAS_ONLY) return mobileError(403, 'not_permitted', error)
  if (error === UNKNOWN_PRIVACY_SETTING) return mobileError(400, 'invalid_request', error)
  return mobileError(500, 'server_error', error)
}

export function createMobilePrivacy(deps: MobilePrivacyDependencies) {
  return {
    /** GET /api/mobile/v1/settings/privacy: the website's page falls back to the defaults when a read fails. */
    async get(user: AwsVerifiedUser) {
      const [preferences, choices, persona] = await Promise.all([
        deps.preferences(user.id).catch(() => DEFAULT_PRIVACY_PREFERENCES),
        deps.choices(user.id).catch(() => DEFAULT_PRIVACY_CHOICES),
        deps.persona(user).catch(() => null),
      ])
      return mobileJson({ preferences, choices, offerOpenToWork: canBeOpenToRecruiters(persona), options: MOBILE_PRIVACY_OPTIONS })
    },

    /** POST /api/mobile/v1/settings/privacy { key, value } */
    async change(user: AwsVerifiedUser, request: Request) {
      const read = await readMobileJsonBody(request)
      if (!read.ok) return read.response
      const parsed = changeBody.safeParse(read.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Unknown setting.')
      const { key, value } = parsed.data
      if (isPrivacyPreferenceKey(key)) {
        if (typeof value !== 'boolean') return mobileError(400, 'invalid_request', 'Unknown setting.')
        const result = await deps.savePreference(user.id, key, value)
        return result.ok ? mobileJson({ key, value: result.value }) : failure(result.error)
      }
      if (typeof value !== 'string') return mobileError(400, 'invalid_request', 'Unknown setting.')
      const result = await deps.saveChoice(user.id, key, value)
      return result.ok ? mobileJson({ key, value }) : failure(result.error)
    },
  }
}
