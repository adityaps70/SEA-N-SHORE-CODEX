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
 * owner's plan ends (plan visibility is not checked here).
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
    and ${staffCourseAccessSql(courseAlias, `${enrollmentAlias}.learner_id`)})`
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
