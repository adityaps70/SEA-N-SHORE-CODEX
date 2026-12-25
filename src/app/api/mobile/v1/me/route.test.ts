import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyMobileRequest: vi.fn(),
  getAwsOwnProfileFor: vi.fn(),
  getProfilePortfolio: vi.fn(async () => ({ experiences: [], credentials: [] })),
}))

vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/profiles/aws-queries', () => ({ getAwsOwnProfileFor: mocks.getAwsOwnProfileFor }))
vi.mock('@/features/profiles/profile-portfolio-repository', () => ({ getProfilePortfolio: mocks.getProfilePortfolio }))
vi.mock('@/features/auth/aws-queries', () => ({ AwsAuthenticationRequiredError: class extends Error {} }))

const USER = { id: 'profile-1', cognitoSub: 'sub-1', email: 'member@example.com' }

async function get(authorization?: string) {
  const routePath = './route'
  const { GET } = await import(routePath) as { GET: (request: Request, params: unknown) => Promise<Response> }
  const headers = authorization ? { authorization } : undefined
  return GET(new Request('https://seanshore.net/api/mobile/v1/me', { headers }), undefined)
}

describe('GET /api/mobile/v1/me', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('returns the member and only the listed profile fields', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.getAwsOwnProfileFor.mockResolvedValue({
      id: 'profile-1', slug: 'asha.rao', fullName: 'Asha Rao', headline: 'Second Officer', persona: 'seafarer',
      rank: 'second_officer', location: 'Mumbai', avatarUrl: 'https://cdn.example/a.webp', coverUrl: null,
      avatarPath: 'profiles/profile-1/avatar.webp', contactVisibility: 'members', onboardingCompletedAt: '2026-01-01',
      currentCompany: 'Placeholder Shipping', currentCompanyId: '00000000-0000-4000-8000-0000000000c1',
      summary: 'private-ish detail not needed by the header', skills: [], sailingExperienceYears: null,
    })

    const response = await get('Bearer a.b.c')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      user: { id: 'profile-1', email: 'member@example.com' },
      onboardingRequired: false,
      profile: {
        id: 'profile-1', slug: 'asha.rao', fullName: 'Asha Rao', headline: 'Second Officer', persona: 'seafarer',
        rank: 'second_officer', location: 'Mumbai', avatarUrl: 'https://cdn.example/a.webp', coverUrl: null,
        currentOrganization: 'Placeholder Shipping',
      },
      // Part B5 adds the website's profile completion; every field above is unchanged for older builds.
      completion: { percent: 60, hint: 'Add your skills to stand out to recruiters' },
    })
    expect(mocks.getAwsOwnProfileFor).toHaveBeenCalledWith(USER)
    expect(mocks.getProfilePortfolio).toHaveBeenCalledWith(USER.id)
  })

  it('counts experience and certificates as the website does, and hides nothing at 100% (the app hides the banner)', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.getAwsOwnProfileFor.mockResolvedValue({
      id: 'profile-1', slug: 'asha.rao', fullName: 'Asha Rao', headline: 'Second Officer', persona: 'seafarer', profileType: 'seafarer',
      rank: 'Second Officer', location: 'Mumbai', summary: 'Tankers.', skills: ['ECDIS'], currentCompany: 'Placeholder Shipping',
      sailingExperienceYears: 6, contactVisibility: 'members', onboardingCompletedAt: '2026-01-01',
    })
    mocks.getProfilePortfolio.mockResolvedValueOnce({ experiences: [{ id: 'e' }], credentials: [{ id: 'c' }] } as never)
    expect((await (await get('Bearer a.b.c')).json()).completion).toEqual({ percent: 100, hint: null })

    // As the website's header: a seafarer's completion needs the portfolio, so it is left out when that read fails.
    mocks.getProfilePortfolio.mockRejectedValueOnce(new Error('db'))
    expect((await (await get('Bearer a.b.c')).json()).completion).toBeNull()
  })

  it('tells the app to run onboarding when the member has no profile yet', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.getAwsOwnProfileFor.mockResolvedValue(null)

    const payload = await (await get('Bearer a.b.c')).json()
    expect(payload).toMatchObject({ onboardingRequired: true, profile: null, completion: null })
    expect(mocks.getProfilePortfolio).not.toHaveBeenCalled()
  })

  it('is refused without a bearer token', async () => {
    mocks.verifyMobileRequest.mockResolvedValue({ user: null, sessionRevoked: false, tokenPresent: false })

    const response = await get()
    expect(response.status).toBe(401)
    expect(mocks.getAwsOwnProfileFor).not.toHaveBeenCalled()
  })
})
