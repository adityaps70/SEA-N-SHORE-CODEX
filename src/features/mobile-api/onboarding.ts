import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { CountryOption } from '@/features/countries/catalog'
import type { ActivationOutcome } from '@/features/profiles/onboarding-activation'
import type { OnboardingSetup } from '@/features/profiles/queries'
import type { UsernameAvailability } from '@/features/profiles/username-availability'
import type { UsernameChangeOutcome } from '@/features/profiles/username-change'
import { ROLE_FIELDS_MARKER, PROFILE_ROLE_FIELD_NAMES } from '@/features/roles/profile-role-input'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1, batch 2): finishing onboarding in the app, with the website's own onboarding code
 * (features/profiles/onboarding-activation.ts, the steps behind the website's /onboarding form). A member who signed
 * up in the app no longer has to finish their profile on the website.
 *
 * GET  /onboarding                       → { completed, fullName, suggestedUsername, initialValues, options }
 * POST /profile { action: 'onboard', … } → 200 { completed: true }
 * GET  /profile/username?u=<name>        → { username, available, current, message? }
 * POST /profile { action: 'username', username } → 200 { username, changesLeft }
 *
 * The finishing step goes through POST /profile, the app's exact text path for profile text (the edge firewall's
 * exemption covers it once batch 2's firewall change is applied), with every field in the JSON body:
 *   persona, profileIntents (array), fullName, slug, usernameSuggestion, location, countryOfResidence, nationality,
 *   currentCompany, currentCompanyId, headline, specialization, institutionName, familyRelationship,
 *   contactVisibility, acceptTerms (true), and the role fields (roleDepartmentKey, roleKey, roleOtherText,
 *   cadetStageKey, cadetCourseKey, targetDepartmentKey, targetRoleKey, occupationText).
 * The website's rules apply unchanged: a username that is invalid or taken is replaced with a generated one (the
 * member can change it later), the 18+ / Terms tick-box is required, reserved words and the safety filter are
 * checked, and the Terms acceptance is recorded with source 'app'.
 *
 * Errors: 400 invalid_request with `fields` (the website's words per field), 403 content_blocked (the safety filter),
 * 409 conflict (onboarding is already finished). Never 401 for these: the app signs out on 401.
 *
 * Changing the username after onboarding (owner, 22 Dec) also goes through POST /profile, with the website's rules
 * and words (features/profiles/username-change.ts): at most two changes, a change away from a generated username is
 * free. 400 invalid_request with `fields.username` for an invalid, reserved or taken username; 403 content_blocked;
 * 409 limit_reached once both changes are used; 409 onboarding_required while the profile is not set up.
 */

export type MobileOnboardingOptions = {
  personas: Array<{ key: string; label: string; picksRole: boolean }>
  intents: Array<{ key: string; label: string }>
  /** Departments each persona may pick from (empty: the persona types an occupation instead). */
  departmentsByPersona: Record<string, string[]>
  departments: Array<{ key: string; label: string; domain: string; roles: Array<{ key: string; label: string; other: boolean }> }>
  cadetStages: Array<{ key: string; label: string }>
  cadetCourses: Array<{ key: string; label: string }>
  countries: CountryOption[]
  contactVisibilities: Array<'private' | 'members' | 'public'>
  otherRoleTextMax: number
}

export type MobileOnboardingDependencies = {
  setupFor: (user: AwsVerifiedUser) => Promise<OnboardingSetup>
  activate: (user: AwsVerifiedUser, formData: FormData) => Promise<ActivationOutcome>
  checkUsername: (profileId: string, username: string) => Promise<UsernameAvailability>
  changeUsername: (user: AwsVerifiedUser, username: string) => Promise<UsernameChangeOutcome>
  /** The form's choices, with the live rank list (added ranks included). */
  options: () => Promise<MobileOnboardingOptions>
}

const text = (max: number) => z.string().max(max)
const roleFields = Object.fromEntries(PROFILE_ROLE_FIELD_NAMES.map((name) => [name, text(120).optional()])) as Record<(typeof PROFILE_ROLE_FIELD_NAMES)[number], z.ZodOptional<z.ZodString>>

/** What the app may send: the website's onboarding form fields, as JSON. Unknown fields are refused. */
const onboardBody = z.object({
  action: z.literal('onboard'),
  persona: text(64).optional(),
  profileIntents: z.array(text(64)).max(20).optional(),
  fullName: text(160).optional(),
  slug: text(80).optional(),
  usernameSuggestion: text(80).optional(),
  location: text(120).optional(),
  countryOfResidence: text(2).optional(),
  nationality: text(2).optional(),
  currentCompany: text(160).optional(),
  currentCompanyId: text(64).optional(),
  headline: text(160).optional(),
  specialization: text(500).optional(),
  institutionName: text(160).optional(),
  familyRelationship: text(80).optional(),
  contactVisibility: text(16).optional(),
  acceptTerms: z.boolean().optional(),
  ...roleFields,
}).strict()

export type MobileOnboardBody = z.infer<typeof onboardBody>

const usernameBody = z.object({ action: z.literal('username'), username: z.string().max(80) }).strict()

/** The JSON body as the website's form would have posted it (strings; a ticked box is 'on'). */
export function onboardingFormData(body: MobileOnboardBody): FormData {
  const form = new FormData()
  let hasRoleField = false
  for (const [key, value] of Object.entries(body)) {
    if (key === 'action' || value === undefined) continue
    if (key === 'acceptTerms') {
      if (value === true) form.set('acceptTerms', 'on')
      continue
    }
    if (key === 'profileIntents') {
      form.set('profileIntents', JSON.stringify(value))
      continue
    }
    if ((PROFILE_ROLE_FIELD_NAMES as readonly string[]).includes(key)) hasRoleField = true
    form.set(key, String(value))
  }
  // The website's role picker marks that it was on the form; without the marker the role fields are ignored.
  if (hasRoleField) form.set(ROLE_FIELDS_MARKER, '1')
  return form
}

function fieldFailure(fields: Record<string, string[]>) {
  const message = Object.values(fields).flat()[0] ?? 'Check the highlighted fields.'
  return mobileJson({ error: { code: 'invalid_request', message, fields } }, { status: 400 })
}

export function createMobileOnboarding(deps: MobileOnboardingDependencies) {
  return {
    /** GET /api/mobile/v1/onboarding */
    async setup(user: AwsVerifiedUser) {
      const [setup, options] = await Promise.all([deps.setupFor(user), deps.options()])
      return mobileJson({
        completed: Boolean(setup.onboardingCompletedAt),
        fullName: setup.fullName,
        suggestedUsername: setup.suggestedUsername,
        initialValues: setup.initialValues ?? {},
        options,
      })
    },

    /** POST /api/mobile/v1/profile { action: 'onboard', … } (dispatched by the /profile route). */
    async complete(user: AwsVerifiedUser, request: Request) {
      const read = await readMobileJsonBody(request)
      if (!read.ok) return read.response
      const parsed = onboardBody.safeParse(read.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Check your answers and try again.')

      const setup = await deps.setupFor(user)
      if (setup.onboardingCompletedAt) return mobileError(409, 'conflict', 'Your profile is already set up.')

      const outcome = await deps.activate(user, onboardingFormData(parsed.data))
      if (outcome.ok) return mobileJson({ completed: true })
      if (outcome.fieldErrors && Object.keys(outcome.fieldErrors).length) return fieldFailure(outcome.fieldErrors)
      const message = outcome.error ?? 'We could not save your profile. Please try again.'
      // The safety filter's refusal keeps its own code, as for posts and messages.
      if (outcome.blocked) return mobileError(403, 'content_blocked', message)
      return mobileError(400, 'invalid_request', message)
    },

    /** POST /api/mobile/v1/profile { action: 'username', username } (dispatched by the /profile route). */
    async changeUsername(user: AwsVerifiedUser, request: Request) {
      const read = await readMobileJsonBody(request)
      if (!read.ok) return read.response
      const parsed = usernameBody.safeParse(read.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Choose a valid username.')

      const outcome = await deps.changeUsername(user, parsed.data.username)
      if (outcome.ok) return mobileJson({ username: outcome.username, changesLeft: outcome.changesLeft })
      switch (outcome.reason) {
        case 'invalid':
        case 'reserved':
        case 'taken':
          return fieldFailure({ username: [outcome.message] })
        case 'blocked':
          return mobileError(403, 'content_blocked', outcome.message)
        case 'limit':
          return mobileError(409, 'limit_reached', outcome.message)
        case 'unavailable':
          return mobileError(409, 'onboarding_required', outcome.message)
      }
    },

    /** GET /api/mobile/v1/profile/username?u=<name>: the website's live username check. */
    async username(user: AwsVerifiedUser, request: Request) {
      const raw = new URL(request.url).searchParams.get('u')
      if (raw === null || raw.length > 80) return mobileError(400, 'invalid_request', 'Choose a valid username.')
      const result = await deps.checkUsername(user.id, raw)
      return mobileJson({
        username: result.username,
        available: result.available,
        current: result.current,
        ...('message' in result ? { message: result.message } : {}),
      })
    },
  }
}
