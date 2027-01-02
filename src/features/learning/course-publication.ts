import { planVisibleSql } from '@/features/billing/plan-visibility'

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
) {
  return `((${publishedCourseVisibilitySql(courseAlias, mentorAlias, applicationAlias, companyAlias)})
    or ${courseAlias}.status = 'archived'
    or ${courseAlias}.removed_at is not null)`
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
  return `(${publishedCourseVisibilitySql(courseAlias, mentorAlias, applicationAlias, companyAlias)})
    and ${courseAlias}.removed_at is null
    and ${planVisibleSql('course', courseAlias)}`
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
