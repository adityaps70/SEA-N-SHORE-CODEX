import type { HeadOfficeAddress } from '@/features/organizations/head-office'
import type { JobDiscoveryMode } from './catalog'
import type { Persona } from '@/features/profiles/persona'

export const JOB_APPLICATION_STATUSES = [
  'applied',
  'under_review',
  'shortlisted',
  'interview',
  'selected',
  'rejected',
  'withdrawn',
] as const

export type JobApplicationStatus = (typeof JOB_APPLICATION_STATUSES)[number]

/** Applicant-facing wording. Employers see HIRING_APPLICATION_STATUS_LABELS (application-status.ts). */
export const JOB_APPLICATION_STATUS_LABELS: Record<JobApplicationStatus, string> = {
  applied: 'Applied',
  under_review: 'Under review',
  shortlisted: 'Shortlisted',
  interview: 'Interview',
  selected: 'Selected',
  rejected: 'Not selected',
  withdrawn: 'Withdrawn',
}

export type JobDomain = 'sea' | 'shore'
export type JobSalaryPeriod = 'day' | 'month' | 'year'
export type JobSort = 'recommended' | 'best' | 'recent' | 'joining' | 'salary'

export type JobSearchFilters = {
  query: string
  mode: JobDiscoveryMode
  /** Round 12: a taxonomy department key. */
  department?: string | null
  /** Taxonomy rank / role keys (old saved alerts may still hold label text). */
  ranks: string[]
  vesselTypes: string[]
  minExperienceYears: number | null
  joiningWithinDays: number | null
  salaryMin: number | null
  salaryMax: number | null
  regions: string[]
  certificates: string[]
  verifiedOnly: boolean
  urgentOnly: boolean
  easyApplyOnly: boolean
  postedWithinDays: number | null
  /** Internal (job alerts): only jobs posted after this instant (ISO), on the caller's clock. */
  postedSince?: string | null
  sort: JobSort
}

export type JobCredential = {
  name: string
  expiresAt: string | null
  verified: boolean
  /** Round G: the certificate type code (stored, or matched from the name). */
  code?: string | null
}

/** Round G (G3): one profile experience, for sea time in rank or on a vessel type. */
export type JobCandidateExperience = {
  track: string
  rankCode: string | null
  vesselTypeCode: string | null
  startedOn: string | null
  endedOn: string | null
}

export type JobCandidateProfile = {
  /** Round 12: profile type and structured rank keys (see features/roles/taxonomy). */
  persona?: Persona | null
  profileType?: string | null
  roleKey?: string | null
  roleOtherText?: string | null
  cadetStageKey?: string | null
  targetRoleKey?: string | null
  headline?: string | null
  occupationText?: string | null
  /** Titles of shore-role and other experience, compared with shore job titles. */
  experienceTitles?: string[]
  /** The old free-text rank, used when no key is saved yet. */
  rank: string | null
  sailingExperienceYears: number | null
  vesselTypes: string[]
  tradingAreas: string[]
  availability: string | null
  certificates: JobCredential[]
  visas: string[]
  shoreCareerPreference: boolean
  skills: string[]
  /** Round G (G3): matching v2 inputs (all optional, so round-12 callers keep working). */
  location?: string | null
  availableFrom?: string | null
  vesselTypeCodes?: string[]
  experiences?: JobCandidateExperience[]
}

export type JobMatchBand = 'low' | 'partial' | 'good' | 'strong'

/** Profile data a job asks for that the member has not added yet (round 12 apply gate). */
export type JobProfileGapKey = 'rank' | 'target_role' | 'role' | 'certificates' | 'sea_time' | 'vessel_types' | 'availability'
export type JobProfileGap = { key: JobProfileGapKey; label: string }

/** Round H (H7): one "Check before applying" item: what the job requires and what the profile has. */
export type JobMatchCheck = {
  key: 'rank' | 'experience' | 'vessel' | 'certificate' | 'availability'
  label: string
  required: string
  yours: string
}

export type JobMatchResult = {
  /** 0..100 over the criteria the job specifies, or null when nothing is comparable. */
  score: number | null
  band?: JobMatchBand | null
  reasons: string[]
  missingRequirements: string[]
  warnings: string[]
  /** A quiet line shown instead of a %, e.g. "Sea-going role. Your profile type is Maritime Enthusiast." */
  notice?: string | null
  /** A sea-going job and a profile type that is not matched for sea jobs (only Seafarer and Student / Cadet are). */
  seaJobForOtherProfileType?: boolean
  /** Data the job asks for that the profile is missing. */
  profileGaps?: JobProfileGap[]
  /** Round G (G3): matching v2. Bands only (no %), and hard requirements decide eligibility. */
  version?: 1 | 2
  eligible?: boolean
  /** "Not eligible: needs COC: Chief Mate". */
  ineligibleReason?: string | null
  /** How many criteria the job specifies. */
  criteria?: number
  /** Points per criterion, for ?rankdebug=1. */
  parts?: Record<string, number>
  /** Round H (H7): missingRequirements and warnings explained, for "Check before applying". */
  checks?: JobMatchCheck[]
}

export type JobListing = {
  id: string
  title: string
  companyName: string
  companyId: string | null
  companySlug: string | null
  companyLogoPath?: string | null
  /** First office location on the organization page, when the job is posted by an organization. */
  companyLocation?: string | null
  /**
   * SEO round 1 (2b): the organization's head office address and its country (ISO code; the head office's own country,
   * else the country Sea N Shore set for the organization). Only used in the JobPosting structured data.
   */
  companyAddress?: HeadOfficeAddress | null
  companyType?: string | null
  companyVerified: boolean
  recruiterVerified: boolean
  location: string | null
  summary: string
  description: string
  requirements: string | null
  applyUntil: string | null
  createdAt: string
  publishedAt: string | null
  domain: JobDomain
  department: string | null
  rank: string | null
  /** Round 12: taxonomy department and accepted rank / role keys; empty for jobs from before. */
  departmentKey?: string | null
  acceptedRoleKeys?: string[]
  roleOtherText?: string | null
  /** Minimum match needed to apply, 0 = off. */
  minMatchToApply?: number
  vesselTypes: string[]
  experienceMinYears: number | null
  experienceMaxYears: number | null
  joiningFrom: string | null
  joiningUntil: string | null
  salaryMin: number | null
  salaryMax: number | null
  salaryCurrency: string | null
  salaryPeriod: JobSalaryPeriod | null
  regions: string[]
  certificateRequirements: string[]
  visaRequirements: string[]
  urgent: boolean
  easyApply: boolean
  /**
   * Round G (G3): taxonomy codes and every listed certificate and visa (required or preferred).
   * Visas are information only (Hotfix P5): never searched, scored or checked for eligibility.
   */
  vesselTypeCodes?: string[]
  certificateList?: Array<{ name: string; code: string | null; required: boolean }>
  visaList?: Array<{ name: string; required: boolean }>
}

export type JobApplicationEvent = {
  id: string
  status: JobApplicationStatus
  note: string | null
  createdAt: string
}

/** Where the job behind an application stands, as the applicant should see it. */
export type JobApplicationJobState = 'open' | 'closed' | 'removed'

export type JobApplication = {
  id: string
  status: JobApplicationStatus
  appliedAt: string
  updatedAt: string
  coverNote?: string | null
  events?: JobApplicationEvent[]
  job: Pick<JobListing, 'id' | 'title' | 'companyName' | 'location'> & {
    state?: JobApplicationJobState
    companyId?: string | null
    companyLogoPath?: string | null
    /** The member who posted the job, for "Message recruiter". */
    recruiterProfileId?: string | null
  }
}

export type JobAlert = {
  id: string
  name: string
  filters: JobSearchFilters
  frequency: 'instant' | 'daily' | 'weekly'
  enabled: boolean
  createdAt: string
}
