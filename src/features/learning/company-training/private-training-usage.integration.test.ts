import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createActiveMentor, createProfile, createPublishedCourse } from '../learning-test-fixtures'
import { createPrivateTrainingUsageRepository } from './private-training-usage'
import { PRIVATE_TRAINING_CONSENT_VERSION, VideoHoursLimitError, videoHoursLimitMessage } from './private-training-rules'

/**
 * Company private training, part 4 (owner, 29 Dec 2026): an organization's usage numbers and the video hours limit on
 * new videos, against a real database. Placeholder names and example.test addresses only.
 */

let db: TestDatabase
let sequence = 0

beforeAll(async () => {
  db = await createTestDatabase()
}, 180_000)

afterAll(async () => {
  await db?.close()
})

const usage = () => createPrivateTrainingUsageRepository({ query: db.query })

async function organization(options: { videoHoursLimit?: number | null } = {}) {
  sequence += 1
  const owner = await createProfile(db.query, 'Placeholder Org Owner')
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, 'Placeholder Marine Org', $2, true) returning id`,
    [`placeholder-usage-org-${sequence}`, owner],
  )
  const companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [companyId, owner])
  if (options.videoHoursLimit !== null) {
    await db.query(
      `insert into public.company_private_training (company_id, enabled, ends_at, staff_limit, video_hours_limit)
       values ($1, true, now() + interval '1 year', 100, $2)`,
      [companyId, options.videoHoursLimit ?? 2],
    )
  }
  return { companyId, owner }
}

/** A published, free course of the organization, staff only unless `staffOnly` is false. */
async function course(org: { companyId: string; owner: string }, options: { staffOnly?: boolean; status?: string } = {}) {
  const trainer = await createActiveMentor(db.query)
  const created = await createPublishedCourse(db.query, trainer)
  const staffOnly = options.staffOnly ?? true
  await db.query(
    `update public.learning_courses
     set company_id = $2, mentor_id = null, created_by_user_id = $3, access_type = 'free', price_minor = 0,
         staff_only = $4, audience = case when $4 then 'staff' else 'everyone' end, status = $5
     where id = $1`,
    [created.courseId, org.companyId, org.owner, staffOnly, options.status ?? 'published'],
  )
  return created
}

function videoPath(org: { owner: string }, courseId: string, label: string) {
  return `learning/${org.owner}/${courseId}/lesson_video/${label}.mp4`
}

async function rendition(sourcePath: string, durationSeconds: number | null, status = 'ready') {
  await db.query(
    `insert into public.learning_media_renditions (source_path, kind, status, duration_seconds, ready_at)
     values ($1, $2, $3, $4, case when $3 = 'ready' then now() end)
     on conflict (source_path) do update set status = excluded.status, duration_seconds = excluded.duration_seconds`,
    [sourcePath, sourcePath.includes('/course_trailer/') ? 'course_trailer' : 'lesson_video', status, durationSeconds],
  )
}

/** Points the fixture course's video lesson at a stored file with a converted length. */
async function lessonVideo(org: { owner: string }, created: Awaited<ReturnType<typeof course>>, label: string, seconds: number | null, status = 'ready') {
  const path = videoPath(org, created.courseId, label)
  await db.query(`update public.learning_lessons set asset_path = $2 where id = $1`, [created.lessons.video, path])
  await rendition(path, seconds, status)
  return path
}

let lessonPosition = 100

async function addVideoLesson(sectionId: string, path: string, statedSeconds: number | null = null) {
  lessonPosition += 1
  const [row] = await db.query(
    `insert into public.learning_lessons (section_id, position, title, lesson_type, completion_rule, asset_path, duration_seconds)
     values ($1, $4, 'Extra video', 'video', 'manual', $2, $3) returning id`,
    [sectionId, path, statedSeconds, lessonPosition],
  )
  return String(row!.id)
}

async function draftRevision(liveCourseId: string) {
  const [row] = await db.query(
    `insert into public.learning_courses (company_id, created_by_user_id, slug, title, description, category, level, access_type, price_minor, currency, status, revision_of_course_id)
     select company_id, created_by_user_id, slug || '-rev', title, description, category, level, access_type, price_minor, currency, 'draft', id
     from public.learning_courses where id = $1 returning id`,
    [liveCourseId],
  )
  const revisionId = String(row!.id)
  const [section] = await db.query(
    `insert into public.learning_course_sections (course_id, title, position) values ($1, 'Revision section', 0) returning id`,
    [revisionId],
  )
  return { revisionId, sectionId: String(section!.id) }
}

async function staffMember(companyId: string, status: 'active' | 'withdrawn' | 'removed') {
  const profileId = await createProfile(db.query, 'Placeholder Crew Member')
  await db.query(
    `insert into public.company_training_learners (company_id, profile_id, status, consent_version, consented_at, withdrawn_at, removed_at)
     values ($1, $2, $3, $4, now(), case when $3 = 'withdrawn' then now() end, case when $3 = 'removed' then now() end)`,
    [companyId, profileId, status, PRIVATE_TRAINING_CONSENT_VERSION],
  )
  return profileId
}

async function invitation(companyId: string, invitedBy: string, email: string, status = 'pending', expiresIn = '30 days') {
  await db.query(
    `insert into public.company_training_invitations (company_id, email, invited_by, status, expires_at)
     values ($1, $2, $3, $4, now() + $5::interval)`,
    [companyId, email, invitedBy, status, expiresIn],
  )
}

async function enrol(courseId: string) {
  const learnerId = await createProfile(db.query, 'Placeholder Crew Member')
  const [row] = await db.query(
    `insert into public.learning_enrollments (course_id, learner_id, enrollment_source, status, enrolled_at)
     values ($1, $2, 'free', 'active', now()) returning id`,
    [courseId, learnerId],
  )
  return String(row!.id)
}

async function watched(enrollmentId: string, lessonId: string, seconds: number, updatedAt: string | null = null) {
  await db.query(
    `insert into public.learning_progress (enrollment_id, lesson_id, watched_seconds, viewed_at, updated_at)
     values ($1, $2, $3, now(), coalesce($4::timestamptz, now()))`,
    [enrollmentId, lessonId, seconds, updatedAt],
  )
}

describe('staff used', () => {
  it('counts active and withdrawn staff and unexpired pending invitations, as the invitation limit does', async () => {
    const org = await organization()
    const other = await organization()
    await staffMember(org.companyId, 'active')
    await staffMember(org.companyId, 'active')
    await staffMember(org.companyId, 'withdrawn')
    await staffMember(org.companyId, 'removed')
    await invitation(org.companyId, org.owner, 'crew-001@example.test')
    await invitation(org.companyId, org.owner, 'crew-002@example.test', 'pending', '-1 day')
    await invitation(org.companyId, org.owner, 'crew-003@example.test', 'cancelled')
    await invitation(org.companyId, org.owner, 'crew-004@example.test', 'declined')
    await staffMember(other.companyId, 'active')
    await invitation(other.companyId, other.owner, 'crew-005@example.test')

    expect(await usage().staffUsed(org.companyId)).toBe(4)
    expect(await usage().staffUsed(other.companyId)).toBe(2)
  }, 120_000)
})

describe('active courses', () => {
  it('counts live published courses only: archived, draft, removed and draft revisions do not count', async () => {
    const org = await organization()
    const other = await organization()
    const published = await course(org)
    await course(org, { staffOnly: false })
    await course(org, { status: 'archived' })
    await course(org, { status: 'draft' })
    const removed = await course(org, { staffOnly: false })
    await db.query(`update public.learning_courses set removed_at = now() where id = $1`, [removed.courseId])
    await draftRevision(published.courseId)
    await course(other)

    expect(await usage().activeCourses(org.companyId)).toBe(2)
    expect(await usage().activeCourses(other.companyId)).toBe(1)
  }, 120_000)
})

describe('video seconds', () => {
  it('adds converted lesson videos and trailers of staff-only courses, each file once', async () => {
    const org = await organization()
    const first = await course(org)
    const second = await course(org)
    const shared = await lessonVideo(org, first, 'shared', 1200)
    // The same stored file in another lesson, another course and a draft revision still counts once.
    await addVideoLesson(first.sectionIds[1]!, shared)
    await addVideoLesson(second.sectionIds[0]!, shared)
    const revision = await draftRevision(first.courseId)
    await addVideoLesson(revision.sectionId, shared)
    await lessonVideo(org, second, 'second', 600)
    // A trailer of a staff-only course counts.
    const trailer = `learning/${org.owner}/${second.courseId}/course_trailer/trailer.mp4`
    await db.query(`update public.learning_courses set trailer_path = $2 where id = $1`, [second.courseId, trailer])
    await rendition(trailer, 60)
    // A new video added only in a draft revision counts (it is still the organization's staff course).
    const revisionOnly = videoPath(org, revision.revisionId, 'revision-only')
    await addVideoLesson(revision.sectionId, revisionOnly)
    await rendition(revisionOnly, 300)

    expect((await usage().videoSeconds(org.companyId)).converted).toBe(1200 + 600 + 60 + 300)
  }, 120_000)

  it('leaves out public courses, removed lessons, videos not converted yet and other organizations', async () => {
    const org = await organization()
    const other = await organization()
    const staffCourse = await course(org)
    const publicCourse = await course(org, { staffOnly: false })
    await lessonVideo(org, staffCourse, 'kept', 900)
    await lessonVideo(org, publicCourse, 'public', 5000)
    const removedPath = videoPath(org, staffCourse.courseId, 'removed')
    const removedLesson = await addVideoLesson(staffCourse.sectionIds[0]!, removedPath)
    await rendition(removedPath, 700)
    await db.query(`update public.learning_lessons set removed_at = now(), is_published = false where id = $1`, [removedLesson])
    const waiting = videoPath(org, staffCourse.courseId, 'waiting')
    await addVideoLesson(staffCourse.sectionIds[1]!, waiting, 400)
    await rendition(waiting, null, 'queued')
    const otherCourse = await course(other)
    await lessonVideo(other, otherCourse, 'other', 3000)

    const video = await usage().videoSeconds(org.companyId)
    expect(video.converted).toBe(900)
    // The stated length of a video still waiting for conversion is kept apart (the limit counts it; the usage view does not).
    expect(video.waiting).toBe(400)
    expect((await usage().usage(org.companyId)).videoSeconds).toBe(900)
  }, 120_000)
})

describe('viewing seconds', () => {
  it('adds watched time on staff-only courses, in total and on lessons watched this month', async () => {
    const org = await organization()
    const staffCourse = await course(org)
    const publicCourse = await course(org, { staffOnly: false })
    const first = await enrol(staffCourse.courseId)
    const second = await enrol(staffCourse.courseId)
    await watched(first, staffCourse.lessons.video!, 500)
    await watched(second, staffCourse.lessons.video!, 300, new Date(Date.UTC(2020, 0, 15)).toISOString())
    await watched(await enrol(publicCourse.courseId), publicCourse.lessons.video!, 999)

    expect(await usage().viewingSeconds(org.companyId)).toEqual({ thisMonth: 500, total: 800 })
  }, 120_000)
})

describe('the video hours limit on new videos', () => {
  it('refuses a new video once the organization has used its video hours, with the plain message', async () => {
    const org = await organization({ videoHoursLimit: 1 })
    const staffCourse = await course(org)
    await lessonVideo(org, staffCourse, 'full', 3600)

    const refusal = await usage().assertVideoHoursRoom(staffCourse.courseId, null).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(VideoHoursLimitError)
    expect((refusal as VideoHoursLimitError).userMessage).toBe(
      'Your organization has used 1 of its 1 video hours for staff training. Remove old videos or ask Sea N Shore to raise the limit.',
    )
    // A draft revision of the course is checked the same way.
    const revision = await draftRevision(staffCourse.courseId)
    await expect(usage().assertVideoHoursRoom(revision.revisionId, 60)).rejects.toBeInstanceOf(VideoHoursLimitError)
  }, 120_000)

  it('refuses a video whose known length would pass the limit, and lets one that fits through', async () => {
    const org = await organization({ videoHoursLimit: 2 })
    const staffCourse = await course(org)
    await lessonVideo(org, staffCourse, 'half', 5400)

    await expect(usage().assertVideoHoursRoom(staffCourse.courseId, 1800)).resolves.toBeUndefined()
    await expect(usage().assertVideoHoursRoom(staffCourse.courseId, 1801)).rejects.toMatchObject({ userMessage: videoHoursLimitMessage(5400, 2) })
    // Without a length, room is left.
    await expect(usage().assertVideoHoursRoom(staffCourse.courseId, null)).resolves.toBeUndefined()
  }, 120_000)

  it('counts the stated length of videos still waiting for conversion', async () => {
    const org = await organization({ videoHoursLimit: 1 })
    const staffCourse = await course(org)
    const waiting = videoPath(org, staffCourse.courseId, 'waiting')
    await addVideoLesson(staffCourse.sectionIds[0]!, waiting, 3000)
    await rendition(waiting, null, 'queued')

    await expect(usage().assertVideoHoursRoom(staffCourse.courseId, 700)).rejects.toBeInstanceOf(VideoHoursLimitError)
    await expect(usage().assertVideoHoursRoom(staffCourse.courseId, 600)).resolves.toBeUndefined()
  }, 120_000)

  it('never touches public courses, organizations without a limit or other organizations', async () => {
    const org = await organization({ videoHoursLimit: 1 })
    const staffCourse = await course(org)
    await lessonVideo(org, staffCourse, 'full', 4000)
    const publicCourse = await course(org, { staffOnly: false })
    const unlimited = await organization({ videoHoursLimit: null })
    const unlimitedCourse = await course({ ...unlimited }, { staffOnly: false })
    const other = await organization({ videoHoursLimit: 1 })
    const otherCourse = await course(other)

    await expect(usage().assertVideoHoursRoom(publicCourse.courseId, 99_999)).resolves.toBeUndefined()
    await expect(usage().assertVideoHoursRoom(unlimitedCourse.courseId, 99_999)).resolves.toBeUndefined()
    await expect(usage().assertVideoHoursRoom(otherCourse.courseId, 3600)).resolves.toBeUndefined()
    // A personal (non-organization) course is never checked.
    const trainer = await createActiveMentor(db.query)
    const personal = await createPublishedCourse(db.query, trainer)
    await expect(usage().assertVideoHoursRoom(personal.courseId, 99_999)).resolves.toBeUndefined()
  }, 120_000)

  it('leaves videos already in the course as they are when the limit is passed', async () => {
    const org = await organization({ videoHoursLimit: 1 })
    const staffCourse = await course(org)
    const path = await lessonVideo(org, staffCourse, 'over', 7200)

    await expect(usage().assertVideoHoursRoom(staffCourse.courseId, null)).rejects.toBeInstanceOf(VideoHoursLimitError)

    const [lesson] = await db.query(`select asset_path, removed_at from public.learning_lessons where id = $1`, [staffCourse.lessons.video])
    expect(lesson).toEqual({ asset_path: path, removed_at: null })
    const [stored] = await db.query(`select status, duration_seconds from public.learning_media_renditions where source_path = $1`, [path])
    expect(stored).toEqual({ status: 'ready', duration_seconds: 7200 })
    expect((await usage().usage(org.companyId)).videoSeconds).toBe(7200)
  }, 120_000)
})
