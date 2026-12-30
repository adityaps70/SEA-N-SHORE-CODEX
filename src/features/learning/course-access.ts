import { includedEnrollmentAccessSql, includedSeatKeepsOwnEnrollmentOpenSql } from './course-publication'

export const COURSE_ORGANIZATION_MANAGER_ROLES = ['owner', 'administrator', 'lms_manager'] as const

export function courseManagerAccessSql(courseAlias: string, actorParam: string) {
  return `(
    exists (
      select 1
      from public.learning_mentors access_mentor
      where access_mentor.id = ${courseAlias}.mentor_id
        and access_mentor.user_id = ${actorParam}
        and access_mentor.status = 'active'
    )
    or (
      ${courseAlias}.company_id is not null
      and exists (
        select 1
        from public.company_members access_cm
        where access_cm.company_id = ${courseAlias}.company_id
          and access_cm.user_id = ${actorParam}
          and access_cm.approved_at is not null
          and access_cm.role::text in ('owner', 'administrator', 'lms_manager')
      )
    )
  )`
}

/**
 * Round C (C3): an enrolment whose access period has ended keeps its progress, results and certificate, but opens
 * no material and records nothing new until the learner renews. Null = lifetime access.
 *
 * Private training (owner, 30 Dec 2026): an enrolment a free seat created opens a paid course only while that seat is
 * open (includedEnrollmentAccessSql), so every lesson, quiz, assignment, SCORM and live-class path checks it too. A
 * member's own enrolment whose period ran out opens again while a free seat for the course is open
 * (includedSeatKeepsOwnEnrollmentOpenSql), without any change to the enrolment.
 */
export function enrollmentAccessOpenSql(enrollmentAlias = 'enrollment') {
  return `((${enrollmentAlias}.access_expires_at is null or ${enrollmentAlias}.access_expires_at > now()
      or ${includedSeatKeepsOwnEnrollmentOpenSql(enrollmentAlias)})
    and ${includedEnrollmentAccessSql(enrollmentAlias)})`
}

/**
 * Private training (owner, 29 Dec 2026): in a staff-only course only approved members of the course's organization
 * may run a class (as its trainer or class manager). Checked on every access, not only when they are added, so someone
 * who leaves or is removed from the organization loses the class, its learners, sessions and recordings at once.
 * Public courses are unchanged: outside trainers stay allowed there.
 */
export function batchRunnerAllowedSql(batchAlias: string, actorParam: string) {
  return `(
    not exists (
      select 1 from public.learning_courses runner_course
      where runner_course.id = ${batchAlias}.course_id and runner_course.staff_only
    )
    or exists (
      select 1
      from public.learning_courses runner_course
      inner join public.company_members runner_member
        on runner_member.company_id = runner_course.company_id
       and runner_member.user_id = ${actorParam}
       and runner_member.approved_at is not null
      where runner_course.id = ${batchAlias}.course_id
    )
  )`
}

/**
 * Round D: who may run one batch (its learners, sessions, attendance and recordings): the course's managers (as
 * above), the batch's manager, or one of its instructors. `batchAlias` is a public.learning_course_batches row. Batch
 * staff do not get course editing, prices or other batches. Platform admins are allowed by the caller, as for courses.
 */
export function batchStaffAccessSql(batchAlias: string, actorParam: string) {
  return `(
    (
      (
        ${batchAlias}.manager_profile_id = ${actorParam}
        or exists (
          select 1
          from public.learning_batch_instructors access_bi
          where access_bi.batch_id = ${batchAlias}.id
            and access_bi.profile_id = ${actorParam}
        )
      )
      and ${batchRunnerAllowedSql(batchAlias, actorParam)}
    )
    or exists (
      select 1
      from public.learning_courses access_bc
      where access_bc.id = ${batchAlias}.course_id
        and ${courseManagerAccessSql('access_bc', actorParam)}
    )
  )`
}

/**
 * Round D: the moment a learner's drip lessons count from. A course with drip_anchor 'batch_start' counts from the
 * start of the learner's batch; every other case (self-paced courses, learners without a batch) from enrolled_at, as
 * before. `enrollmentAlias` is a public.learning_enrollments row.
 */
export function dripAnchorSql(enrollmentAlias = 'enrollment') {
  return `coalesce((
    select anchor_batch.starts_at
    from public.learning_course_batches anchor_batch
    inner join public.learning_courses anchor_course on anchor_course.id = anchor_batch.course_id
    where anchor_batch.id = ${enrollmentAlias}.batch_id
      and anchor_course.drip_anchor = 'batch_start'
  ), ${enrollmentAlias}.enrolled_at)`
}
