import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createCaptionRepository } from './caption-repository'
import { createCertificateRepository } from './certificate-repository'
import { createCoursePageRepository } from './course-page-repository'
import { INCIDENT_INVESTIGATION_CATEGORY } from './course-categories'
import { createEnrollmentRepository } from './enrollment-repository'
import { createIncidentRepository } from './incident-repository'
import { isPublishedIncidentSlugWith } from './incident-sql'
import { createLearnerHomeRepository } from './learner-home-repository'
import { createLearnerQuizRepository } from './learner-quiz-repository'
import { sweepExpiringCertificates, sweepReleasedLessons } from './learning-notifications'
import { completeLessons, createActiveMentor, createProfile, createPublishedCourse, enrollLearner, recordQuizAttempt, type FixtureCourse } from './learning-test-fixtures'
import { createMarketplaceRepository } from './marketplace-repository'
import { createPublicCourseRepository } from './public-course-repository'
import { createSearchRepository } from '@/features/search/search-repository'
import { hrefFor } from '@/features/search/search-service'

/**
 * Incidents (owner, 26 Dec) against the real schema (PGlite): two published incidents and one real course. Incidents
 * leave every course list and count, keep their detail routes, give their video, captions and article to signed-in
 * members with "Free preview" off and no enrolment step (members only: captions never signed out, even with Free
 * preview ticked), enrol silently and issue no certificate. Nothing stored is changed.
 */

let db: TestDatabase
const query = (text: string, values?: readonly unknown[]) => db.query(text, values as unknown[])
let course: FixtureCourse
let older: FixtureCourse
let newer: FixtureCourse
let articleAfterVideo: string

const ARTICLE = [
  'What happened and what to learn.',
  'Timeline: 0412 the alarm sounded; 0415 the crew mustered; 0440 the fire was out.',
  'Correction: the video says the vessel was at anchor; the official report says it was alongside.',
].join('\n\n')

async function makeIncident(slug: string, daysAgo: number) {
  const mentor = await createActiveMentor(db.query)
  const incident = await createPublishedCourse(db.query, mentor, { slug })
  await db.query(
    `update public.learning_courses
        set title = $2, category = $3, is_discoverable = true, course_format = 'recorded',
            description = 'A short, made-up incident at sea for checking the lists, with nothing real in it.',
            published_at = now() - make_interval(days => $4::int),
            requirements = array['Incident type: Engine room fire', 'Place: Mobile, USA', 'Date: 4 January 2025', 'Result: No injuries']
      where id = $1`,
    [incident.courseId, `Made-up incident ${slug}`, INCIDENT_INVESTIGATION_CATEGORY, daysAgo],
  )
  // "Free preview" stays off on every lesson, as on the two live incidents. Captions on the video.
  await db.query(`update public.learning_lessons set is_preview = false where section_id = any($1::uuid[])`, [incident.sectionIds])
  await db.query(`update public.learning_lessons set caption_path = 'learning/made-up/captions.vtt' where id = $1`, [incident.lessons.video])
  return incident
}

beforeAll(async () => {
  db = await createTestDatabase()
  const mentor = await createActiveMentor(db.query)
  course = await createPublishedCourse(db.query, mentor, { slug: 'made-up-real-course' })
  await db.query(
    `update public.learning_courses set title = 'Made-up ballast course', description = 'A made-up ballast course for checking the lists, with nothing real in it.', is_discoverable = true, course_format = 'recorded' where id = $1`,
    [course.courseId],
  )
  older = await makeIncident('made-up-older-incident', 9)
  newer = await makeIncident('made-up-newer-incident', 2)
  // The full article after the video ("What happened and what to learn"), before the quiz; the fixture's intro
  // article comes before the video and is not the one shown.
  await db.query(`update public.learning_lessons set position = 20 where id = $1`, [newer.lessons.quiz])
  const rows = await db.query(
    `insert into public.learning_lessons (section_id, position, title, lesson_type, completion_rule, article_body, is_preview)
     values ($1, 10, 'What happened and what to learn', 'article', 'view', $2, false) returning id`,
    [newer.sectionIds[0], ARTICLE],
  )
  articleAfterVideo = rows[0]!.id as string
  await db.query(`update public.learning_mentor_applications set applicant_name = 'Placeholder Trainer'`)
}, 120_000)

afterAll(async () => { await db?.close() })

describe('Incidents (26 Dec) on the real schema', () => {
  it('leave the course list, the category filter, the company list and the sitemap courses, newest first in their own list', async () => {
    const marketplace = createMarketplaceRepository({ query })
    expect((await marketplace.listPublishedCourses({})).map((item) => item.slug)).toEqual(['made-up-real-course'])
    // The owner's empty search (/learn?search=&category=) is the same as no filter.
    expect((await marketplace.listPublishedCourses({ search: null, category: null })).map((item) => item.slug)).toEqual(['made-up-real-course'])
    expect(await marketplace.listPublishedCourses({ category: INCIDENT_INVESTIGATION_CATEGORY })).toEqual([])
    expect(await marketplace.listPublishedCourses({ search: 'made-up' })).toHaveLength(1)
    expect((await marketplace.listPublishedIncidents()).map((item) => item.slug)).toEqual(['made-up-newer-incident', 'made-up-older-incident'])
    expect((await marketplace.listPublishedIncidents({ search: 'older' })).map((item) => item.slug)).toEqual(['made-up-older-incident'])
    const publicCourses = createPublicCourseRepository({ query })
    expect((await publicCourses.listPublicCourseUrls()).map((item) => item.slug)).toEqual(['made-up-real-course'])
    expect((await publicCourses.listPublicIncidentUrls()).map((item) => item.slug).sort()).toEqual(['made-up-newer-incident', 'made-up-older-incident'])
  }, 60_000)

  it('keep their detail lookups, and only an incident slug is an incident', async () => {
    const marketplace = createMarketplaceRepository({ query })
    expect((await marketplace.getPublishedCourseBySlug('made-up-newer-incident'))?.category).toBe(INCIDENT_INVESTIGATION_CATEGORY)
    expect(await isPublishedIncidentSlugWith(query, 'made-up-newer-incident')).toBe(true)
    expect(await isPublishedIncidentSlugWith(query, 'made-up-real-course')).toBe(false)
    expect(await isPublishedIncidentSlugWith(query, 'no-such-slug')).toBe(false)
    expect(await isPublishedIncidentSlugWith(query, 'Not A Slug')).toBe(false)
    expect(createCoursePageRepository({ query })).toBeTruthy()
  })

  it('give members the video, captions and the WHOLE article of a published incident with Free preview off, and only the quiz name', async () => {
    const repository = createIncidentRepository({ query, getCourseBySlug: (slug) => createMarketplaceRepository({ query }).getPublishedCourseBySlug(slug) })
    const incident = await repository.getPublishedIncident('made-up-newer-incident')
    expect(incident?.video).toMatchObject({ id: newer.lessons.video, lessonType: 'video', assetPath: 'learning/fixture/video.mp4', captionPath: 'learning/made-up/captions.vtt' })
    expect(incident?.article).toMatchObject({ id: articleAfterVideo, articleBody: ARTICLE })
    expect(incident?.quiz).toEqual({ lessonId: newer.lessons.quiz, title: 'Knowledge check' })
    expect(JSON.stringify(incident)).not.toContain('Which document comes first?')
    expect(incident?.facts).toMatchObject({ incidentType: 'Engine room fire', place: 'Mobile, USA', result: 'No injuries' })
    expect(await repository.getPublishedIncident('made-up-real-course')).toBeNull()

    // Captions, members only: any signed-in member (not enrolled) reads an incident's captions; signed out, never,
    // not even with the lesson's "Free preview" ticked. A real course keeps its rules: closed to a non-enrolled member
    // with Free preview off, open to anyone with it on.
    const captions = createCaptionRepository({ query })
    const member = await createProfile(db.query, 'Learner Member')
    expect(await captions.captionPathForViewer(newer.lessons.video, null)).toBeNull()
    expect(await captions.captionPathForViewer(newer.lessons.video, member)).toBe('learning/made-up/captions.vtt')
    expect(await captions.incidentCaptionPath(newer.lessons.video)).toBe('learning/made-up/captions.vtt')
    await db.query(`update public.learning_lessons set is_preview = true where id = $1`, [newer.lessons.video])
    expect(await captions.captionPathForViewer(newer.lessons.video, null)).toBeNull()
    expect(await captions.captionPathForViewer(newer.lessons.video, member)).toBe('learning/made-up/captions.vtt')
    await db.query(`update public.learning_lessons set is_preview = false where id = $1`, [newer.lessons.video])
    await db.query(`update public.learning_lessons set caption_path = 'learning/made-up/course.vtt', is_preview = false where id = $1`, [course.lessons.video])
    expect(await captions.captionPathForViewer(course.lessons.video, null)).toBeNull()
    expect(await captions.captionPathForViewer(course.lessons.video, member)).toBeNull()
    expect(await captions.incidentCaptionPath(course.lessons.video)).toBeNull()
    await db.query(`update public.learning_lessons set is_preview = true where id = $1`, [course.lessons.video])
    expect(await captions.captionPathForViewer(course.lessons.video, null)).toBe('learning/made-up/course.vtt')
    await db.query(`update public.learning_lessons set is_preview = false where id = $1`, [course.lessons.video])

    // An unpublished (draft) incident is not open, not even to a member or a signed address.
    await db.query(`update public.learning_courses set status = 'draft' where id = $1`, [older.courseId])
    expect(await repository.getPublishedIncident('made-up-older-incident')).toBeNull()
    expect(await repository.getPublishedIncidentSummary('made-up-older-incident')).toBeNull()
    expect(await captions.captionPathForViewer(older.lessons.video, null)).toBeNull()
    expect(await captions.captionPathForViewer(older.lessons.video, member)).toBeNull()
    expect(await captions.incidentCaptionPath(older.lessons.video)).toBeNull()
    await db.query(`update public.learning_courses set status = 'published' where id = $1`, [older.courseId])
  }, 60_000)

  it('enrol silently (no notice, no email), keep an existing result, and issue no certificate (no completion notice), while a real course still notifies (named test 3)', async () => {
    const enrollments = createEnrollmentRepository({ query })
    const learnerId = await createProfile(db.query, 'Learner Incident')
    await enrollments.enrollFreeCourse(learnerId, newer.courseId)
    expect(await db.query(`select 1 from public.notifications where recipient_id = $1`, [learnerId])).toHaveLength(0)
    expect(await db.query(`select 1 from public.learning_notification_emails where recipient_id = $1`, [learnerId])).toHaveLength(0)
    await enrollments.enrollFreeCourse(learnerId, course.courseId)
    expect(await db.query(`select notification_type::text as type from public.notifications where recipient_id = $1`, [learnerId])).toEqual([{ type: 'learning_enrolled' }])

    // Someone enrolled before keeps their progress and quiz result; the incident's "Continue" card is never shown.
    const { learnerId: earlier, enrollmentId } = await enrollLearner(db.query, newer.courseId, 'Learner Earlier')
    await completeLessons(db.query, enrollmentId, [newer.lessons.video])
    const fixtureQuiz = newer.quiz!
    await recordQuizAttempt(db.query, { quizId: fixtureQuiz.quizId, enrollmentId, learnerId: earlier, answers: [{ questionId: fixtureQuiz.questionIds[0]!, optionId: fixtureQuiz.optionIds[0]![0]!, correctOptionId: fixtureQuiz.optionIds[0]![0]! }] })
    const quiz = await createLearnerQuizRepository({ query, transaction: db.transaction }).getQuizForLearner(earlier, 'made-up-newer-incident', newer.lessons.quiz)
    expect(quiz?.attemptHistory?.[0]).toMatchObject({ score: 1, totalQuestions: 1, passed: true })
    expect(await createIncidentRepository({ query }).memberQuizAccess(earlier, newer.courseId)).toBe('open')
    expect(await createIncidentRepository({ query }).memberQuizAccess(await createProfile(db.query, 'Nobody'), newer.courseId)).toBeNull()
    expect(await createLearnerHomeRepository({ query }).getResumeCourse(earlier)).toBeNull()

    // Finishing every lesson issues no certificate for an incident.
    const ids = (await db.query(`select lesson.id from public.learning_lessons lesson where lesson.section_id = any($1::uuid[])`, [newer.sectionIds])).map((row) => row.id as string)
    await completeLessons(db.query, enrollmentId, ids)
    await db.query(`update public.learning_enrollments set status = 'completed', completed_at = now() where id = $1`, [enrollmentId])
    const certificates = createCertificateRepository({ query, transaction: db.transaction })
    expect(await certificates.ensureCertificateForEnrollment(earlier, enrollmentId).catch(() => null)).toBeNull()
    expect(await db.query(`select 1 from public.learning_certificates where enrollment_id = $1`, [enrollmentId])).toHaveLength(0)
    // The same steps on a real course issue one, so the incident rule is what stops it.
    const real = await enrollLearner(db.query, course.courseId, 'Learner Real Course')
    const realIds = (await db.query(`select lesson.id from public.learning_lessons lesson where lesson.section_id = any($1::uuid[])`, [course.sectionIds])).map((row) => row.id as string)
    await completeLessons(db.query, real.enrollmentId, realIds)
    await db.query(`update public.learning_enrollments set status = 'completed', completed_at = now() where id = $1`, [real.enrollmentId])
    expect(await certificates.ensureCertificateForEnrollment(real.learnerId, real.enrollmentId)).toBeTruthy()
  }, 120_000)

  it('send no reminder digest (released lessons) for an incident, while a real course still sends one (named test 3, reminders)', async () => {
    const onIncident = await enrollLearner(db.query, newer.courseId, 'Learner Reminder Incident', 2)
    const onCourse = await enrollLearner(db.query, course.courseId, 'Learner Reminder Course', 2)
    for (const lessonId of [newer.lessons.checklist, course.lessons.checklist]) {
      await db.query(`update public.learning_lessons set release_mode = 'scheduled', release_at = now() - interval '1 hour', drip_delay_days = null where id = $1`, [lessonId])
    }
    await sweepReleasedLessons(db.transaction)
    await sweepExpiringCertificates(db.transaction)
    const kinds = async (learnerId: string) => (await db.query(`select notification_type::text as type from public.notifications where recipient_id = $1`, [learnerId])).map((row) => row.type)
    expect(await kinds(onIncident.learnerId)).toEqual([])
    expect(await db.query(`select 1 from public.learning_notification_emails where recipient_id = $1`, [onIncident.learnerId])).toHaveLength(0)
    expect(await kinds(onCourse.learnerId)).toEqual(['learning_lessons_released'])
  }, 60_000)

  it('are labelled "Incident Investigation" in site search and open their own page; a real course stays a course', async () => {
    const viewer = await createProfile(db.query, 'Search Viewer')
    const search = createSearchRepository({ transaction: (work) => work(query as never) })
    const incidents = await search.search({ viewerId: viewer, query: 'made-up incident', limits: { course: 5 } })
    const incident = incidents.find((hit) => hit.slug === 'made-up-newer-incident')
    expect(incident).toMatchObject({ kind: 'course', incident: true, subtitle: 'Incident Investigation' })
    expect(hrefFor(incident!)).toBe('/learn/incidents/made-up-newer-incident')
    const courses = await search.search({ viewerId: viewer, query: 'ballast', limits: { course: 5 } })
    const real = courses.find((hit) => hit.slug === 'made-up-real-course')
    expect(real?.incident).toBeUndefined()
    expect(hrefFor(real!)).toBe('/learn/courses/made-up-real-course')
  }, 60_000)

  it('ignore an incident lesson\'s "Free preview" mark everywhere signed out (members only), while a real course keeps its Free preview', async () => {
    // The owner's case: the incident's video and its article both marked "Free preview".
    await db.query(`update public.learning_lessons set is_preview = true where id = any($1::uuid[])`, [[newer.lessons.video, articleAfterVideo]])
    const publicCourses = createPublicCourseRepository({ query })
    const captions = createCaptionRepository({ query })
    const repository = createIncidentRepository({ query, getCourseBySlug: (slug) => createMarketplaceRepository({ query }).getPublishedCourseBySlug(slug) })
    try {
      // The old preview page's read (/learn/courses/<slug>/preview/<id>): nothing for an incident's video or article.
      expect(await publicCourses.getPreviewLesson('made-up-newer-incident', newer.lessons.video)).toBeNull()
      expect(await publicCourses.getPreviewLesson('made-up-newer-incident', articleAfterVideo)).toBeNull()
      // The public outline offers no preview of an incident's material.
      const outline = (await publicCourses.getPublicCurriculum(newer.courseId)).flatMap((section) => section.lessons)
      expect(outline.length).toBeGreaterThan(0)
      expect(outline.filter((lesson) => lesson.preview)).toEqual([])
      // Captions: signed out nothing.
      expect(await captions.captionPathForViewer(newer.lessons.video, null)).toBeNull()
      // What the signed-out incident page reads: the course row and key facts, no video address, caption or article.
      const summary = JSON.stringify(await repository.getPublishedIncidentSummary('made-up-newer-incident'))
      for (const secret of ['learning/fixture/video.mp4', 'learning/made-up/captions.vtt', 'Timeline: 0412', 'Correction: the video says', newer.lessons.video, articleAfterVideo]) {
        expect(summary).not.toContain(secret)
      }
      // A signed-in member still gets everything.
      const member = await repository.getPublishedIncident('made-up-newer-incident')
      expect(member?.video?.assetPath).toBe('learning/fixture/video.mp4')
      expect(member?.article?.articleBody).toBe(ARTICLE)

      // A real course keeps its Free preview exactly as before: the preview, the outline mark and the captions.
      await db.query(`update public.learning_lessons set is_preview = true, caption_path = 'learning/made-up/course.vtt' where id = $1`, [course.lessons.video])
      expect((await publicCourses.getPreviewLesson('made-up-real-course', course.lessons.video))?.lesson).toMatchObject({ id: course.lessons.video, assetPath: 'learning/fixture/video.mp4' })
      const realOutline = (await publicCourses.getPublicCurriculum(course.courseId)).flatMap((section) => section.lessons)
      expect(realOutline.find((lesson) => lesson.id === course.lessons.video)?.preview).toBe(true)
      expect(await captions.captionPathForViewer(course.lessons.video, null)).toBe('learning/made-up/course.vtt')
    } finally {
      await db.query(`update public.learning_lessons set is_preview = false where id = any($1::uuid[])`, [[newer.lessons.video, articleAfterVideo, course.lessons.video]])
    }
  }, 60_000)
})
