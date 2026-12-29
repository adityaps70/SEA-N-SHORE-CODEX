/**
 * Company private training (owner, 29 Dec 2026): an organization publishes courses for its own staff only. Rules and
 * wording shared by the server and client components. No database access here.
 */

/** The consent that covers the company's own staff courses. Staff accept it once before they first open one. */
export const PRIVATE_TRAINING_CONSENT_VERSION = 'company-training-v2'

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

export function staffOnlyRefusalMessage(code: StaffOnlyRefusal) {
  switch (code) {
    case 'private_training_off':
      return 'Private training is not switched on for your organization. Contact Sea N Shore to set it up.'
    case 'staff_only_not_organization':
      return 'Only an organization course can be staff only.'
    case 'staff_only_paid':
      return 'A staff-only course must be free. Set the price to free first.'
    case 'staff_only_outside_learners':
      return 'This course already has learners who are not on your staff list, so it cannot become staff only. Make a new course for your staff instead.'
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
