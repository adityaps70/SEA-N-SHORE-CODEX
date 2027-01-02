import type { QueryResultRow } from 'pg'
import { actorRoleFor } from '@/features/admin/admin-audit'
import { courseCountrySql, memberCountrySql } from '@/features/country-admins/item-country-sql'
import { resolveSectionScope, scopeCoversCountry, type SectionScope } from '@/features/country-admins/scope'
import { query as databaseQuery, withTransaction as databaseTransaction, type DatabaseQueryClient } from '@/lib/db/client'
import { canTransitionCourseStatus, type CourseStatus } from './course-workflow'
import {
  diffCourseSnapshots,
  isCourseReviewSnapshot,
  type CourseReviewChange,
} from './course-review-snapshot'
import {
  canTransitionMentorApplicationStatus,
  type MentorApplicationStatus,
} from './mentor-application'
import { applyCourseRevisionWithQuery, revisionChangesFromLiveCourse } from './course-revision-repository'
import { notifyCourseReviewed } from './learning-notifications'
import { assertActiveCourseRoom } from './company-training/private-training-admin-repository'
import { effectiveCourseAudience, type CourseAudience } from './company-training/private-training-rules'

type LearningAdminQuery = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>
type LearningAdminTransaction = <T>(work: (query: LearningAdminQuery) => Promise<T>) => Promise<T>
export type MentorReviewDecision = 'approved' | 'changes_requested' | 'rejected'
export type CourseAdminDecision = 'changes_requested' | 'approved' | 'published' | 'archived'

export type MentorApplicationReviewItem = {
  applicationId: string
  userId: string
  name: string
  currentLastRank: string
  yearsExperience: number
  vesselTypes: string[]
  specialization: string
  certifications: string[]
  linkedInUrl: string | null
  shortBio: string
  profilePhotoPath: string | null
  proposedCourseTopics: string[]
  status: MentorApplicationStatus
  submittedAt: string
  updatedAt: string
  adminReviewNote: string | null
}

export type CourseReviewQuizOption = {
  id: string
  label: string
  position: number
  isCorrect: boolean
}

export type CourseReviewQuizQuestion = {
  id: string
  prompt: string
  position: number
  options: CourseReviewQuizOption[]
}

export type CourseReviewQuiz = {
  id: string
  passPercentage: number
  instructions: string | null
  questions: CourseReviewQuizQuestion[]
}

export type CourseReviewLesson = {
  id: string
  title: string
  lessonType: string
  position: number
  summary: string | null
  articleBody: string | null
  articleFormat?: 'plain' | 'html'
  /** A rich-text article, sanitized and with images signed, filled in by the review page. */
  articleHtml?: string | null
  assetPath: string | null
  externalUrl: string | null
  durationSeconds: number | null
  isPreview: boolean
  isDownloadable: boolean
  quiz: CourseReviewQuiz | null
}

export type CourseReviewSection = {
  id: string
  title: string
  position: number
  lessons: CourseReviewLesson[]
}

export type CourseReviewHistory = {
  /** 1 for a first submission, 2+ for resubmissions. */
  submissionNumber: number
  submittedAt: string | null
  previousReview: null | {
    decision: 'changes_requested' | 'approved'
    note: string | null
    reviewedAt: string | null
  }
  /** What changed since the previously reviewed submission; null when there is nothing to compare with. */
  changesSinceLastReview: CourseReviewChange[] | null
  /** For changes to a published course: everything that differs from the live course. */
  changesFromLiveCourse?: CourseReviewChange[] | null
}

export type CourseReviewItem = {
  courseId: string
  mentorId: string | null
  mentorUserId: string | null
  mentorName: string
  publisherType: 'personal' | 'organization'
  slug: string
  title: string
  subtitle: string | null
  description: string
  category: string
  level: 'beginner' | 'intermediate' | 'advanced' | 'all_levels'
  language: string
  learningOutcomes: string[]
  requirements: string[]
  targetAudience: string[]
  priceMinor: number
  discountPriceMinor: number | null
  currency: string
  accessType: 'free' | 'paid'
  certificateEnabled: boolean
  courseFormat: 'recorded' | 'live_cohort' | 'hybrid'
  status: CourseStatus
  adminReviewNote: string | null
  updatedAt: string
  curriculum: CourseReviewSection[]
  review: CourseReviewHistory
  /** Set when this submission is a set of changes to a published course. */
  revisionOf?: { courseId: string; slug: string; title: string } | null
  /**
   * Private training 3c: the organization's answer to "Who is this course for?" (a draft revision shows its live
   * course's). Organization courses only; null or absent shows "Not asked".
   */
  audience?: CourseAudience | null
}

type AdminAuthorizationRow = QueryResultRow & { allowed?: boolean }
type LockedMentorApplicationRow = QueryResultRow & {
  id: string
  user_id: string
  status: string
}
type LockedCourseReviewRow = QueryResultRow & {
  id: string
  mentor_id: string | null
  status: string
  revision_of_course_id?: string | null
  revision_closed_at?: string | Date | null
}
type CourseSubmissionHistoryRow = QueryResultRow & {
  id: string
  course_id: string
  submitted_at: string | Date
  outcome: string
  reviewer_note: string | null
  reviewed_at: string | Date | null
  snapshot: unknown
}
type ReturningIdRow = QueryResultRow & { id: string }
type MentorApplicationReviewRow = QueryResultRow & {
  application_id: string
  user_id: string
  applicant_name: string
  current_last_rank: string
  years_experience: string | number
  vessel_types: string[] | null
  specialization: string
  certifications: string[] | null
  linkedin_url: string | null
  short_bio: string
  profile_photo_path: string | null
  proposed_course_topics: string[] | null
  status: string
  submitted_at: string | Date
  updated_at: string | Date
  admin_review_note: string | null
}
type CourseReviewRow = QueryResultRow & {
  staff_only?: boolean | null
  audience?: string | null
  course_id: string
  mentor_id: string | null
  mentor_user_id: string | null
  mentor_name: string
  company_id?: string | null
  slug: string
  title: string
  subtitle: string | null
  description: string
  category: string
  level: CourseReviewItem['level']
  language: string
  learning_outcomes: string[] | null
  requirements: string[] | null
  target_audience: string[] | null
  price_minor: string | number
  discount_price_minor: string | number | null
  currency: string
  access_type: CourseReviewItem['accessType']
  certificate_enabled: boolean
  course_format: CourseReviewItem['courseFormat']
  status: string
  admin_review_note: string | null
  updated_at: string | Date
  revision_of_course_id?: string | null
  live_slug?: string | null
  live_title?: string | null
}
type CourseCurriculumReviewRow = QueryResultRow & {
  course_id: string
  section_id: string
  section_title: string
  section_position: string | number
  lesson_id: string | null
  lesson_title: string | null
  lesson_type: string | null
  lesson_position: string | number | null
  lesson_summary: string | null
  article_body: string | null
  article_format?: string | null
  asset_path: string | null
  external_url: string | null
  duration_seconds: string | number | null
  is_preview: boolean | null
  is_downloadable: boolean | null
  quiz_id: string | null
  pass_percentage: string | number | null
  quiz_instructions: string | null
  question_id: string | null
  question_prompt: string | null
  question_position: string | number | null
  option_id: string | null
  option_label: string | null
  option_position: string | number | null
  option_is_correct: boolean | null
}

function runtimeTransaction<T>(work: (query: LearningAdminQuery) => Promise<T>) {
  return databaseTransaction(async (client: DatabaseQueryClient) => work(async (text, values) => {
    const result = await client.query(text, values)
    return result.rows
  }))
}

function mentorApplicationStatus(value: string): MentorApplicationStatus {
  if (value === 'pending' || value === 'changes_requested' || value === 'approved' || value === 'rejected') return value
  throw new Error('mentor_application_status_invalid')
}

function courseStatus(value: string): CourseStatus {
  if (
    value === 'draft'
    || value === 'submitted'
    || value === 'changes_requested'
    || value === 'approved'
    || value === 'published'
    || value === 'archived'
  ) return value
  throw new Error('course_status_invalid')
}

function isoDateTime(value: string | Date) {
  return value instanceof Date ? value.toISOString() : value
}

function nullableIso(value: string | Date | null | undefined) {
  if (value === null || value === undefined) return null
  return isoDateTime(value)
}

function parseSnapshot(value: unknown) {
  const parsed = typeof value === 'string' ? (() => {
    try {
      return JSON.parse(value) as unknown
    } catch {
      return null
    }
  })() : value
  return isCourseReviewSnapshot(parsed) ? parsed : null
}

/** Builds review history for one course from its submissions, newest first. */
export function buildCourseReviewHistory(rows: CourseSubmissionHistoryRow[]): CourseReviewHistory {
  const current = rows[0]
  if (!current) {
    return { submissionNumber: 0, submittedAt: null, previousReview: null, changesSinceLastReview: null }
  }
  const currentIsOpen = current.outcome === 'pending'
  const earlier = currentIsOpen ? rows.slice(1) : rows
  const previous = earlier.find((row) => row.outcome === 'changes_requested' || row.outcome === 'approved') ?? null
  const currentSnapshot = parseSnapshot(current.snapshot)
  const previousSnapshot = previous && previous !== current ? parseSnapshot(previous.snapshot) : null

  return {
    submissionNumber: rows.filter((row) => row.outcome !== 'withdrawn').length,
    submittedAt: nullableIso(current.submitted_at),
    previousReview: previous && (previous.outcome === 'changes_requested' || previous.outcome === 'approved')
      ? { decision: previous.outcome, note: previous.reviewer_note, reviewedAt: nullableIso(previous.reviewed_at) }
      : null,
    changesSinceLastReview: currentIsOpen && currentSnapshot && previousSnapshot
      ? diffCourseSnapshots(previousSnapshot, currentSnapshot)
      : null,
  }
}

/** Round GP Part E: who decided (platform or country admin), the section and the item's country, for the audit log. */
function learningAudit(scope: SectionScope, country: string | null) {
  return { actorRole: actorRoleFor(scope), section: 'learning', country }
}

export function createLearningAdminRepository(input: {
  query?: LearningAdminQuery
  transaction?: LearningAdminTransaction
} = {}) {
  const queryRows: LearningAdminQuery = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))
  const transaction = input.transaction ?? runtimeTransaction

  async function isPlatformAdministratorWithQuery(query: LearningAdminQuery, userId: string, lock = false) {
    const rows = await query(
      `select true as allowed
       from public.user_roles
       where user_id = $1
         and role::text = 'administrator'
       ${lock ? 'for update' : ''}
       limit 1`,
      [userId],
    ) as AdminAuthorizationRow[]
    const row = rows[0]
    if (!row) return false
    return row.allowed === undefined ? true : Boolean(row.allowed)
  }

  async function isPlatformAdministrator(userId: string) {
    return isPlatformAdministratorWithQuery(queryRows, userId)
  }

  async function listMentorApplications(adminId: string, status: MentorApplicationStatus): Promise<MentorApplicationReviewItem[]> {
    // Round GP Part E: a country admin with Learning sees applicants who live in their countries.
    const scope = await resolveSectionScope(queryRows, adminId, 'learning', 'view')
    const rows = await queryRows(
      `select
         application.id as application_id,
         application.user_id,
         application.applicant_name,
         application.current_last_rank,
         application.years_experience,
         application.vessel_types,
         application.specialization,
         application.certifications,
         application.linkedin_url,
         application.short_bio,
         application.profile_photo_path,
         application.proposed_course_topics,
         application.status,
         application.submitted_at,
         application.updated_at,
         application.admin_review_note
       from public.learning_mentor_applications application
       where application.status = $1
         ${scope.kind === 'country' ? `and ${memberCountrySql('application.user_id')} = any($2::text[])` : ''}
       order by application.submitted_at asc, application.id asc`,
      scope.kind === 'country' ? [status, scope.countries] : [status],
    ) as MentorApplicationReviewRow[]

    return rows.map((row) => ({
      applicationId: row.application_id,
      userId: row.user_id,
      name: row.applicant_name,
      currentLastRank: row.current_last_rank,
      yearsExperience: Number(row.years_experience),
      vesselTypes: row.vessel_types ?? [],
      specialization: row.specialization,
      certifications: row.certifications ?? [],
      linkedInUrl: row.linkedin_url,
      shortBio: row.short_bio,
      profilePhotoPath: row.profile_photo_path,
      proposedCourseTopics: row.proposed_course_topics ?? [],
      status: mentorApplicationStatus(row.status),
      submittedAt: isoDateTime(row.submitted_at),
      updatedAt: isoDateTime(row.updated_at),
      adminReviewNote: row.admin_review_note,
    }))
  }

  async function loadCourseCurriculum(courseIds: string[]) {
    const byCourse = new Map<string, CourseReviewSection[]>()
    if (!courseIds.length) return byCourse

    const rows = await queryRows(
      `select
         section.course_id,
         section.id as section_id,
         section.title as section_title,
         section.position as section_position,
         lesson.id as lesson_id,
         lesson.title as lesson_title,
         lesson.lesson_type,
         lesson.position as lesson_position,
         lesson.summary as lesson_summary,
         lesson.article_body,
         lesson.article_format,
         lesson.asset_path,
         lesson.external_url,
         lesson.duration_seconds,
         lesson.is_preview,
         lesson.is_downloadable,
         quiz.id as quiz_id,
         quiz.pass_percentage,
         quiz.instructions as quiz_instructions,
         question.id as question_id,
         question.prompt as question_prompt,
         question.position as question_position,
         option.id as option_id,
         option.label as option_label,
         option.position as option_position,
         option.is_correct as option_is_correct
       from public.learning_course_sections section
       left join public.learning_lessons lesson
         on lesson.section_id = section.id
        and lesson.removed_at is null
       left join public.learning_quizzes quiz
         on quiz.lesson_id = lesson.id
       left join public.learning_quiz_questions question
         on question.quiz_id = quiz.id
        and question.removed_at is null
       left join public.learning_quiz_options option
         on option.question_id = question.id
        and option.removed_at is null
       where section.course_id = any($1::uuid[])
         and section.removed_at is null
       order by section.course_id, section.position, lesson.position, question.position, option.position`,
      [courseIds],
    ) as CourseCurriculumReviewRow[]

    const sectionBuilders = new Map<string, CourseReviewSection>()
    const lessonBuilders = new Map<string, CourseReviewLesson>()
    const questionBuilders = new Map<string, CourseReviewQuizQuestion>()

    for (const row of rows) {
      let sections = byCourse.get(row.course_id)
      if (!sections) {
        sections = []
        byCourse.set(row.course_id, sections)
      }

      const sectionKey = `${row.course_id}:${row.section_id}`
      let section = sectionBuilders.get(sectionKey)
      if (!section) {
        section = {
          id: row.section_id,
          title: row.section_title,
          position: Number(row.section_position),
          lessons: [],
        }
        sectionBuilders.set(sectionKey, section)
        sections.push(section)
      }

      if (!row.lesson_id || !row.lesson_title || !row.lesson_type || row.lesson_position === null) continue

      const lessonKey = row.lesson_id
      let lesson = lessonBuilders.get(lessonKey)
      if (!lesson) {
        lesson = {
          id: row.lesson_id,
          title: row.lesson_title,
          lessonType: row.lesson_type,
          position: Number(row.lesson_position),
          summary: row.lesson_summary,
          articleBody: row.article_body,
          articleFormat: row.article_format === 'html' ? 'html' : 'plain',
          assetPath: row.asset_path,
          externalUrl: row.external_url,
          durationSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
          isPreview: Boolean(row.is_preview),
          isDownloadable: Boolean(row.is_downloadable),
          quiz: row.quiz_id && row.pass_percentage !== null
            ? {
                id: row.quiz_id,
                passPercentage: Number(row.pass_percentage),
                instructions: row.quiz_instructions,
                questions: [],
              }
            : null,
        }
        lessonBuilders.set(lessonKey, lesson)
        section.lessons.push(lesson)
      }

      if (!lesson.quiz || !row.question_id || !row.question_prompt || row.question_position === null) continue

      const questionKey = row.question_id
      let question = questionBuilders.get(questionKey)
      if (!question) {
        question = {
          id: row.question_id,
          prompt: row.question_prompt,
          position: Number(row.question_position),
          options: [],
        }
        questionBuilders.set(questionKey, question)
        lesson.quiz.questions.push(question)
      }

      if (row.option_id && row.option_label !== null && row.option_position !== null) {
        question.options.push({
          id: row.option_id,
          label: row.option_label,
          position: Number(row.option_position),
          isCorrect: Boolean(row.option_is_correct),
        })
      }
    }

    return byCourse
  }

  async function loadReviewHistory(courseIds: string[]) {
    const byCourse = new Map<string, CourseSubmissionHistoryRow[]>()
    if (!courseIds.length) return byCourse
    const rows = await queryRows(
      `select id, course_id, submitted_at, outcome, reviewer_note, reviewed_at, snapshot
       from (
         select
           submission.*,
           row_number() over (partition by submission.course_id order by submission.submitted_at desc, submission.id desc) as history_rank
         from public.learning_course_submissions submission
         where submission.course_id = any($1::uuid[])
       ) ranked
       where ranked.history_rank <= 20
       order by course_id, submitted_at desc, id desc`,
      [courseIds],
    ) as CourseSubmissionHistoryRow[]
    for (const row of rows) {
      const list = byCourse.get(row.course_id) ?? []
      list.push(row)
      byCourse.set(row.course_id, list)
    }
    return byCourse
  }

  async function listCoursesForReview(adminId: string, status: CourseStatus): Promise<CourseReviewItem[]> {
    // Round GP Part E: a country admin with Learning sees courses whose organization (or trainer) is in their countries.
    const scope = await resolveSectionScope(queryRows, adminId, 'learning', 'view')
    // Organization courses have no trainer record, so trainer tables are left joined:
    // an inner join here hid every organization submission from the review queue.
    const rows = await queryRows(
      `select
         course.id as course_id,
         mentor.id as mentor_id,
         mentor.user_id as mentor_user_id,
         coalesce(company.name, application.applicant_name, creator.full_name) as mentor_name,
         course.company_id,
         course.slug,
         course.title,
         course.subtitle,
         course.description,
         course.category,
         course.level,
         course.language,
         course.learning_outcomes,
         course.requirements,
         course.target_audience,
         course.price_minor,
         course.discount_price_minor,
         course.currency,
         course.access_type,
         course.certificate_enabled,
         course.course_format,
         course.status,
         course.admin_review_note,
         course.updated_at,
         course.revision_of_course_id,
         live.slug as live_slug,
         live.title as live_title,
         coalesce(live.staff_only, course.staff_only) as staff_only,
         case when live.id is null then course.audience else live.audience end as audience
       from public.learning_courses course
       left join public.learning_mentors mentor
         on mentor.id = course.mentor_id
       left join public.learning_mentor_applications application
         on application.id = mentor.application_id
       left join public.companies company
         on company.id = course.company_id
       left join public.profiles creator
         on creator.id = course.created_by_user_id
       left join public.learning_courses live
         on live.id = course.revision_of_course_id
       where course.status = $1
         -- A closed revision (applied or discarded) is a record, not a course to review or list.
         and course.revision_closed_at is null
         ${scope.kind === 'country' ? `and ${courseCountrySql('course')} = any($2::text[])` : ''}
       order by course.updated_at asc, course.id asc`,
      scope.kind === 'country' ? [status, scope.countries] : [status],
    ) as CourseReviewRow[]

    const courseIds = rows.map((row) => row.course_id)
    const [curriculumByCourse, historyByCourse, changesFromLive] = await Promise.all([
      loadCourseCurriculum(courseIds),
      loadReviewHistory(courseIds),
      Promise.all(rows.map(async (row) => [
        row.course_id,
        row.revision_of_course_id
          ? await revisionChangesFromLiveCourse(queryRows, row.course_id, row.revision_of_course_id)
          : null,
      ] as const)).then((entries) => new Map(entries)),
    ])

    return rows.map((row) => ({
      courseId: row.course_id,
      mentorId: row.mentor_id ?? null,
      mentorUserId: row.mentor_user_id ?? null,
      mentorName: row.mentor_name,
      publisherType: row.company_id ? 'organization' as const : 'personal' as const,
      slug: row.slug,
      title: row.title,
      subtitle: row.subtitle,
      description: row.description,
      category: row.category,
      level: row.level,
      language: row.language,
      learningOutcomes: row.learning_outcomes ?? [],
      requirements: row.requirements ?? [],
      targetAudience: row.target_audience ?? [],
      priceMinor: Number(row.price_minor),
      discountPriceMinor: row.discount_price_minor === null ? null : Number(row.discount_price_minor),
      currency: row.currency,
      accessType: row.access_type,
      certificateEnabled: row.certificate_enabled,
      courseFormat: row.course_format,
      status: courseStatus(row.status),
      adminReviewNote: row.admin_review_note,
      updatedAt: isoDateTime(row.updated_at),
      curriculum: curriculumByCourse.get(row.course_id) ?? [],
      review: {
        ...buildCourseReviewHistory(historyByCourse.get(row.course_id) ?? []),
        changesFromLiveCourse: changesFromLive.get(row.course_id) ?? null,
      },
      revisionOf: row.revision_of_course_id && row.live_slug && row.live_title
        ? { courseId: row.revision_of_course_id, slug: row.live_slug, title: row.live_title }
        : null,
      ...(row.company_id
        ? { audience: effectiveCourseAudience({ staffOnly: row.staff_only === true, audience: row.audience ?? null }) }
        : {}),
    }))
  }

  async function reviewMentorApplication(
    adminId: string,
    applicationId: string,
    decision: MentorReviewDecision,
    reviewerNote: string | null,
  ) {
    return transaction(async (txQuery) => {
      const scope = await resolveSectionScope(txQuery, adminId, 'learning', 'act', { lock: true })

      const lockedRows = await txQuery(
        `select id, user_id, status, ${memberCountrySql('user_id')} as applicant_country
         from public.learning_mentor_applications
         where id = $1
         for update`,
        [applicationId],
      ) as Array<LockedMentorApplicationRow & { applicant_country?: string | null }>
      const application = lockedRows[0]
      if (!application) throw new Error('mentor_application_not_found')
      const applicantCountry = application.applicant_country ?? null
      if (!scopeCoversCountry(scope, applicantCountry)) throw new Error('learning_out_of_scope')

      const current = mentorApplicationStatus(application.status)
      if (!canTransitionMentorApplicationStatus({ actor: 'administrator', current, next: decision })) {
        throw new Error('mentor_application_transition_forbidden')
      }

      let mentorId: string | null = null
      if (decision === 'approved') {
        const mentorRows = await txQuery(
          `insert into public.learning_mentors (
             user_id,
             application_id,
             status,
             approved_by,
             approved_at,
             created_at,
             updated_at
           )
           values ($1, $2, 'active', $3, now(), now(), now())
           on conflict (user_id) do update
           set application_id = excluded.application_id,
               status = 'active',
               approved_by = excluded.approved_by,
               approved_at = now(),
               updated_at = now()
           returning id`,
          [application.user_id, applicationId, adminId],
        ) as ReturningIdRow[]
        const mentor = mentorRows[0]
        if (!mentor) throw new Error('mentor_materialization_failed')
        mentorId = mentor.id
      }

      const applicationRows = await txQuery(
        `update public.learning_mentor_applications
         set status = $2,
             reviewed_by = $3,
             reviewed_at = now(),
             admin_review_note = $4,
             updated_at = now()
         where id = $1
         returning id`,
        [applicationId, decision, adminId, reviewerNote],
      ) as ReturningIdRow[]
      if (!applicationRows[0]) throw new Error('mentor_application_not_found')

      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, $2, $3, $4, $5::jsonb)`,
        [
          adminId,
          `learning.mentor_application.${decision}`,
          'learning_mentor_application',
          applicationId,
          JSON.stringify({
            applicantUserId: application.user_id,
            fromStatus: current,
            toStatus: decision,
            reviewerNote,
            mentorId,
            ...learningAudit(scope, applicantCountry),
          }),
        ],
      )

      return {
        applicationId,
        status: decision,
        mentorId,
      }
    })
  }

  async function reviewCourse(
    adminId: string,
    courseId: string,
    decision: CourseAdminDecision,
    reviewerNote: string | null,
  ) {
    return transaction(async (txQuery) => {
      const scope = await resolveSectionScope(txQuery, adminId, 'learning', 'act', { lock: true })

      const lockedRows = await txQuery(
        `select id, mentor_id, status, revision_of_course_id, revision_closed_at,
                ${courseCountrySql('public.learning_courses')} as course_country
         from public.learning_courses
         where id = $1
         for update`,
        [courseId],
      ) as Array<LockedCourseReviewRow & { course_country?: string | null }>
      const course = lockedRows[0]
      if (!course) throw new Error('course_not_found')
      const courseCountry = course.course_country ?? null
      if (!scopeCoversCountry(scope, courseCountry)) throw new Error('learning_out_of_scope')
      if (course.revision_closed_at) throw new Error('course_transition_forbidden')
      const isRevision = Boolean(course.revision_of_course_id)
      // Changes to a published course are approved or sent back; they are never published or
      // archived on their own.
      if (isRevision && decision !== 'approved' && decision !== 'changes_requested') {
        throw new Error('course_transition_forbidden')
      }

      const current = courseStatus(course.status)
      if (!canTransitionCourseStatus({ actor: 'administrator', current, next: decision })) {
        // The trainer took it back to make more changes while the reviewer had it open.
        if (current === 'draft' && (decision === 'approved' || decision === 'changes_requested')) {
          throw new Error('course_withdrawn')
        }
        throw new Error('course_transition_forbidden')
      }
      if (decision === 'changes_requested' && !reviewerNote?.trim()) {
        throw new Error('course_review_note_required')
      }

      if (isRevision && decision === 'approved') {
        return approveCourseRevision(txQuery, adminId, course, reviewerNote, learningAudit(scope, courseCountry))
      }

      const persistedStatus: CourseStatus = decision === 'approved' ? 'published' : decision
      // Private training (owner, 29 Dec 2026): a new live published course of an organization with private training
      // open must fit its active course limit. Nothing is unpublished; revisions of live courses never get here.
      if (persistedStatus === 'published' && current !== 'published') await assertActiveCourseRoom(txQuery, courseId)

      let updateSql = `update public.learning_courses
         set status = $2,
             reviewed_by = $3,
             reviewed_at = now(),
             admin_review_note = $4,
             updated_at = now()`

      if (decision === 'changes_requested') {
        updateSql += `,
             approved_at = null,
             published_at = null`
      } else if (decision === 'approved') {
        updateSql += `,
             approved_at = now(),
             published_at = now()`
      } else if (decision === 'published' && current !== 'archived') {
        updateSql += `,
             published_at = now()`
      }

      updateSql += `
         where id = $1
         returning id`

      const courseRows = await txQuery(
        updateSql,
        [courseId, persistedStatus, adminId, reviewerNote],
      ) as ReturningIdRow[]
      if (!courseRows[0]) throw new Error('course_not_found')

      if (decision === 'approved' || decision === 'changes_requested') {
        // Record the decision on the open submission so the trainer keeps the note
        // after resubmitting and the next reviewer can see what changed since.
        await txQuery(
          `update public.learning_course_submissions
           set outcome = $2,
               reviewer_id = $3,
               reviewer_note = $4,
               reviewed_at = now(),
               updated_at = now()
           where course_id = $1
             and outcome = 'pending'`,
          [courseId, decision, adminId, reviewerNote],
        )
      }

      await txQuery(
        `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
         values ($1, $2, $3, $4, $5::jsonb)`,
        [
          adminId,
          `learning.course.${decision}`,
          'learning_course',
          courseId,
          JSON.stringify({
            mentorId: course.mentor_id,
            fromStatus: current,
            toStatus: persistedStatus,
            reviewDecision: decision,
            reviewerNote,
            ...learningAudit(scope, courseCountry),
          }),
        ],
      )

      if (decision === 'approved' || decision === 'changes_requested') {
        await notifyCourseReviewed(txQuery, { reviewedCourseId: courseId, liveCourseId: course.revision_of_course_id ?? courseId, decision })
      }

      return { courseId, status: persistedStatus }
    })
  }

  /**
   * Approving changes to a published course applies them to the live course (in place, learner
   * progress untouched) and closes the revision.
   */
  async function approveCourseRevision(
    txQuery: LearningAdminQuery,
    adminId: string,
    revision: LockedCourseReviewRow,
    reviewerNote: string | null,
    audit: ReturnType<typeof learningAudit>,
  ) {
    const current = courseStatus(revision.status)
    if (!canTransitionCourseStatus({ actor: 'administrator', current, next: 'approved' })) {
      if (current === 'draft') throw new Error('course_withdrawn')
      throw new Error('course_transition_forbidden')
    }
    await txQuery(
      `update public.learning_course_submissions
       set outcome = 'approved',
           reviewer_id = $2,
           reviewer_note = $3,
           reviewed_at = now(),
           updated_at = now()
       where course_id = $1
         and outcome = 'pending'`,
      [revision.id, adminId, reviewerNote],
    )
    const { liveCourseId } = await applyCourseRevisionWithQuery(txQuery, revision.id)
    await txQuery(
      `update public.learning_courses
       set reviewed_by = $2,
           reviewed_at = now(),
           admin_review_note = $3,
           updated_at = now()
       where id = $1
       returning id`,
      [liveCourseId, adminId, reviewerNote],
    )
    await txQuery(
      `insert into public.audit_events (actor_id, action, target_type, target_id, metadata)
       values ($1, $2, $3, $4, $5::jsonb)`,
      [
        adminId,
        'learning.course.revision_approved',
        'learning_course',
        liveCourseId,
        JSON.stringify({ revisionCourseId: revision.id, mentorId: revision.mentor_id, reviewerNote, ...audit }),
      ],
    )
    await notifyCourseReviewed(txQuery, { reviewedCourseId: revision.id, liveCourseId, decision: 'approved' })
    return { courseId: liveCourseId, status: 'published' as const }
  }

  return {
    isPlatformAdministrator,
    listMentorApplications,
    listCoursesForReview,
    reviewMentorApplication,
    reviewCourse,
  }
}

export const learningAdminRepository = createLearningAdminRepository()
