import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { ProfileLearningCertificate } from '@/features/learning/certificate-repository'
import type { ProfileCredentialRecord, ProfileExperienceRecord, ProfilePortfolio } from '@/features/profiles/profile-portfolio-types'
import type { PublicProfile } from '@/features/profiles/types'
import type { NetworkProfile } from '@/features/network/types'
import type { ProfileOrganization } from '@/features/profiles/organization-link-repository'
import { readFileSync } from 'node:fs'
import { createMobileProfiles, isSeafarerProfile, toMobileProfile } from './profiles'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const MEMBER_ID = '00000000-0000-4000-8000-000000000002'

function profile(overrides: Partial<PublicProfile> = {}): PublicProfile {
  return {
    id: MEMBER_ID, slug: 'placeholder.member', profileType: 'seafarer', fullName: 'Placeholder Member',
    avatarPath: 'avatars/a.webp', avatarUrl: 'https://cdn.example/a.webp', coverPath: null, coverUrl: null,
    location: 'Mumbai', headline: 'Second Officer', summary: 'Ten years at sea.', rank: 'Second Officer',
    currentCompany: 'Placeholder Shipping', currentOrganization: null,
    currentVessel: null, sailingExperienceYears: 10, vesselTypes: ['bulk_carrier'], tradingAreas: ['asia'],
    shoreCareerPreference: false, availability: null, skills: ['ECDIS'],
    ...overrides,
  }
}

function experience(overrides: Partial<ProfileExperienceRecord> = {}): ProfileExperienceRecord {
  return {
    id: 'e1', profileId: MEMBER_ID, track: 'sea_service', title: 'Second Officer', organization: 'Placeholder Ship Management',
    vessel: 'MV Placeholder', vesselType: 'Bulk Carrier', location: 'Singapore', startedOn: '2023-02-01', endedOn: '2023-09-30',
    isCurrent: false, description: 'Navigation watch.\nECDIS.', cargoExperience: ['Coal'], engineExperience: ['MAN B&W'],
    tradingAreas: ['Asia'], sortOrder: 0,
    ...overrides,
  }
}

function credential(overrides: Partial<ProfileCredentialRecord> = {}): ProfileCredentialRecord {
  return {
    id: 'c1', profileId: MEMBER_ID, name: 'COC: Second Mate', issuer: 'DG Shipping', credentialNumber: 'COC-12345-PRIVATE',
    issuedOn: '2022-01-10', expiresOn: '2027-01-09', noExpiry: false, verificationState: 'self_reported', sortOrder: 0,
    ...overrides,
  }
}

function learningCertificate(overrides: Partial<ProfileLearningCertificate> = {}): ProfileLearningCertificate {
  return {
    certificateId: 'l1', courseTitle: 'ECDIS refresher', issuer: 'Placeholder Academy', number: 'SNS-0001-PRIVATE',
    issuedAt: '2026-11-02T10:15:00.000Z', expiresAt: null, verificationCode: 'VERIFY-CODE-PRIVATE', hidden: false,
    expired: false, selfIssued: false,
    ...overrides,
  }
}

function setup(options: { profile?: PublicProfile | null; portfolio?: ProfilePortfolio } = {}) {
  const queries = { getAwsPublicProfileBySlug: vi.fn(async () => (options.profile === undefined ? profile() : options.profile)) }
  const portfolioFor = vi.fn(async () => options.portfolio ?? {
    experiences: [experience({ id: 'e2', title: 'Chief Officer', isCurrent: true, endedOn: '2026-01-01', startedOn: '2025-03-01' }), experience()],
    credentials: [credential(), credential({ id: 'c2', name: 'GMDSS', issuer: '', verificationState: 'verified', noExpiry: true, expiresOn: '2030-01-01' })],
    learningCertificates: [learningCertificate(), learningCertificate({ certificateId: 'l2', courseTitle: 'Own course', selfIssued: true, expired: true, expiresAt: '2026-12-01T00:00:00.000Z' })],
  })
  const profiles = createMobileProfiles({
    profileQueriesFor: () => queries,
    portfolioFor,
    // Batch 3's relationship and counts have their own tests (profile-state.test.ts).
    relationshipFor: vi.fn(async () => ({ following: false, connection: { kind: 'none' as const, connectionId: null } })),
    networkSummary: vi.fn(async () => null),
  })
  return { profiles, queries, portfolioFor }
}

async function body<T>(response: Response) { return response.json() as Promise<T> }

function allKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(allKeys)
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => [key, ...allKeys(item)])
  return []
}

describe('GET /api/mobile/v1/profiles/:slug sections', () => {
  it('reads the portfolio with the website’s query only after the profile is found for this viewer', async () => {
    const { profiles, queries, portfolioFor } = setup()
    const response = await profiles.bySlug(viewer, 'placeholder.member')
    expect(response.status).toBe(200)
    expect(queries.getAwsPublicProfileBySlug).toHaveBeenCalledWith('placeholder.member')
    expect(portfolioFor).toHaveBeenCalledWith(MEMBER_ID)
  })

  it('does not read the portfolio of a profile the viewer may not see', async () => {
    const { profiles, portfolioFor } = setup({ profile: null })
    expect((await profiles.bySlug(viewer, 'someone')).status).toBe(404)
    expect(portfolioFor).not.toHaveBeenCalled()
  })

  it('answers Experience in the website’s order, with sea-service details only for sea service', async () => {
    const { profiles } = setup({
      portfolio: {
        experiences: [
          experience({ id: 'e2', title: 'Chief Officer', isCurrent: true, endedOn: '2026-01-01', startedOn: '2025-03-01' }),
          experience(),
          experience({ id: 'e3', track: 'training', title: 'ECDIS course', organization: 'Placeholder Academy', vessel: null, vesselType: 'Bulk Carrier', cargoExperience: ['Coal'], description: null }),
        ],
        credentials: [],
        learningCertificates: [],
      },
    })
    const result = await body<{ profile: { experience: unknown[] } }>(await profiles.bySlug(viewer, 'placeholder.member'))
    expect(result.profile.experience).toEqual([
      {
        type: 'sea_service', typeLabel: 'Sea service', title: 'Chief Officer', company: 'Placeholder Ship Management',
        vessel: 'MV Placeholder', location: 'Singapore', vesselType: 'Bulk Carrier', cargo: ['Coal'], engine: ['MAN B&W'], tradingAreas: ['Asia'],
        startDate: '2025-03-01', endDate: null, current: true, description: 'Navigation watch.\nECDIS.',
      },
      {
        type: 'sea_service', typeLabel: 'Sea service', title: 'Second Officer', company: 'Placeholder Ship Management',
        vessel: 'MV Placeholder', location: 'Singapore', vesselType: 'Bulk Carrier', cargo: ['Coal'], engine: ['MAN B&W'], tradingAreas: ['Asia'],
        startDate: '2023-02-01', endDate: '2023-09-30', current: false, description: 'Navigation watch.\nECDIS.',
      },
      {
        type: 'training', typeLabel: 'Training / education', title: 'ECDIS course', company: 'Placeholder Academy',
        vessel: null, location: 'Singapore', vesselType: null, cargo: [], engine: [], tradingAreas: [],
        startDate: '2023-02-01', endDate: '2023-09-30', current: false, description: null,
      },
    ])
  })

  it('answers Licences & Credentials: Sea N Shore certificates first, then credentials, with the website’s badges', async () => {
    const { profiles } = setup()
    const result = await body<{ profile: { certificates: unknown[] } }>(await profiles.bySlug(viewer, 'placeholder.member'))
    expect(result.profile.certificates).toEqual([
      { source: 'sea_n_shore', name: 'ECDIS refresher', issuer: 'Placeholder Academy', issuedAt: '2026-11-02', expiresAt: null, noExpiry: true, expired: false, verified: true, status: 'Verified by Sea N Shore' },
      { source: 'sea_n_shore', name: 'Own course', issuer: 'Placeholder Academy', issuedAt: '2026-11-02', expiresAt: '2026-12-01', noExpiry: false, expired: true, verified: false, status: 'Self-issued' },
      { source: 'credential', name: 'COC: Second Mate', issuer: 'DG Shipping', issuedAt: '2022-01-10', expiresAt: '2027-01-09', noExpiry: false, expired: false, verified: false, status: 'Self-reported' },
      { source: 'credential', name: 'GMDSS', issuer: null, issuedAt: '2022-01-10', expiresAt: null, noExpiry: true, expired: false, verified: true, status: 'Verified' },
    ])
  })

  it.each([
    ['pending', 'Verification pending'],
    ['rejected', 'Needs review'],
  ] as const)('shows a %s credential as the website does ("%s"), not as verified', (verificationState, status) => {
    const mobile = toMobileProfile(profile(), viewer.id, { experiences: [], credentials: [credential({ verificationState })], learningCertificates: [] })
    expect(mobile.certificates[0]).toMatchObject({ verified: false, status })
  })

  it('leaves out certificates the member hid, numbers, verification codes and ids', async () => {
    const { profiles } = setup({
      portfolio: { experiences: [experience()], credentials: [credential()], learningCertificates: [learningCertificate(), learningCertificate({ certificateId: 'l3', courseTitle: 'Hidden course', hidden: true })] },
    })
    const result = await body<{ profile: Record<string, unknown> }>(await profiles.bySlug(viewer, 'placeholder.member'))
    const text = JSON.stringify(result)
    expect(text).not.toMatch(/PRIVATE|Hidden course|"e1"|"c1"|"l1"/)
    expect(allKeys(result).filter((key) => /number|code|profileId|sortOrder|credentialNumber|contact|email|phone|hidden/i.test(key))).toEqual([])
  })

  it('keeps the existing fields, and empty sections when the member has none', async () => {
    const { profiles } = setup({ portfolio: { experiences: [], credentials: [], learningCertificates: [] } })
    const result = await body<{ profile: Record<string, unknown> }>(await profiles.bySlug(viewer, 'placeholder.member'))
    // Part B5 added availableFrom and openToShoreCareer, 25 Dec memberType and 28 Dec foundingMember; every other field is as before.
    expect(Object.keys(result.profile).sort()).toEqual([
      'availableFrom', 'avatarUrl', 'certificates', 'coverUrl', 'currentCompany', 'currentVessel', 'experience', 'foundingMember', 'fullName', 'headline', 'id',
      'isViewer', 'location', 'memberType', 'openToShoreCareer', 'rank', 'sailingExperienceYears', 'skills', 'slug', 'summary', 'tradingAreas', 'vesselTypes',
    ])
    expect(result.profile).toMatchObject({ experience: [], certificates: [], skills: ['ECDIS'] })
  })
})

describe('GET /api/mobile/v1/profiles/:slug: availability, Organizations and People similar to (part B5)', () => {
  const ORG = '00000000-0000-4000-8000-0000000000b1'
  const organization = (overrides: Partial<ProfileOrganization> = {}): ProfileOrganization => ({
    id: ORG, slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoUrl: `/api/public/company-logo/${ORG}`, verified: true,
    type: 'Ship manager', location: 'Mumbai', role: 'owner', relation: 'manages',
    ...overrides,
  })
  const person = (id: string): NetworkProfile => ({
    id, slug: `member-${id.slice(-1)}`, fullName: `Member ${id.slice(-1)}`, headline: null, rank: null, location: null, avatarUrl: null,
    relationship: { following: false, connection: { kind: 'none', connectionId: null } },
  } as unknown as NetworkProfile)

  type PartsBody = { profile: Record<string, unknown>; organizations: unknown[]; similarPeople: unknown[] }

  function withParts(options: { profile?: PublicProfile; organizations?: () => Promise<ProfileOrganization[]>; similar?: () => Promise<NetworkProfile[]> } = {}) {
    const organizationsFor = vi.fn(options.organizations ?? (async () => [
      organization(),
      organization({ id: 'o2', slug: 'unverified-lines', name: 'Unverified Lines', logoUrl: '/api/company-logo/o2', verified: false, role: 'member', relation: 'works_at' }),
    ]))
    const similarPeopleFor = vi.fn(options.similar ?? (async () => ['1', '2', '3', '4', '5', '6'].map((n) => person(`00000000-0000-4000-8000-00000000000${n}`))))
    const profiles = createMobileProfiles({
      profileQueriesFor: () => ({ getAwsPublicProfileBySlug: vi.fn(async () => options.profile ?? profile({ availableFrom: '2027-02-01', shoreCareerPreference: true })) }),
      relationshipFor: vi.fn(async () => ({ following: false, connection: { kind: 'none' as const, connectionId: null } })),
      networkSummary: vi.fn(async () => null),
      organizationsFor,
      similarPeopleFor,
      siteOrigin: () => 'https://seanshore.example',
    })
    return { profiles, organizationsFor, similarPeopleFor }
  }

  it('adds availability, the Organizations section and five similar people', async () => {
    const { profiles, organizationsFor, similarPeopleFor } = withParts()
    const result = await body<PartsBody>(await profiles.bySlug(viewer, 'placeholder.member'))
    expect(result.profile).toMatchObject({ availableFrom: '2027-02-01', openToShoreCareer: true })
    expect(result.organizations).toEqual([
      { slug: 'placeholder-shipping', name: 'Placeholder Shipping', logoUrl: `https://seanshore.example/api/public/company-logo/${ORG}`, verified: true, roleLabel: 'Owner', relation: 'manages' },
      // The signed-in logo route needs the website's cookie: the app shows the initials instead.
      { slug: 'unverified-lines', name: 'Unverified Lines', logoUrl: null, verified: false, roleLabel: 'Member / employee', relation: 'works_at' },
    ])
    expect(result.similarPeople).toHaveLength(5)
    expect(result.similarPeople[0]).toEqual({
      id: '00000000-0000-4000-8000-000000000001', slug: 'member-1', fullName: 'Member 1', headline: null, rank: null, location: null, avatarUrl: null,
      relationship: { following: false, connection: { kind: 'none', connectionId: null } }, since: null, reason: null, canMessage: null, foundingMember: false,
    })
    expect(organizationsFor).toHaveBeenCalledWith(MEMBER_ID)
    expect(similarPeopleFor).toHaveBeenCalledWith(viewer, MEMBER_ID)
  })

  it('has no similar people on the viewer’s own profile, and empty lists when they cannot be read', async () => {
    const own = withParts({ profile: profile({ id: viewer.id }) })
    const mine = await body<PartsBody>(await own.profiles.bySlug(viewer, 'placeholder.member'))
    expect(mine.similarPeople).toEqual([])
    expect(own.similarPeopleFor).not.toHaveBeenCalled()
    expect(mine.organizations).toHaveLength(2)

    const failing = withParts({ organizations: async () => { throw new Error('db') }, similar: async () => { throw new Error('db') } })
    const response = await failing.profiles.bySlug(viewer, 'placeholder.member')
    expect(response.status).toBe(200)
    expect(await body(response)).toMatchObject({ organizations: [], similarPeople: [] })
  })

  it('reads neither for a profile the viewer may not see (blocked, hidden, suspended: the website’s 404)', async () => {
    const organizationsFor = vi.fn(async () => [])
    const similarPeopleFor = vi.fn(async () => [])
    const profiles = createMobileProfiles({
      profileQueriesFor: () => ({ getAwsPublicProfileBySlug: vi.fn(async () => null) }),
      relationshipFor: vi.fn(),
      networkSummary: vi.fn(),
      organizationsFor,
      similarPeopleFor,
      siteOrigin: () => 'https://seanshore.example',
    })
    expect((await profiles.bySlug(viewer, 'blocked.member')).status).toBe(404)
    expect(organizationsFor).not.toHaveBeenCalled()
    expect(similarPeopleFor).not.toHaveBeenCalled()
  })
})

describe('GET /api/mobile/v1/profiles/:slug: the professional record only for Seafarer profiles (owner, 24 Dec)', () => {
  const RECORD = {
    rank: 'Marine Superintendent', currentVessel: 'MV Placeholder', sailingExperienceYears: 12, vesselTypes: ['bulk_carrier'],
    tradingAreas: ['asia'], availableFrom: '2027-02-01', shoreCareerPreference: true,
  } satisfies Partial<PublicProfile>
  const SENT = {
    rank: 'Marine Superintendent', currentVessel: 'MV Placeholder', sailingExperienceYears: 12, vesselTypes: ['bulk_carrier'],
    tradingAreas: ['asia'], availableFrom: '2027-02-01', openToShoreCareer: true,
  }
  const EMPTY = { rank: null, currentVessel: null, sailingExperienceYears: null, vesselTypes: [], tradingAreas: [], availableFrom: null, openToShoreCareer: false }
  const answer = async (member: PublicProfile) => {
    const { profiles } = setup({ profile: member, portfolio: { experiences: [], credentials: [], learningCertificates: [] } })
    return (await body<{ profile: Record<string, unknown> }>(await profiles.bySlug(viewer, member.slug))).profile
  }

  it('sends someone else’s non-Seafarer profile with the same keys, the professional record empty', async () => {
    const seafarerKeys = Object.keys(await answer(profile(RECORD))).sort()
    for (const member of [
      profile({ ...RECORD, profileType: 'maritime_professional' }),
      profile({ ...RECORD, profileType: 'seafarer', persona: 'shore_professional' }),
      profile({ ...RECORD, profileType: 'trainer', persona: null }),
    ]) {
      const result = await answer(member)
      expect(result).toMatchObject(EMPTY)
      expect(Object.keys(result).sort()).toEqual(seafarerKeys)
      // The rest of the profile is unchanged.
      expect(result).toMatchObject({ fullName: 'Placeholder Member', headline: 'Second Officer', summary: 'Ten years at sea.', skills: ['ECDIS'], isViewer: false })
    }
  })

  it('sends a Seafarer profile’s professional record unchanged', async () => {
    expect(await answer(profile(RECORD))).toMatchObject(SENT)
    expect(await answer(profile({ ...RECORD, profileType: 'maritime_professional', persona: 'seafarer' }))).toMatchObject(SENT)
  })

  it('always sends the viewer their own professional record', async () => {
    const own = await answer(profile({ ...RECORD, id: viewer.id, profileType: 'trainer', persona: null }))
    expect(own).toMatchObject({ ...SENT, isViewer: true })
  })

  it('follows the website’s Maritime Experience card rule', () => {
    const card = readFileSync('src/features/profiles/components/maritime-profile-card.tsx', 'utf8')
    expect(card).toContain("const isSeafarer = profile.persona === 'seafarer' || (!profile.persona && profile.profileType === 'seafarer')")
    expect(card).toContain('if (!isSeafarer) return null')
    expect(isSeafarerProfile({ persona: null, profileType: 'seafarer' })).toBe(true)
    expect(isSeafarerProfile({ persona: 'seafarer', profileType: 'company' })).toBe(true)
    expect(isSeafarerProfile({ persona: undefined, profileType: 'recruiter' })).toBe(false)
  })
})

describe('GET /api/mobile/v1/profiles/:slug: memberType, the label under the photo (25 Dec)', () => {
  it('sends the website header’s label: the profile type, else the older identity, else the type’s label', async () => {
    const cases: Array<[Partial<PublicProfile>, string]> = [
      [{ persona: 'shore_professional' }, 'Shore Professional'],
      [{ persona: 'seafarer', profileType: 'recruiter' }, 'Seafarer'],
      [{ persona: null, primaryIdentity: 'Marine Surveyor', profileType: 'service_provider' }, 'Marine Surveyor'],
      [{ persona: null, primaryIdentity: null, profileType: 'service_provider' }, 'Maritime Service Provider'],
      [{ persona: null, profileType: 'seafarer' }, 'Seafarer'],
    ]
    for (const [overrides, label] of cases) {
      const { profiles } = setup({ profile: profile(overrides) })
      const result = await body<{ profile: { memberType: string } }>(await profiles.bySlug(viewer, 'placeholder.member'))
      expect(result.profile.memberType).toBe(label)
    }
  })

  it('sends it to the profile’s owner too', async () => {
    const { profiles } = setup({ profile: profile({ id: viewer.id, persona: 'trainer_instructor' }) })
    const result = await body<{ profile: { memberType: string; isViewer: boolean } }>(await profiles.bySlug(viewer, 'placeholder.member'))
    expect(result.profile).toMatchObject({ isViewer: true, memberType: 'Trainer / Instructor' })
  })

  it('is never sent for a profile the viewer may not see (blocked, hidden, suspended: the website’s 404)', async () => {
    const { profiles } = setup({ profile: null })
    const response = await profiles.bySlug(viewer, 'placeholder.member')
    expect(response.status).toBe(404)
    expect(JSON.stringify(await response.json())).not.toContain('memberType')
  })

  it('uses the same function as the website’s profile header', () => {
    const header = readFileSync('src/features/profiles/components/profile-header.tsx', 'utf8')
    expect(header).toMatch(/const identityLabel = profileIdentityLabel\(profile\)/)
    expect(readFileSync('src/features/mobile-api/profiles.ts', 'utf8')).toMatch(/memberType: profileIdentityLabel\(profile\),/)
  })
})

describe('GET /api/mobile/v1/profiles/:slug: Founding Member badge (owner, 28 Dec 2026)', () => {
  const FOUNDER = '00000000-0000-4000-8000-0000000000f1'
  const SIMILAR_FOUNDER = '00000000-0000-4000-8000-000000000002'
  const person = (id: string): NetworkProfile => ({
    id, slug: `member-${id.slice(-1)}`, fullName: `Member ${id.slice(-1)}`, headline: null, rank: null, location: null, avatarUrl: null,
    relationship: { following: false, connection: { kind: 'none', connectionId: null } },
  } as unknown as NetworkProfile)

  function withBadges(foundingBadgesFor?: (ids: string[]) => Promise<Set<string>>) {
    return createMobileProfiles({
      profileQueriesFor: () => ({ getAwsPublicProfileBySlug: vi.fn(async () => profile({ id: FOUNDER })) }),
      relationshipFor: vi.fn(async () => ({ following: false, connection: { kind: 'none' as const, connectionId: null } })),
      networkSummary: vi.fn(async () => null),
      similarPeopleFor: vi.fn(async () => ['1', '2', '3'].map((n) => person(`00000000-0000-4000-8000-00000000000${n}`))),
      ...(foundingBadgesFor ? { foundingBadgesFor } : {}),
    })
  }

  it('marks the profile and the similar people who hold it, looked up together once', async () => {
    const lookup = vi.fn(async () => new Set([FOUNDER, SIMILAR_FOUNDER]))
    const result = await body<{ profile: { foundingMember: boolean }; similarPeople: Array<{ id: string; foundingMember: boolean }> }>(await withBadges(lookup).bySlug(viewer, 'placeholder.member'))
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledWith([FOUNDER, '00000000-0000-4000-8000-000000000001', SIMILAR_FOUNDER, '00000000-0000-4000-8000-000000000003'])
    expect(result.profile.foundingMember).toBe(true)
    expect(result.similarPeople.map((item) => [item.id, item.foundingMember])).toEqual([
      ['00000000-0000-4000-8000-000000000001', false],
      [SIMILAR_FOUNDER, true],
      ['00000000-0000-4000-8000-000000000003', false],
    ])
  })

  it('says false, and still answers, when nobody holds it, the lookup fails or is not wired', async () => {
    for (const profiles of [withBadges(async () => new Set()), withBadges(async () => { throw new Error('database unavailable') }), withBadges()]) {
      const response = await profiles.bySlug(viewer, 'placeholder.member')
      expect(response.status).toBe(200)
      const result = await body<{ profile: { foundingMember: boolean }; similarPeople: Array<{ foundingMember: boolean }> }>(response)
      expect(result.profile.foundingMember).toBe(false)
      expect(result.similarPeople.every((item) => item.foundingMember === false)).toBe(true)
    }
  })
})
