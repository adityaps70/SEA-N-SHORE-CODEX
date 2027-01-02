import { planVisibleSql } from '@/features/billing/plan-visibility'
import { STAFF_COURSE_CONSENT_VERSIONS } from '@/features/learning/company-training/private-training-rules'

export function publishedCourseVisibilitySql(
  courseAlias = 'course',
  mentorAlias = 'mentor',
  applicationAlias = 'application',
  companyAlias = 'company',
) {
  return `${courseAlias}.status = 'published'
    and (
      (
        ${courseAlias}.company_id is null
        and ${mentorAlias}.status = 'active'
        and ${applicationAlias}.status = 'approved'
      )
      or (
        ${courseAlias}.company_id is not null
        and ${companyAlias}.is_verified = true
      )
    )`
}

export function coursePublisherNameSql(
  courseAlias = 'course',
  applicationAlias = 'application',
  companyAlias = 'company',
) {
  return `case
    when ${courseAlias}.company_id is null then ${applicationAlias}.applicant_name
    else ${companyAlias}.name
  end`
}

/**
 * Existing learners (active or completed enrollment) keep their course when it is
 * archived (off the catalogue, closed to new learners), when it is removed from
 * Sea N Shore because its owner deleted their account (removed_at), and when the
 * owner's plan ends (plan visibility is not checked here). An enrolment that a free
 * seat from an organization's private training plan created opens a paid course only
 * while that seat is open (includedEnrollmentAccessSql).
 */
export function learnerCourseAccessSql(
  courseAlias = 'course',
  mentorAlias = 'mentor',
  applicationAlias = 'application',
  companyAlias = 'company',
  enrollmentAlias = 'enrollment',
) {
  return `(((${publishedCourseVisibilitySql(courseAlias, mentorAlias, applicationAlias, companyAlias)})
    or ${courseAlias}.status = 'archived'
    or ${courseAlias}.removed_at is not null)
    and ${staffCourseAccessSql(courseAlias, `${enrollmentAlias}.learner_id`)}
    and ${includedEnrollmentAccessSql(enrollmentAlias)})`
}

/**
 * A live course, not a draft revision of one. Draft revisions (revision_of_course_id set)
 * are private working copies of a published course; they never appear as courses of their own.
 */
export function liveCourseSql(courseAlias = 'course') {
  return `${courseAlias}.revision_of_course_id is null`
}

/**
 * Listed, enrollable and for sale: published by an active publisher, not removed, and
 * the owner's Creator Pro / Organization Pro has not ended (billing/plan-visibility).
 */
export function courseOpenToNewLearnersSql(
  courseAlias = 'course',
  mentorAlias = 'mentor',
  applicationAlias = 'application',
  companyAlias = 'company',
) {
  return `((${publishedCourseVisibilitySql(courseAlias, mentorAlias, applicationAlias, companyAlias)})
    and ${courseAlias}.removed_at is null
    and ${courseAlias}.staff_only = false
    and ${planVisibleSql('course', courseAlias)})`
}

/**
 * Listed: open to new learners and discoverable, so shown in course lists, search, recommendations, guides and the
 * sitemap. A course that is open but not discoverable still opens by its link.
 */
export function courseListedSql(
  courseAlias = 'course',
  mentorAlias = 'mentor',
  applicationAlias = 'application',
  companyAlias = 'company',
) {
  return `${courseOpenToNewLearnersSql(courseAlias, mentorAlias, applicationAlias, companyAlias)}
    and ${courseAlias}.is_discoverable = true`
}

/**
 * The joins the visibility rules above read: the course's mentor, that mentor's approved application and the
 * publishing company. Left joins, so a course row is never dropped by the join itself.
 */
export function coursePublisherJoinsSql(
  courseAlias = 'course',
  mentorAlias = 'mentor',
  applicationAlias = 'application',
  companyAlias = 'company',
) {
  return `left join public.learning_mentors ${mentorAlias} on ${mentorAlias}.id = ${courseAlias}.mentor_id
    left join public.learning_mentor_applications ${applicationAlias}
      on ${applicationAlias}.user_id = ${mentorAlias}.user_id and ${applicationAlias}.status = 'approved'
    left join public.companies ${companyAlias} on ${companyAlias}.id = ${courseAlias}.company_id`
}

/**
 * Company private training (owner, 29 Dec 2026): is private training switched on for this organization? A site admin
 * switches it on, optionally until an end date. It is sold separately from Organization Pro, so it follows only this
 * switch, a verified organization and the organization not being closed.
 */
export function privateTrainingOpenSql(companyIdExpression: string) {
  return `exists (
    select 1 from public.company_private_training private_training
    join public.companies private_company on private_company.id = private_training.company_id
    where private_training.company_id = ${companyIdExpression}
      and private_training.enabled
      and (private_training.ends_at is null or private_training.ends_at > now())
      and private_company.is_verified = true
      and private_company.closed_at is null
  )`
}

/**
 * A staff-only course opens only for its organization's staff: a member on its Crew training list who has accepted
 * the private-training consent (v2) at least once, while private training is on. Staff who stopped sharing keep access
 * (owner, 29 Dec: the company sees "Not sharing"); removing someone from the staff list ends it. Other courses: always
 * true. Their enrolment, progress and certificates are never touched; only access follows this rule.
 *
 * The course team always opens it (to check their own course, as with team access today): the organization's approved
 * owners, administrators and learning managers, and Sea N Shore administrators.
 */
export function staffCourseAccessSql(courseAlias: string, profileExpression: string) {
  const versions = STAFF_COURSE_CONSENT_VERSIONS.map((version) => `'${version}'`).join(', ')
  return `(not ${courseAlias}.staff_only or (
    exists (
      select 1 from public.company_training_learners staff_access
      where staff_access.company_id = ${courseAlias}.company_id
        and staff_access.profile_id = ${profileExpression}
        and staff_access.status in ('active', 'withdrawn')
        and staff_access.consent_version in (${versions})
    )
    and ${privateTrainingOpenSql(`${courseAlias}.company_id`)}
  ) or exists (
    select 1 from public.company_members staff_course_manager
    where staff_course_manager.company_id = ${courseAlias}.company_id
      and staff_course_manager.user_id = ${profileExpression}
      and staff_course_manager.approved_at is not null
      and staff_course_manager.role::text in ('owner', 'administrator', 'lms_manager')
  ) or exists (
    select 1 from public.user_roles staff_course_platform_admin
    where staff_course_platform_admin.user_id = ${profileExpression}
      and staff_course_platform_admin.role::text = 'administrator'
  ))`
}

/**
 * Private training, our own public courses free for staff (owner, 30 Dec 2026). The site setting that names "our own"
 * organization: only a platform administrator sets or clears it (logged). Empty, unreadable or missing: nothing is
 * included anywhere.
 */
export const PLATFORM_COURSES_SETTING_KEY = 'platform_courses_company'

const UUID_PATTERN_SQL = `'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`

/** The id of "our own" organization from the site setting, or null (a scalar subquery). */
export function platformCoursesCompanyIdSql() {
  return `(select case when platform_setting.value->>'companyId' ~ ${UUID_PATTERN_SQL}
      then (platform_setting.value->>'companyId')::uuid end
    from public.site_settings platform_setting
    where platform_setting.key = '${PLATFORM_COURSES_SETTING_KEY}')`
}

/**
 * Is our own courses' free access open for this organization right now? Its private training is open (switched on,
 * before its end date, verified, not closed), its "include our courses" switch is on, and "our own" organization is
 * set. `companyIdExpression` is the organization's id.
 */
export function includedCoursesOpenSql(companyIdExpression: string) {
  return `(exists (
      select 1 from public.company_private_training included_switch
      where included_switch.company_id = ${companyIdExpression}
        and included_switch.includes_platform_courses
    )
    and ${privateTrainingOpenSql(companyIdExpression)}
    and ${platformCoursesCompanyIdSql()} is not null)`
}

/**
 * A free seat that opens this course for this person right now (rule 2, owner 30 Dec 2026), checked every time the
 * course is opened, never left to the daily sweep: the seat is still assigned; the course's organization is still
 * "our own"; the assigning organization's private training is open with our courses included; and the person is still
 * on that organization's staff list under the current consent (stopping sharing keeps access, as for staff-only
 * courses; being removed from the list ends it). Archived courses stay open to people already given them (rule 5); a
 * course that became paid stays open to them too (rule 4): neither is checked here.
 */
export function includedSeatOpenSql(courseIdExpression: string, profileExpression: string) {
  const versions = STAFF_COURSE_CONSENT_VERSIONS.map((version) => `'${version}'`).join(', ')
  return `exists (
    select 1
    from public.company_training_included_seats included_seat
    inner join public.learning_courses included_course on included_course.id = included_seat.course_id
    where included_seat.course_id = ${courseIdExpression}
      and included_seat.learner_id = ${profileExpression}
      and included_seat.status = 'assigned'
      and included_course.company_id = ${platformCoursesCompanyIdSql()}
      and ${includedCoursesOpenSql('included_seat.company_id')}
      and exists (
        select 1 from public.company_training_learners included_staff
        where included_staff.company_id = included_seat.company_id
          and included_staff.profile_id = included_seat.learner_id
          and included_staff.status in ('active', 'withdrawn')
          and included_staff.consent_version in (${versions})
      )
  )`
}

/**
 * An enrolment created by a free seat (company_included_seat_id set) opens a PAID course only while a free seat for
 * this person and course is open (includedSeatOpenSql). A free course stays open as for any member. Every other
 * enrolment (bought, free, a company's paid seat, team access) is untouched (rule 3). Progress and certificates are
 * never touched. `enrollmentAlias` is a public.learning_enrollments row.
 */
export function includedEnrollmentAccessSql(enrollmentAlias = 'enrollment') {
  return `(${enrollmentAlias}.company_included_seat_id is null or exists (
    select 1 from public.learning_courses included_access_course
    where included_access_course.id = ${enrollmentAlias}.course_id
      and (
        not (included_access_course.access_type = 'paid' and included_access_course.price_minor > 0)
        or ${includedSeatOpenSql('included_access_course.id', `${enrollmentAlias}.learner_id`)}
      )
  ))`
}

/**
 * Change A (owner, 30 Dec 2026): a person's OWN enrolment whose access period has run out opens again while a free
 * seat for this person and course is open (includedSeatOpenSql: the seat, the plan and its switch, our own
 * organization, the staff list), and closes again when any of those ends. The enrolment row is never changed: no
 * dates, no seat id. Only a period that ran out is covered: an enrolment we revoked (an administrator's removal or a
 * refund sets status 'revoked') never opens this way. `enrollmentAlias` is a public.learning_enrollments row.
 */
export function includedSeatKeepsOwnEnrollmentOpenSql(enrollmentAlias = 'enrollment') {
  return `(${enrollmentAlias}.company_included_seat_id is null
    and ${enrollmentAlias}.status in ('active', 'completed')
    and ${includedSeatOpenSql(`${enrollmentAlias}.course_id`, `${enrollmentAlias}.learner_id`)})`
}

/**
 * The access end a read shows for an enrolment: its own access_expires_at, except that a period that has run out
 * reads as open (null) while a free seat keeps it open (includedSeatKeepsOwnEnrollmentOpenSql). The stored date is
 * never changed.
 */
export function effectiveAccessExpiresSql(enrollmentAlias = 'enrollment') {
  return `(case when ${enrollmentAlias}.access_expires_at is not null and ${enrollmentAlias}.access_expires_at <= now()
      and ${includedSeatKeepsOwnEnrollmentOpenSql(enrollmentAlias)}
    then null else ${enrollmentAlias}.access_expires_at end)`
}
