/**
 * Company private training (owner, 29 Dec 2026): an organization publishes courses for its own staff only. Rules and
 * wording shared by the server and client components. No database access here.
 */

/** The consent that covers the company's own staff courses. Staff accept it once before they first open one. */
export const PRIVATE_TRAINING_CONSENT_VERSION = 'company-training-v2'

/** Consent versions that open staff-only courses (later versions are added here, never removed). */
export const STAFF_COURSE_CONSENT_VERSIONS = [PRIVATE_TRAINING_CONSENT_VERSION] as const

/** Defaults for a new organization; a site admin sets the real limits per organization. */
export const PRIVATE_TRAINING_DEFAULTS = {
  staffLimit: 100,
  videoHoursLimit: 25,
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
  | 'staff_only_batches'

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
    case 'staff_only_batches':
      return 'For now, only a self-paced course can be staff only.'
  }
}
