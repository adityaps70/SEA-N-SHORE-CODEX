import { describe, expect, it, vi } from 'vitest'
import type { OnboardingSetup } from '@/features/profiles/queries'
import { createMobileOnboarding, onboardingFormData, type MobileOnboardingDependencies, type MobileOnboardingOptions } from './onboarding'

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const OPTIONS: MobileOnboardingOptions = {
  personas: [{ key: 'seafarer', label: 'Seafarer', picksRole: true }],
  intents: [{ key: 'find_jobs', label: 'Find jobs' }],
  departmentsByPersona: { seafarer: ['deck'] },
  departments: [{ key: 'deck', label: 'Deck', domain: 'sea', roles: [{ key: 'master', label: 'Master', other: false }] }],
  cadetStages: [],
  cadetCourses: [],
  countries: [{ code: 'IN', name: 'India' }],
  contactVisibilities: ['private', 'members', 'public'],
  otherRoleTextMax: 60,
}

function setup(overrides: Partial<OnboardingSetup> = {}): OnboardingSetup {
  return {
    fullName: 'A Member',
    slug: null,
    onboardingCompletedAt: null,
    initialValues: { contactVisibility: 'members' },
    profileId: USER.id,
    suggestedUsername: 'a-member',
    dgProfile: null,
    ...overrides,
  } as OnboardingSetup
}

function build(overrides: Partial<MobileOnboardingDependencies> = {}) {
  const deps: MobileOnboardingDependencies = {
    setupFor: vi.fn(async () => setup()),
    activate: vi.fn(async () => ({ ok: true as const })),
    checkUsername: vi.fn(async (_id: string, username: string) => ({ username, available: true, current: false })),
    changeUsername: vi.fn(async (_user: unknown, username: string) => ({ ok: true as const, username, changesLeft: 1 })),
    options: vi.fn(async () => OPTIONS),
    ...overrides,
  }
  return { deps, onboarding: createMobileOnboarding(deps) }
}

const post = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/profile', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('mobile onboarding', () => {
  it('returns the setup and the form choices for the bearer member', async () => {
    const { deps, onboarding } = build()
    const response = await onboarding.setup(USER)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(deps.setupFor).toHaveBeenCalledWith(USER)
    expect(await response.json()).toEqual({
      completed: false,
      fullName: 'A Member',
      suggestedUsername: 'a-member',
      initialValues: { contactVisibility: 'members' },
      options: OPTIONS,
    })
  })

  it('says completed for a member who already finished (the dg profile is never sent)', async () => {
    const { onboarding } = build({ setupFor: vi.fn(async () => setup({ onboardingCompletedAt: '2026-12-01T00:00:00Z', dgProfile: { id: 'x' } as never })) })
    const body = await (await onboarding.setup(USER)).json()
    expect(body.completed).toBe(true)
    expect(body).not.toHaveProperty('dgProfile')
    expect(body).not.toHaveProperty('profileId')
  })

  it('finishes onboarding with the website steps, the form fields as the website posts them', async () => {
    const { deps, onboarding } = build()
    const response = await onboarding.complete(USER, post({
      action: 'onboard',
      persona: 'seafarer',
      profileIntents: ['find_jobs', 'network'],
      fullName: 'A Member',
      slug: 'a-member',
      contactVisibility: 'members',
      roleDepartmentKey: 'deck',
      roleKey: 'master',
      acceptTerms: true,
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ completed: true })
    const [user, form] = vi.mocked(deps.activate).mock.calls[0]!
    expect(user).toBe(USER)
    expect(form.get('acceptTerms')).toBe('on')
    expect(form.get('profileIntents')).toBe('["find_jobs","network"]')
    expect(form.get('roleFields')).toBe('1')
    expect(form.get('roleKey')).toBe('master')
    expect(form.get('action')).toBeNull()
  })

  it('leaves the Terms box unticked unless the app sends true, and the role marker off without role fields', () => {
    const form = onboardingFormData({ action: 'onboard', fullName: 'A Member', acceptTerms: false })
    expect(form.get('acceptTerms')).toBeNull()
    expect(form.get('roleFields')).toBeNull()
  })

  it('returns the website field errors as 400 invalid_request with fields', async () => {
    const { onboarding } = build({ activate: vi.fn(async () => ({ ok: false as const, fieldErrors: { acceptTerms: ['Confirm you are 18 or older.'] } })) })
    const response = await onboarding.complete(USER, post({ action: 'onboard', fullName: 'A Member' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: { code: 'invalid_request', message: 'Confirm you are 18 or older.', fields: { acceptTerms: ['Confirm you are 18 or older.'] } } })
  })

  it('answers the safety filter as 403 content_blocked and other failures as 400, never 401', async () => {
    const blocked = build({ activate: vi.fn(async () => ({ ok: false as const, error: 'Blocked.', blocked: true })) })
    const one = await blocked.onboarding.complete(USER, post({ action: 'onboard' }))
    expect(one.status).toBe(403)
    expect((await one.json()).error.code).toBe('content_blocked')
    const failed = build({ activate: vi.fn(async () => ({ ok: false as const, error: 'We could not check the organization.' })) })
    const two = await failed.onboarding.complete(USER, post({ action: 'onboard' }))
    expect(two.status).toBe(400)
    expect((await two.json()).error).toEqual({ code: 'invalid_request', message: 'We could not check the organization.' })
  })

  it('refuses a member who already finished (409) and unknown or malformed fields (400) without saving', async () => {
    const done = build({ setupFor: vi.fn(async () => setup({ onboardingCompletedAt: '2026-12-01T00:00:00Z' })) })
    expect((await done.onboarding.complete(USER, post({ action: 'onboard' }))).status).toBe(409)
    expect(done.deps.activate).not.toHaveBeenCalled()
    const { deps, onboarding } = build()
    expect((await onboarding.complete(USER, post({ action: 'onboard', isAdmin: true }))).status).toBe(400)
    expect((await onboarding.complete(USER, post({ action: 'onboard', profileIntents: 'find_jobs' }))).status).toBe(400)
    expect((await onboarding.complete(USER, post({ action: 'onboard', fullName: 'x'.repeat(161) }))).status).toBe(400)
    expect(deps.activate).not.toHaveBeenCalled()
  })

  it('checks a username for the bearer member, with the website message when invalid', async () => {
    const { deps, onboarding } = build({
      checkUsername: vi.fn(async () => ({ username: 'ab', available: false as const, current: false as const, valid: false as const, message: 'Too short.' })),
    })
    const response = await onboarding.username(USER, new Request('https://seanshore.example/api/mobile/v1/profile/username?u=ab'))
    expect(response.status).toBe(200)
    expect(deps.checkUsername).toHaveBeenCalledWith(USER.id, 'ab')
    expect(await response.json()).toEqual({ username: 'ab', available: false, current: false, message: 'Too short.' })
    expect((await onboarding.username(USER, new Request('https://seanshore.example/api/mobile/v1/profile/username'))).status).toBe(400)
  })

  describe('changing the username after onboarding (owner, 22 Dec)', () => {
    it('answers { username, changesLeft } for the bearer member', async () => {
      const { deps, onboarding } = build()
      const response = await onboarding.changeUsername(USER, post({ action: 'username', username: 'new-name' }))
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ username: 'new-name', changesLeft: 1 })
      expect(deps.changeUsername).toHaveBeenCalledWith(USER, 'new-name')
    })

    it('refuses a body that is not exactly { action: "username", username }', async () => {
      const { deps, onboarding } = build()
      for (const body of [{ action: 'username' }, { action: 'username', username: 'a', extra: 1 }, { action: 'username', username: 'x'.repeat(81) }]) {
        expect((await onboarding.changeUsername(USER, post(body))).status).toBe(400)
      }
      expect(deps.changeUsername).not.toHaveBeenCalled()
    })

    it('maps the website’s refusals: 400 with fields.username, 403 content_blocked, 409 limit_reached and onboarding_required, never 401', async () => {
      const cases = [
        [{ ok: false, reason: 'invalid', message: 'Too short.' }, 400, 'invalid_request'],
        [{ ok: false, reason: 'reserved', message: 'This username isn’t allowed.' }, 400, 'invalid_request'],
        [{ ok: false, reason: 'taken', message: 'That username is already in use.' }, 400, 'invalid_request'],
        [{ ok: false, reason: 'blocked', message: 'Blocked.' }, 403, 'content_blocked'],
        [{ ok: false, reason: 'limit', message: 'You have used both username changes. Your username is now locked.' }, 409, 'limit_reached'],
        [{ ok: false, reason: 'unavailable', message: 'We could not load your profile. Please refresh and try again.' }, 409, 'onboarding_required'],
      ] as const
      for (const [outcome, status, code] of cases) {
        const { onboarding } = build({ changeUsername: vi.fn(async () => outcome) })
        const response = await onboarding.changeUsername(USER, post({ action: 'username', username: 'new-name' }))
        expect(response.status, outcome.reason).toBe(status)
        const body = await response.json()
        expect(body.error).toMatchObject({ code, message: outcome.message })
        if (status === 400) expect(body.error.fields).toEqual({ username: [outcome.message] })
      }
    })
  })
})
