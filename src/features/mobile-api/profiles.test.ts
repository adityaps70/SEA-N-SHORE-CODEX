import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { ProfileLearningCertificate } from '@/features/learning/certificate-repository'
import type { ProfileCredentialRecord, ProfileExperienceRecord, ProfilePortfolio } from '@/features/profiles/profile-portfolio-types'
import type { PublicProfile } from '@/features/profiles/types'
import { createMobileProfiles, toMobileProfile } from './profiles'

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
    expect(Object.keys(result.profile).sort()).toEqual([
      'avatarUrl', 'certificates', 'coverUrl', 'currentCompany', 'currentVessel', 'experience', 'fullName', 'headline', 'id',
      'isViewer', 'location', 'rank', 'sailingExperienceYears', 'skills', 'slug', 'summary', 'tradingAreas', 'vesselTypes',
    ])
    expect(result.profile).toMatchObject({ experience: [], certificates: [], skills: ['ECDIS'] })
  })
})
