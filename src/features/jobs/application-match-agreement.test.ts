import { describe, expect, it, vi } from 'vitest'
import { scoreJobV2 } from '@/features/ranking/job-scorer'
import { memberJobMatches } from '@/features/ranking/job-match'
import { createHiringRepository } from './hiring-repository'
import { scoreJobMatch } from './matching'
import { createJobsQueries } from './queries'
import { createJobsRepository } from './repository'
import type { JobCandidateProfile, JobListing } from './types'

/**
 * Bug fix (Dec): the recruiter's view of an application and the applicant's own job page showed different
 * matches ("Good match, Bulk Carrier experience matches, missing COC Second Officer" against "50% Partial
 * match, vessel type none on your profile"). Synthetic data only: one applicant and one job, as the database
 * would return them to each side.
 */

const TODAY = new Date('2026-12-15T00:00:00.000Z')
const APPLICANT_ID = '00000000-0000-4000-8000-0000000000a1'
const RECRUITER_ID = '00000000-0000-4000-8000-0000000000b2'
const JOB_ID = '00000000-0000-4000-8000-0000000000c3'
const APPLICATION_ID = '00000000-0000-4000-8000-0000000000d4'

/** A Second Officer whose vessel types live only in the sea-service history, holding the COC under another word order. */
const candidate = {
  persona: 'seafarer',
  role_key: 'second_officer',
  role_other_text: null,
  cadet_stage_key: null,
  target_role_key: null,
  headline: 'Second Officer',
  occupation_text: null,
  experience_titles: [] as string[],
  rank: 'Second Officer',
  sailing_experience_years: '6',
  vessel_types: [] as string[],
  trading_areas: [] as string[],
  availability: null,
  shore_career_preference: false,
  skills: [] as string[],
  // The stored code is the SQL taxonomy lookup's, which knows neither word order: null.
  credentials: [{ name: 'Second Officer COC', expires_at: '2030-06-30', verified: true, code: null }],
  visas: [] as string[],
  location: 'Example City, Example Country',
  available_from: null,
  vessel_type_codes: [] as string[],
  experiences: [
    { track: 'sea_service', rank_code: 'second_officer', vessel_type_code: 'bulk_carrier', started_on: '2019-01-01', ended_on: '2024-06-30' },
  ],
}

/** A Second Officer job on bulk carriers requiring "COC Second Officer" (no taxonomy code stored for that text). */
const job = {
  id: JOB_ID,
  title: 'Second Officer, Bulk Carrier',
  company_name: 'Example Shipping',
  company_id: '00000000-0000-4000-8000-0000000000e5',
  company_slug: 'example-shipping',
  company_logo_path: null,
  company_location: null,
  company_verified: true,
  recruiter_verified: true,
  location: 'Worldwide',
  summary: 'Opening',
  description: 'Watchkeeping on a bulk carrier',
  requirements: null,
  apply_until: null,
  created_at: '2026-12-01T00:00:00.000Z',
  published_at: '2026-12-01T00:00:00.000Z',
  job_domain: 'sea',
  department: 'Deck',
  rank: 'Second Officer',
  department_key: 'deck_officers',
  accepted_role_keys: ['second_officer'],
  role_other_text: null,
  min_match_to_apply: 0,
  vessel_types: ['Bulk Carrier'],
  vessel_type_codes: ['bulk_carrier'],
  experience_min_years: null,
  experience_max_years: null,
  joining_from: null,
  joining_until: null,
  salary_min: null,
  salary_max: null,
  salary_currency: null,
  salary_period: null,
  sailing_regions: [] as string[],
  urgent: false,
  easy_apply: true,
  certificate_requirements: ['COC Second Officer'],
  visa_requirements: [] as string[],
  certificate_list: [{ name: 'COC Second Officer', code: null, required: true }],
  visa_list: [] as Array<{ name: string; required: boolean }>,
}

/** The same applicant and job as the recruiter's applicant query returns them (hiring-repository APPLICANT_SELECT). */
const applicantRow = {
  application_id: APPLICATION_ID,
  application_status: 'applied',
  applied_at: '2026-12-02T00:00:00.000Z',
  updated_at: '2026-12-02T00:00:00.000Z',
  cover_note: null,
  cv_storage_path: null,
  cv_file_name: null,
  cv_mime_type: null,
  cv_size_bytes: null,
  candidate_id: APPLICANT_ID,
  candidate_slug: 'example-member',
  candidate_account_status: 'active',
  candidate_name: 'Example Member',
  avatar_path: null,
  candidate_location: candidate.location,
  headline: candidate.headline,
  candidate_rank: candidate.rank,
  candidate_persona: candidate.persona,
  candidate_role_key: candidate.role_key,
  candidate_role_other_text: null,
  candidate_cadet_stage_key: null,
  candidate_target_role_key: null,
  candidate_occupation_text: null,
  candidate_experience_titles: candidate.experience_titles,
  sailing_experience_years: candidate.sailing_experience_years,
  candidate_vessel_types: candidate.vessel_types,
  trading_areas: candidate.trading_areas,
  availability: null,
  shore_career_preference: false,
  skills: candidate.skills,
  credentials: candidate.credentials,
  visas: candidate.visas,
  location: candidate.location,
  available_from: null,
  vessel_type_codes: candidate.vessel_type_codes,
  experiences: candidate.experiences,
  job_id: job.id,
  job_title: job.title,
  job_status: 'published',
  company_name: job.company_name,
  company_id: job.company_id,
  company_slug: job.company_slug,
  company_logo_path: null,
  company_location: null,
  company_verified: true,
  recruiter_verified: true,
  job_location: job.location,
  job_summary: job.summary,
  job_description: job.description,
  job_requirements: null,
  apply_until: null,
  job_created_at: job.created_at,
  job_published_at: job.published_at,
  job_domain: job.job_domain,
  department: job.department,
  job_rank: job.rank,
  job_department_key: job.department_key,
  job_accepted_role_keys: job.accepted_role_keys,
  job_role_other_text: null,
  job_min_match_to_apply: job.min_match_to_apply,
  job_vessel_types: job.vessel_types,
  experience_min_years: null,
  experience_max_years: null,
  joining_from: null,
  joining_until: null,
  salary_min: null,
  salary_max: null,
  salary_currency: null,
  salary_period: null,
  sailing_regions: job.sailing_regions,
  urgent: false,
  easy_apply: true,
  certificate_requirements: job.certificate_requirements,
  visa_requirements: job.visa_requirements,
  job_vessel_type_codes: job.vessel_type_codes,
  job_certificate_list: job.certificate_list,
  job_visa_list: job.visa_list,
  events: [],
  recruiter_notes: [],
}

/** What the applicant sees on the job page, through the real jobs repository mappers. */
async function applicantView(applicantV2: boolean) {
  const jobsRepository = createJobsRepository({
    query: async (text) => (text.includes('from public.profiles p') ? [candidate] : [job]) as never,
  })
  const queries = createJobsQueries({
    requireUser: async () => ({ id: APPLICANT_ID }) as never,
    repository: {
      getPublishedJob: jobsRepository.getPublishedJob,
      getCandidateProfile: jobsRepository.getCandidateProfile,
      hasApplied: async () => true,
      isJobSaved: async () => false,
    } as never,
    ranking: { isEnabled: async (_area, profileId) => profileId === APPLICANT_ID && applicantV2 },
  })
  const state = await queries.getJobDetailState(JOB_ID)
  return state.match
}

/** What the recruiter sees on the applicant list and the applicant review. */
async function recruiterViews(matchingFor: (applicantIds: readonly string[]) => Promise<ReadonlyMap<string, 'v1' | 'v2'>>) {
  const repository = createHiringRepository({ query: async () => [applicantRow] })
  const [listed] = await repository.listApplicants(RECRUITER_ID, JOB_ID, undefined, { matching: matchingFor })
  const review = await repository.getApplicationReview(RECRUITER_ID, APPLICATION_ID, { matching: matchingFor })
  return { listed: listed!.match, review: review!.match }
}

/** The scores depend on today's date only through expiry, which is years away; compare without the clock. */
function comparable(match: unknown) {
  return JSON.parse(JSON.stringify(match))
}

describe('the recruiter and the applicant see one match for an application', () => {
  it('reads the vessel type from the sea-service history and the COC in either word order, in both matchers', () => {
    const listing = {
      id: JOB_ID, title: job.title, domain: 'sea', departmentKey: 'deck_officers', acceptedRoleKeys: ['second_officer'], rank: 'Second Officer',
      vesselTypes: ['Bulk Carrier'], vesselTypeCodes: ['bulk_carrier'], experienceMinYears: null, regions: [], joiningFrom: null, joiningUntil: null,
      certificateRequirements: ['COC Second Officer'], certificateList: [{ name: 'COC Second Officer', code: null, required: true }],
      visaRequirements: [], location: 'Worldwide', requirements: null, minMatchToApply: 0,
    } as unknown as JobListing
    const profile: JobCandidateProfile = {
      persona: 'seafarer', roleKey: 'second_officer', rank: 'Second Officer', sailingExperienceYears: 6, vesselTypes: [], tradingAreas: [],
      availability: null, certificates: [{ name: 'Second Officer COC', expiresAt: '2030-06-30', verified: true, code: null }], visas: [],
      shoreCareerPreference: false, skills: [], vesselTypeCodes: [],
      experiences: [{ track: 'sea_service', rankCode: 'second_officer', vesselTypeCode: 'bulk_carrier', startedOn: '2019-01-01', endedOn: '2024-06-30' }],
    }

    const v1 = scoreJobMatch(listing, profile, TODAY)
    const v2 = scoreJobV2(listing, profile, TODAY)
    for (const match of [v1, v2]) {
      expect(match.missingRequirements).toEqual([])
      expect(match.reasons.some((reason) => reason.startsWith('Bulk Carrier') && reason.endsWith('experience matches'))).toBe(true)
      expect(match.checks ?? []).toEqual([])
    }
    // Before the fix the round-12 match scored 50 (rank only: vessel and COC missing): now every criterion is met.
    expect(v1.score).toBe(100)
    expect(v2.eligible).toBe(true)
  })

  it('recruiter on matching v2, applicant on round 12 (the reported case): the recruiter sees the applicant’s own match', async () => {
    const applicant = await applicantView(false)
    // The recruiter's own switch would say v2; the applicant's says v1.
    const matchingFor = vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, id === APPLICANT_ID ? 'v1' as const : 'v2' as const])))
    const recruiter = await recruiterViews(matchingFor)

    expect(matchingFor).toHaveBeenCalledWith([APPLICANT_ID])
    expect(comparable(recruiter.listed)).toEqual(comparable(applicant))
    expect(comparable(recruiter.review)).toEqual(comparable(applicant))
    expect(applicant?.missingRequirements).not.toContain('COC Second Officer')
    expect(applicant?.missingRequirements).not.toContain('Bulk Carrier')
  })

  it('both sides on matching v2: the recruiter also sees the apply-gate eligibility the applicant sees', async () => {
    const applicant = await applicantView(true)
    const recruiter = await recruiterViews(async (ids) => new Map(ids.map((id) => [id, 'v2' as const])))

    expect(applicant).toMatchObject({ version: 2, eligible: true })
    expect(comparable(recruiter.listed)).toEqual(comparable(applicant))
    expect(comparable(recruiter.review)).toEqual(comparable(applicant))
    expect(applicant?.missingRequirements).toEqual([])
    expect(applicant?.reasons).toContain('Bulk Carrier experience matches')
  })

  it('both sides on round 12 agree too', async () => {
    const applicant = await applicantView(false)
    const recruiter = await recruiterViews(async (ids) => new Map(ids.map((id) => [id, 'v1' as const])))
    expect(comparable(recruiter.listed)).toEqual(comparable(applicant))
    expect(comparable(recruiter.review)).toEqual(comparable(applicant))
    expect(applicant?.score).toBe(100)
  })

  it('a failed switch lookup for the applicant falls back to round 12 on the recruiter side, as it does for the applicant', async () => {
    const applicant = await applicantView(false)
    const recruiter = await recruiterViews(async () => { throw new Error('switch read failed') })
    expect(comparable(recruiter.listed)).toEqual(comparable(applicant))
  })

  it('memberJobMatches is the job page’s match: v2 with the gate, or round 12 for both shown and gate', () => {
    const profile = { persona: 'seafarer', roleKey: 'second_officer', rank: null, sailingExperienceYears: null, vesselTypes: [], tradingAreas: [], availability: null, certificates: [], visas: [], shoreCareerPreference: false, skills: [] } as JobCandidateProfile
    const seaJob = { id: 'j', title: 'Second Officer', domain: 'sea', departmentKey: 'deck_officers', acceptedRoleKeys: ['second_officer'], vesselTypes: [], certificateRequirements: [], visaRequirements: [], regions: [], experienceMinYears: null, joiningFrom: null, joiningUntil: null, minMatchToApply: 0 } as unknown as JobListing
    const v1 = memberJobMatches(seaJob, profile, false, TODAY)
    expect(v1.match).toBe(v1.gateMatch)
    const v2 = memberJobMatches(seaJob, profile, true, TODAY)
    expect(v2.match).toMatchObject({ version: 2 })
    expect(v2.gateMatch.version).toBeUndefined()
  })
})
