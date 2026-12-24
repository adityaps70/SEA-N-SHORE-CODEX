import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Batch 2: the app finishes onboarding with a bearer token and no website cookie session. The production wiring runs
 * the website's own activation steps (features/profiles/onboarding-activation.ts) for the member behind the token, so
 * every route here must work while the website's cookie read (requireAwsUser) throws.
 */
const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  return {
    AwsAuthenticationRequiredError,
    requireAwsUser: vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') }),
    getOnboardingProfile: vi.fn(),
    completeActivation: vi.fn(async () => undefined),
    checkUsername: vi.fn(),
    suggestUsername: vi.fn(async () => 'a-member'),
    recordTerms: vi.fn(async () => undefined),
    flag: vi.fn(async () => undefined),
    removeDg: vi.fn(async () => undefined),
    ensureRoleCatalog: vi.fn(async () => undefined),
    usernameState: vi.fn(),
    updateUsername: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.requireAwsUser,
  getAwsVerifiedUser: mocks.requireAwsUser,
}))
vi.mock('@/features/auth/name-rules-server', () => ({
  isTestRunAccount: vi.fn(async () => false),
  reservedWords: vi.fn(async () => []),
  reservedNameFieldErrors: vi.fn(async () => null),
}))
vi.mock('@/features/profiles/onboarding-repository', () => ({ getOnboardingProfileFromAurora: mocks.getOnboardingProfile }))
vi.mock('@/features/profiles/onboarding-service', () => ({ completeActivationWithAurora: mocks.completeActivation }))
vi.mock('@/features/profiles/username-availability', () => ({
  checkUsernameAvailabilityFromAurora: mocks.checkUsername,
  suggestAvailableUsernameFromAurora: mocks.suggestUsername,
}))
vi.mock('@/features/profiles/profile-document-service', () => ({
  getOwnDgProfileDocument: vi.fn(async () => null),
  removeDgProfileDocumentForProfile: mocks.removeDg,
}))
vi.mock('@/features/profiles/organization-link-repository', async (original) => ({
  ...(await original<typeof import('@/features/profiles/organization-link-repository')>()),
  organizationLinkRepository: {},
}))
vi.mock('@/features/profiles/organization-link-service', () => ({
  resolveCurrentOrganizationLink: vi.fn(async (data: unknown) => ({ ok: true, data, organizationId: null })),
}))
vi.mock('@/features/moderation/repository', () => ({ moderationRepository: { flagContentAutomatically: mocks.flag } }))
vi.mock('@/features/legal/terms-acceptance', async (original) => ({
  ...(await original<typeof import('@/features/legal/terms-acceptance')>()),
  termsAcceptanceRepository: { record: mocks.recordTerms },
}))
vi.mock('@/features/roles/catalog-runtime', () => ({ ensureRoleCatalog: mocks.ensureRoleCatalog }))
vi.mock('@/features/profiles/profile-inline-edit-service', async (original) => ({
  ...(await original<typeof import('@/features/profiles/profile-inline-edit-service')>()),
  getProfileUsernameStateWithAurora: mocks.usernameState,
  updateProfileUsernameWithAurora: mocks.updateUsername,
}))
vi.mock('@/lib/db/client', () => ({ query: vi.fn(async () => { throw new Error('no database in this test') }) }))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
const post = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/profile', {
  method: 'POST',
  headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('production app onboarding (bearer sign-in, no cookie session)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getOnboardingProfile.mockResolvedValue({ fullName: 'A Member', slug: null, onboardingCompletedAt: null, initialValues: {} })
    mocks.checkUsername.mockResolvedValue({ username: 'a-member', available: true, current: false })
  })

  it('returns the onboarding setup and choices for the bearer member', async () => {
    const { mobileOnboarding } = await import('./production-onboarding')
    const response = await mobileOnboarding.setup(USER)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({ completed: false, fullName: 'A Member', suggestedUsername: 'a-member' })
    expect(body.options.personas.map((persona: { key: string }) => persona.key)).toContain('seafarer')
    expect(body.options.departments.length).toBeGreaterThan(0)
    expect(mocks.getOnboardingProfile).toHaveBeenCalledWith(USER.id)
    expect(mocks.suggestUsername).toHaveBeenCalledWith(USER.id, { fullName: 'A Member', email: USER.email })
    expect(mocks.ensureRoleCatalog).toHaveBeenCalled()
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('finishes onboarding for the bearer member and records the Terms acceptance as from the app', async () => {
    const { mobileOnboarding } = await import('./production-onboarding')
    const response = await mobileOnboarding.complete(USER, post({
      action: 'onboard',
      persona: 'maritime_enthusiast',
      profileIntents: ['network'],
      fullName: 'A Member',
      slug: 'a-member',
      contactVisibility: 'members',
      acceptTerms: true,
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ completed: true })
    expect(mocks.completeActivation).toHaveBeenCalledWith(USER.id, expect.objectContaining({ fullName: 'A Member', slug: 'a-member', persona: 'maritime_enthusiast' }), expect.objectContaining({ usernameAutoGenerated: false }))
    expect(mocks.recordTerms).toHaveBeenCalledWith(USER.id, 'app')
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('refuses an unticked Terms box with the website message (400, not 401) and saves nothing', async () => {
    const { mobileOnboarding } = await import('./production-onboarding')
    const response = await mobileOnboarding.complete(USER, post({ action: 'onboard', persona: 'other', profileIntents: ['network'], fullName: 'A Member', slug: 'a-member' }))
    expect(response.status).toBe(400)
    const body = await response.json()
    expect(body.error.code).toBe('invalid_request')
    expect(Object.keys(body.error.fields)).toContain('acceptTerms')
    expect(mocks.completeActivation).not.toHaveBeenCalled()
    expect(mocks.recordTerms).not.toHaveBeenCalled()
  })

  it('checks a username for the bearer member', async () => {
    const { mobileOnboarding } = await import('./production-onboarding')
    const response = await mobileOnboarding.username(USER, new Request('https://seanshore.example/api/mobile/v1/profile/username?u=a-member'))
    expect(response.status).toBe(200)
    expect(mocks.checkUsername).toHaveBeenCalledWith(USER.id, 'a-member')
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })

  it('changes the username for the bearer member with the website’s rules, never reading the cookie session', async () => {
    mocks.usernameState.mockResolvedValue({ username: 'a-member', changesLeft: 2, autoGenerated: false })
    mocks.updateUsername.mockImplementation(async (_id: string, username: string) => ({ username, changesLeft: 1, autoGenerated: false }))
    const { mobileOnboarding } = await import('./production-onboarding')
    const response = await mobileOnboarding.changeUsername(USER, post({ action: 'username', username: 'Chief-Officer' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ username: 'chief-officer', changesLeft: 1 })
    expect(mocks.usernameState).toHaveBeenCalledWith(USER.id)
    expect(mocks.updateUsername).toHaveBeenCalledWith(USER.id, 'chief-officer')
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()

    mocks.usernameState.mockResolvedValue({ username: 'chief-officer', changesLeft: 0, autoGenerated: false })
    const locked = await mobileOnboarding.changeUsername(USER, post({ action: 'username', username: 'another-name' }))
    expect(locked.status).toBe(409)
    expect((await locked.json()).error).toMatchObject({ code: 'limit_reached', message: 'You have used both username changes. Your username is now locked.' })
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
  })
})
