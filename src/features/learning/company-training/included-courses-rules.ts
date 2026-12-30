/**
 * Private training, our own public courses free for staff (owner, 30 Dec 2026). An organization on a private training
 * plan gets every public, published course of Sea N Shore's own organization free for its staff while the plan is
 * active, once a platform administrator switches it on for that organization. Its training managers give these
 * courses from the staff list as free seats: no payment, order, invoice or seller earning.
 *
 * Wording and refusals shared by the server and the client components. No database access here.
 */

/** The most staff a training manager gives one course to in one go (as for seats). */
export const INCLUDED_ASSIGN_MAX = 200

/**
 * The tidy-up sweep ends a free seat only once the reason has lasted this long (the plan ended or was switched off,
 * our courses stopped being included, or the person left the staff list), so a plan renewed a few days late, or a
 * switch turned off by mistake, does not undo every assignment. Access never waits for it: it is checked every time
 * a course is opened.
 */
export const INCLUDED_SWEEP_GRACE_DAYS = 7

export type IncludedRefusal =
  | 'included_off'
  | 'included_course_not_included'
  | 'included_learner_not_staff'
  | 'included_learner_is_course_team'
  | 'included_already_given'
  | 'included_enrollment_closed'
  | 'included_batch_required'
  | 'included_batch_unavailable'
  | 'included_seat_not_found'

export class IncludedCourseError extends Error {
  constructor(readonly code: IncludedRefusal) {
    super(code)
    this.name = 'IncludedCourseError'
  }
}

export function includedRefusalMessage(code: IncludedRefusal) {
  switch (code) {
    case 'included_off':
      return 'Sea N Shore’s courses are not included in your plan right now. Contact Sea N Shore to include them.'
    case 'included_course_not_included':
      return 'This course is not one of the Sea N Shore courses included in your plan.'
    case 'included_learner_not_staff':
      return 'This person is not on your staff list, or has not accepted the current sharing terms yet.'
    case 'included_learner_is_course_team':
      return 'This person is on the course team and already has access.'
    case 'included_already_given':
      return 'This person already has this course from your organization.'
    case 'included_enrollment_closed':
      return 'This person had this course before and their own access has ended. Their own enrolment is never changed, so it can’t be given from your plan. They can renew it themselves.'
    case 'included_batch_required':
      return 'This course runs in classes. Choose a class for the learner.'
    case 'included_batch_unavailable':
      return 'The chosen class can’t take this learner. Choose another class.'
    case 'included_seat_not_found':
      return 'We could not find this course for this person. Refresh the page and try again.'
  }
}

/** The training page section (Crew view). */
export const INCLUDED_SECTION_TITLE = 'Sea N Shore courses in your plan'
export const INCLUDED_SECTION_HELP =
  'Your private training plan includes Sea N Shore’s own public courses, free for your staff while the plan is active. Give a course to staff on your list who accepted the sharing terms. There is no payment, order or invoice.'
export const INCLUDED_NOTHING_TO_GIVE = 'Sea N Shore has no public courses to give right now.'
export const INCLUDED_NOBODY_ELIGIBLE =
  'Everyone on your staff list who accepted the sharing terms already has this course, or nobody has accepted yet.'

export function includedGivenMessage(input: { given: number; alreadyHad: number; refused: string[] }) {
  const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`
  const parts = [
    input.given ? `Given to ${people(input.given)}. They can open it now.` : null,
    input.alreadyHad ? `${people(input.alreadyHad)} already had the course. Their own access is unchanged; your report shows their progress from today.` : null,
    input.refused.length ? `${people(input.refused.length)} skipped: ${[...new Set(input.refused)].join(' ')}` : null,
  ].filter(Boolean)
  return parts.join(' ')
}

export function includedRemoveQuestion(courseTitle: string, name: string) {
  return `Remove ${courseTitle} from ${name}? If it is a paid course, they can no longer open it. Their progress and certificates stay.`
}

export const INCLUDED_REMOVED_MESSAGE = 'Removed. Their progress and certificates are kept.'

/** Admin › Organizations › (organization) › Private training. */
export const PLATFORM_COURSES_ADMIN_TITLE = 'Sea N Shore’s own organization'
export const PLATFORM_COURSES_ADMIN_HELP =
  'Organizations with private training and “Sea N Shore’s courses” included get this organization’s public, published courses free for their staff. Its staff-only courses, drafts and archived courses are never included.'
export const PLATFORM_COURSES_SET_QUESTION =
  'Make this Sea N Shore’s own organization? Its public, published courses become free for the staff of organizations that have Sea N Shore’s courses included. This replaces the organization set now.'
export const PLATFORM_COURSES_CLEAR_QUESTION =
  'Clear Sea N Shore’s own organization? Nothing is included for any organization until one is set again, and staff can no longer open the paid courses they were given.'
export const PLATFORM_COURSES_SET_MESSAGE = 'Saved. This organization’s public courses are the ones included.'
export const PLATFORM_COURSES_CLEARED_MESSAGE = 'Cleared. No courses are included for any organization.'

export function platformCoursesStatus(state: 'this' | 'other' | 'none') {
  if (state === 'this') return 'This organization'
  if (state === 'other') return 'Another organization'
  return 'Not set. Nothing is included.'
}

export const INCLUDED_SWITCH_LABEL = 'Sea N Shore’s courses'
export const INCLUDED_SWITCH_HELP =
  'Sea N Shore’s own public courses, free for this organization’s staff while its private training is on. Its training managers give them from the staff list.'
export const INCLUDED_SWITCH_OFF_QUESTION =
  'Stop including Sea N Shore’s courses? Staff can no longer open the paid ones they were given. Free courses stay open, and progress and certificates are kept.'
export const INCLUDED_SWITCHED_ON_MESSAGE = 'Sea N Shore’s courses are included for this organization’s staff while private training is on.'
export const INCLUDED_SWITCHED_OFF_MESSAGE =
  'Sea N Shore’s courses are no longer included. Staff can no longer open the paid ones; progress and certificates are kept.'
export const INCLUDED_NEEDS_OWN_ORGANIZATION = 'Nothing is included until Sea N Shore’s own organization is set.'
