/**
 * Company private training (owner, 29 Dec 2026): an organization publishes courses for its own staff only. Rules and
 * wording shared by the server and client components. No database access here.
 */

/** The consent that covers the company's own staff courses. Staff accept it once before they first open one. */
export const PRIVATE_TRAINING_CONSENT_VERSION = 'company-training-v2'

/** The consent that covers seat courses only (round D). Shown while private training is off for the organization. */
export const SEAT_COURSES_CONSENT_VERSION = 'company-training-v1'

export type CompanyTrainingConsentVersion = typeof SEAT_COURSES_CONSENT_VERSION | typeof PRIVATE_TRAINING_CONSENT_VERSION

export const COMPANY_TRAINING_CONSENT_VERSIONS: readonly CompanyTrainingConsentVersion[] = [SEAT_COURSES_CONSENT_VERSION, PRIVATE_TRAINING_CONSENT_VERSION]

/**
 * The consent an invitation shows and records (owner review of the release, 2 Jan 2027): v2 only while private training
 * is open for that organization (switched on, before its end date: privateTrainingOpenSql), otherwise v1, as before.
 */
export function consentVersionFor(privateTrainingOpen: boolean): CompanyTrainingConsentVersion {
  return privateTrainingOpen ? PRIVATE_TRAINING_CONSENT_VERSION : SEAT_COURSES_CONSENT_VERSION
}

export function isCompanyTrainingConsentVersion(value: unknown): value is CompanyTrainingConsentVersion {
  return typeof value === 'string' && (COMPANY_TRAINING_CONSENT_VERSIONS as readonly string[]).includes(value)
}

/** Consent versions that open staff-only courses (later versions are added here, never removed). */
export const STAFF_COURSE_CONSENT_VERSIONS = [PRIVATE_TRAINING_CONSENT_VERSION] as const

/**
 * Defaults for the two limits that have one. The staff limit, the video hours limit and the end date have none: a site
 * admin enters them when switching private training on (owner, 29 Dec 2026).
 */
export const PRIVATE_TRAINING_DEFAULTS = {
  activeCourseLimit: 40,
  dailyInviteLimit: 300,
} as const

/** The highest daily invitation limit an admin may set (owner: 300 normally, up to 500 for one organization). */
export const PRIVATE_TRAINING_MAX_DAILY_INVITES = 500

export const STAFF_ONLY_LABEL = 'Staff only'

export const STAFF_ONLY_HELP =
  'Only your staff on the Crew training list can find and open this course. It is not in the catalogue, search or your organization page. Staff-only courses are free for your staff.'

export type StaffOnlyRefusal =
  | 'private_training_off'
  | 'staff_only_not_organization'
  | 'staff_only_paid'
  | 'staff_only_outside_learners'
  | 'staff_only_outside_runners'
  | 'audience_in_review'

export function staffOnlyRefusalMessage(code: StaffOnlyRefusal, names: readonly string[] = []) {
  switch (code) {
    case 'staff_only_outside_runners':
      return `Only people on your organization's team can run a staff-only class. Remove ${names.length ? names.join(', ') : 'the outside trainers and class managers'} from this course's classes first, or add them to your team.`
    case 'private_training_off':
      return 'Private training is not switched on for your organization. Contact Sea N Shore to set it up.'
    case 'staff_only_not_organization':
      return 'Only an organization course can be staff only.'
    case 'staff_only_paid':
      return 'A staff-only course must be free. Set the price to free first.'
    case 'staff_only_outside_learners':
      return 'This course already has learners who are not on your staff list, so it cannot become staff only. Make a new course for your staff instead.'
    case 'audience_in_review':
      return 'This course is in review. Withdraw it from review to change who it is for, then send it again.'
  }
}

/** Video hours, as people read them: whole hours as "12", otherwise one decimal ("2.5"). */
export function formatVideoHours(seconds: number) {
  const hours = Math.max(0, seconds) / 3600
  const rounded = Math.round(hours * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

/** Refusal when a new video on a staff-only course would pass the organization's video hours limit (part 4). */
export function videoHoursLimitMessage(usedSeconds: number, limitHours: number) {
  return `Your organization has used ${formatVideoHours(usedSeconds)} of its ${limitHours} video hours for staff training. Remove old videos or ask Sea N Shore to raise the limit.`
}

/**
 * Thrown when a new video is added to a staff-only course whose organization has used its video hours (part 4).
 * Server actions show `userMessage` as it is. Videos already in a course are never refused.
 */
export class VideoHoursLimitError extends Error {
  readonly userMessage: string
  constructor(readonly usedSeconds: number, readonly limitHours: number) {
    super('private_training_video_hours')
    this.name = 'VideoHoursLimitError'
    this.userMessage = videoHoursLimitMessage(usedSeconds, limitHours)
  }
}

/**
 * Live classes in staff-only courses (owner, 29 Dec 2026): staff cannot choose a class themselves; the organization's
 * training managers add them to a batch from the staff list.
 */
export const STAFF_CLASS_WAITING = 'Your training manager will add you to a class.'

/** The roster's refusal when someone who is not eligible is added to a staff-only course. */
export const STAFF_ONLY_ROSTER_REFUSAL = 'Only people on your staff list who accepted the sharing terms can join this course.'

/** The most staff a training manager adds to a staff-only course in one go from the staff list. */
export const STAFF_PICKER_MAX = 100

/**
 * "Who is this course for?" (owner, 29 Dec 2026). Organizations with private training on answer it when they create a
 * course, with nothing pre-selected, and can't send a course for review without it. 'staff' is the "Staff only"
 * setting; 'everyone' is a normal course.
 */
export const COURSE_AUDIENCES = ['staff', 'everyone'] as const
export type CourseAudience = (typeof COURSE_AUDIENCES)[number]

export const COURSE_AUDIENCE_QUESTION = 'Who is this course for?'

export const COURSE_AUDIENCE_OPTIONS: ReadonlyArray<{ value: CourseAudience; label: string; help: string }> = [
  {
    value: 'staff',
    label: 'Only our staff',
    help: 'Only your staff on the Crew training list can find and open it. It is free for them and not in the catalogue or search.',
  },
  {
    value: 'everyone',
    label: 'Everyone on Sea N Shore',
    help: 'Once Sea N Shore approves it, anyone can find it in the catalogue and join it.',
  },
]

export function isCourseAudience(value: unknown): value is CourseAudience {
  return value === 'staff' || value === 'everyone'
}

/** The answer a course shows: the "Staff only" setting wins, then the stored answer; null when it was never asked. */
export function effectiveCourseAudience(input: { staffOnly: boolean; audience: string | null | undefined }): CourseAudience | null {
  if (input.staffOnly) return 'staff'
  return input.audience === 'everyone' ? 'everyone' : null
}

/** The line on Sea N Shore's review page. Personal courses and organizations without private training: "Not asked". */
export function courseAudienceReviewLabel(audience: CourseAudience | null) {
  if (audience === 'staff') return 'For: Only the organization’s staff'
  if (audience === 'everyone') return 'For: Everyone on Sea N Shore'
  return 'Not asked'
}

/** The small badge on a course in the Studio list. */
export function courseAudienceBadgeLabel(audience: CourseAudience | null) {
  if (audience === 'staff') return STAFF_ONLY_LABEL
  if (audience === 'everyone') return 'Everyone'
  return null
}

export const COURSE_AUDIENCE_REQUIRED_MESSAGE =
  'Choose who this course is for (“Only our staff” or “Everyone on Sea N Shore”) under “Who is this course for?” on the course page, then send it for review.'

export const PUBLIC_REVIEW_WAITING = 'Waiting for Sea N Shore’s review to become public'
