import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { COURSE_CATEGORY_DEPARTMENTS } from '@/features/ranking/suggestion-weights'
import { normaliseTaxonomyText } from '@/features/taxonomy/maritime-taxonomy'
import { COURSE_CATEGORIES, INCIDENT_INVESTIGATION_CATEGORY, PUBLIC_COURSE_CATEGORIES } from './course-categories'
import { createCoursePageRepository } from './course-page-repository'
import { courseVideoLabel } from './course-videos'
import { createActiveMentor, createPublishedCourse } from './learning-test-fixtures'
import { createMarketplaceRepository } from './marketplace-repository'

let db: TestDatabase
const query = (text: string, values?: readonly unknown[]) => db.query(text, values as unknown[])
beforeAll(async () => { db = await createTestDatabase() }, 60_000)
afterAll(async () => { await db.close() })

describe('Incident Investigation category', () => {
  it('is in the shared (Learning Studio) list, not the public course filters, and suits departments in course suggestions', () => {
    expect(COURSE_CATEGORIES).toContain(INCIDENT_INVESTIGATION_CATEGORY)
    expect(PUBLIC_COURSE_CATEGORIES).not.toContain(INCIDENT_INVESTIGATION_CATEGORY)
    expect(PUBLIC_COURSE_CATEGORIES).toEqual(COURSE_CATEGORIES.filter((category) => category !== INCIDENT_INVESTIGATION_CATEGORY))
    expect(new Set(COURSE_CATEGORIES).size).toBe(COURSE_CATEGORIES.length)
    expect(COURSE_CATEGORY_DEPARTMENTS[normaliseTaxonomyText(INCIDENT_INVESTIGATION_CATEGORY)]).toContain('deck')
  })

  it('can be saved without a migration, and incidents list newest first in their own list, never as courses (26 Dec)', async () => {
    const mentor = await createActiveMentor(db.query)
    const ids: string[] = []
    for (const [index, slug] of ['older-incident', 'newer-incident', 'another-topic'].entries()) {
      const { courseId } = await createPublishedCourse(db.query, mentor, { slug })
      ids.push(courseId)
      await db.query(
        `update public.learning_courses set title = $2, description = 'A made-up incident for checking the list, with nothing real in it.', category = $3, is_discoverable = true, published_at = now() - make_interval(days => $4::int) where id = $1`,
        [courseId, slug, index < 2 ? INCIDENT_INVESTIGATION_CATEGORY : 'Safety', 10 - index],
      )
    }
    await db.query(`update public.learning_mentor_applications set applicant_name = 'Placeholder Trainer'`)
    const marketplace = createMarketplaceRepository({ query })
    expect((await marketplace.listPublishedIncidents()).map((course) => course.slug)).toEqual(['newer-incident', 'older-incident'])
    expect(await marketplace.listPublishedCourses({ category: INCIDENT_INVESTIGATION_CATEGORY })).toEqual([])
    expect((await marketplace.listPublishedCourses({})).map((course) => course.slug)).toEqual(['another-topic'])
  })

  it('counts published videos only, and gives a length only when every video has one', async () => {
    const mentor = await createActiveMentor(db.query)
    const { courseId, sectionIds, lessons } = await createPublishedCourse(db.query, mentor)
    const facts = async () => (await createCoursePageRepository({ query }).listCourseVideoFacts([courseId])).get(courseId)
    // One uploaded video of 10 minutes; the articles, quiz and assignment do not count.
    expect(await facts()).toEqual({ videoCount: 1, durationSeconds: 600 })

    const added = await db.query(
      `insert into public.learning_lessons (section_id, position, title, lesson_type, asset_path, completion_rule, completion_threshold)
       values ($1, 9, 'Second video', 'video', 'learning/made-up/second.mp4', 'media_percentage', 90) returning id`,
      [sectionIds[1]],
    )
    expect(await facts()).toEqual({ videoCount: 2, durationSeconds: null })
    expect(courseVideoLabel(await facts())).toBe('2 videos')

    // The length measured when the upload was prepared for streaming fills the gap.
    await db.query(`insert into public.learning_media_renditions (source_path, kind, status, duration_seconds) values ('learning/made-up/second.mp4', 'lesson_video', 'ready', 840)`)
    expect(courseVideoLabel(await facts())).toBe('2 videos · 24 min')

    await db.query(`update public.learning_lessons set is_published = false where id = $1`, [added[0]!.id])
    await db.query(`update public.learning_lessons set is_published = false, removed_at = now() where id = $1`, [lessons.video])
    expect(await facts()).toBeUndefined()
    expect(courseVideoLabel(undefined)).toBeNull()
  })
})
