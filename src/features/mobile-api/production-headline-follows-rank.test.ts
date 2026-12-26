import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Owner 26 Dec: a headline set from the rank follows the rank, for the app too. Through the real POST /profile route
 * and production wiring (bearer sign-in, no cookie session): the website's section rules and the real profile save
 * service run; only the database is a one-member stand-in.
 */
type Row = {
  headline: string | null
  persona: string | null
  specialization: string | null
  role_key: string | null
  role_other_text: string | null
  occupation_text: string | null
  cadet_stage_key: string | null
  rank: string | null
}

const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {}
  const noCookie = vi.fn(async () => { throw new AwsAuthenticationRequiredError('no cookie session') })
  const database: { row: Row | null; statements: string[] } = { row: null, statements: [] }
  const client = {
    query: vi.fn(async (text: string, values: readonly unknown[] = []) => {
      database.statements.push(text)
      const row = database.row!
      if (/left join public\.maritime_profiles mp/.test(text)) return { rows: [{ ...row }] }
      if (/headline is not distinct from \$3/.test(text)) {
        if (row.headline === values[2]) row.headline = values[1] as string
        return { rows: [] }
      }
      if (/set role_department_key/.test(text)) {
        row.role_key = values[2] as string | null
        row.role_other_text = values[3] as string | null
        row.cadet_stage_key = values[4] as string | null
        row.occupation_text = values[8] as string | null
        return { rows: [] }
      }
      if (/insert into public\.maritime_profiles \(\s*user_id, rank,/.test(text) || /update public\.maritime_profiles set rank/.test(text)) {
        row.rank = values[1] as string | null
        return { rows: [] }
      }
      if (/set profile_type/.test(text)) {
        row.persona = values[2] as string
        return { rows: [{ id: values[0] }] }
      }
      if (/returning id/.test(text)) return { rows: [{ id: values[0] }] }
      return { rows: [] }
    }),
  }
  return {
    AwsAuthenticationRequiredError,
    noCookie,
    database,
    client,
    verifyMobileRequest: vi.fn(),
    getAwsOwnProfileFor: vi.fn(),
    profileQueriesFor: vi.fn(),
    getProfilePortfolio: vi.fn(),
  }
})

vi.mock('@/features/auth/aws-queries', () => ({
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
  requireAwsUser: mocks.noCookie,
  getAwsVerifiedUser: mocks.noCookie,
}))
vi.mock('@/features/mobile-api/production-auth', () => ({ verifyMobileRequest: mocks.verifyMobileRequest }))
vi.mock('@/features/auth/name-rules-server', () => import('@/features/auth/testing/name-rules-default'))
vi.mock('@/features/profiles/aws-queries', () => ({
  getAwsOwnProfileFor: mocks.getAwsOwnProfileFor,
  profileQueriesFor: mocks.profileQueriesFor,
  getAwsOwnProfile: mocks.noCookie,
  getAwsProfileCards: mocks.noCookie,
  getAwsPublicProfilesByIds: mocks.noCookie,
}))
vi.mock('@/features/profiles/profile-portfolio-repository', async (original) => ({
  ...(await original<typeof import('@/features/profiles/profile-portfolio-repository')>()),
  getProfilePortfolio: mocks.getProfilePortfolio,
}))
vi.mock('@/features/profiles/profile-portfolio-queries', () => ({
  getProfilePortfolioById: vi.fn(async () => ({ experiences: [], credentials: [], learningCertificates: [] })),
  getOwnProfilePortfolio: mocks.noCookie,
}))
vi.mock('@/features/roles/catalog-runtime', () => ({ ensureRoleCatalog: vi.fn(async () => undefined), addedRolesForPage: vi.fn(async () => []) }))
vi.mock('@/features/profiles/profile-network-stats', () => ({ getProfileNetworkSummary: vi.fn(async () => null) }))
vi.mock('@/features/moderation/repository', () => ({ moderationRepository: { flagContentAutomatically: vi.fn(async () => undefined) } }))
vi.mock('@/features/ranking/people-refresh', () => ({ refreshPeopleSuggestionsQuietly: vi.fn(async () => undefined) }))
vi.mock('@/lib/site-url', async (original) => ({
  ...(await original<typeof import('@/lib/site-url')>()),
  siteOrigin: () => 'https://seanshore.example',
}))
vi.mock('@/lib/db/client', () => ({
  query: vi.fn(async () => { throw new Error('no database outside the save in this test') }),
  withTransaction: vi.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(mocks.client)),
  setDatabaseWriteHook: vi.fn(),
  writesCachedTable: vi.fn(() => false),
  listenForNotifications: vi.fn(),
}))

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }
type Route = (request: Request, context?: unknown) => Promise<Response>
const post = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/profile', {
  method: 'POST',
  headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
const seafarer = {
  id: USER.id, slug: 'a-member', fullName: 'A Member', typedFullName: 'A Member', profileType: 'seafarer', persona: 'seafarer',
  identityRoot: 'professional', headline: 'Chief Officer', summary: 'Ten years at sea on tankers.', location: 'Mumbai',
  rank: 'Chief Officer', roleDepartmentKey: 'deck_officers', roleKey: 'chief_officer', currentCompany: null, currentOrganization: null,
  currentVessel: null, sailingExperienceYears: 10, vesselTypes: [], tradingAreas: [], shoreCareerPreference: false, availability: null,
  skills: [], avatarPath: null, avatarUrl: null, coverUrl: null, contactVisibility: 'members', onboardingCompletedAt: '2026-01-01',
  profileIntents: ['find_jobs'],
}
const seafarerRow = (headline: string): Row => ({
  headline, persona: 'seafarer', specialization: null, role_key: 'chief_officer', role_other_text: null, occupation_text: null,
  cadet_stage_key: null, rank: 'Chief Officer',
})

describe('app: a headline set from the rank follows the rank (POST /profile, production wiring)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.database.statements = []
    mocks.verifyMobileRequest.mockResolvedValue({ user: USER, sessionRevoked: false, tokenPresent: true })
    mocks.getAwsOwnProfileFor.mockResolvedValue(seafarer)
    mocks.getProfilePortfolio.mockResolvedValue({ experiences: [], credentials: [] })
  })

  it('professional with a new rank: the generated headline becomes the new rank, in the same transaction', async () => {
    mocks.database.row = seafarerRow('Chief Officer')
    const { POST } = await import('@/app/api/mobile/v1/profile/route') as unknown as { POST: Route }
    const response = await POST(post({ action: 'professional', roleDepartmentKey: 'deck_officers', roleKey: 'master' }))
    expect(response.status).toBe(200)
    expect(mocks.database.row).toMatchObject({ rank: 'Master / Captain', role_key: 'master', headline: 'Master / Captain' })
    const { withTransaction } = await import('@/lib/db/client')
    expect(withTransaction).toHaveBeenCalledTimes(1)
    expect(mocks.noCookie).not.toHaveBeenCalled()
  })

  it('professional with a new rank: a headline the member wrote stays', async () => {
    mocks.database.row = seafarerRow('Chief Officer | Tankers | DP')
    const { POST } = await import('@/app/api/mobile/v1/profile/route') as unknown as { POST: Route }
    const response = await POST(post({ action: 'professional', roleDepartmentKey: 'deck_officers', roleKey: 'master' }))
    expect(response.status).toBe(200)
    expect(mocks.database.row).toMatchObject({ rank: 'Master / Captain', headline: 'Chief Officer | Tankers | DP' })
    expect(mocks.database.statements.some((text) => /headline is not distinct from/.test(text))).toBe(false)
  })

  it('goals with “Remove … from next to my name”: a generated headline becomes the profile type; a written one stays', async () => {
    const enthusiast = { ...seafarer, persona: 'maritime_enthusiast', profileType: 'maritime_professional', roleDepartmentKey: null, roleKey: null, rank: 'Second Officer', profileIntents: ['network'] }
    mocks.getAwsOwnProfileFor.mockResolvedValue(enthusiast)
    const { POST } = await import('@/app/api/mobile/v1/profile/route') as unknown as { POST: Route }
    const body = { action: 'goals', persona: 'maritime_enthusiast', profileIntents: ['network'], clearRank: true }

    mocks.database.row = { ...seafarerRow('Second Officer'), persona: 'maritime_enthusiast', role_key: null, rank: 'Second Officer' }
    expect((await POST(post(body))).status).toBe(200)
    expect(mocks.database.row).toMatchObject({ rank: null, headline: 'Maritime Enthusiast' })

    mocks.database.row = { ...seafarerRow('Former Second Officer, now ashore'), persona: 'maritime_enthusiast', role_key: null, rank: 'Second Officer' }
    expect((await POST(post(body))).status).toBe(200)
    expect(mocks.database.row).toMatchObject({ rank: null, headline: 'Former Second Officer, now ashore' })
  })
})
