import { isIncidentInvestigation } from './course-categories'
import { coursePageRepository } from './course-page-repository'
import { coursePrice, type ListPriceSale } from './course-pricing'
import type { CourseVideoFacts } from './course-videos'
import type { MarketplaceCourse } from './marketplace-repository'

/**
 * What the course cards of one page need besides the courses: evidence for struck-through prices (Round H, H7) and,
 * for Incident Investigation courses, their videos. At most one read-only query each; a card works without them.
 */
export async function loadCourseCardFacts(courses: readonly MarketplaceCourse[]): Promise<{
  listPriceSales: ListPriceSale[]
  videoFacts: Map<string, CourseVideoFacts>
}> {
  const discounted = courses.filter((course) => coursePrice(course)?.discountPriceMinor != null).map((course) => course.id)
  const incidents = courses.filter(isIncidentInvestigation).map((course) => course.id)
  const [listPriceSales, videoFacts] = await Promise.all([
    discounted.length ? coursePageRepository.listRecentListPriceSales(discounted).catch(() => []) : [],
    incidents.length ? coursePageRepository.listCourseVideoFacts(incidents).catch(() => new Map<string, CourseVideoFacts>()) : new Map<string, CourseVideoFacts>(),
  ])
  return { listPriceSales, videoFacts }
}
