import type { Metadata } from 'next'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { MainLandmark } from '@/components/layout/main-landmark'
import { jsonLdScript } from '@/components/marketing/faq/faq-data'
import Link from '@/components/navigation/intent-link'
import { CourseCard } from '@/features/learning/components/course-card'
import { loadCourseCardFacts } from '@/features/learning/course-card-facts'
import { INCIDENT_INVESTIGATION_CATEGORY } from '@/features/learning/course-categories'
import { courseListJsonLd, incidentInvestigationMetadata, INCIDENT_INVESTIGATION_TITLE } from '@/features/learning/course-seo'
import { marketplaceRepository } from '@/features/learning/marketplace-repository'

/** Public: every published Incident Investigation course, newest first. Open to everyone; indexable once it has a course. */
// Courses are read on each visit, so a new one shows without a deploy.
export const dynamic = 'force-dynamic'

/** Newest first, from the shared catalogue cache (the page and its metadata read it once). */
function listIncidentCourses() {
  return marketplaceRepository.listPublishedCourses({ category: INCIDENT_INVESTIGATION_CATEGORY })
}

export async function generateMetadata(): Promise<Metadata> {
  return incidentInvestigationMetadata((await listIncidentCourses()).length > 0)
}

export default async function IncidentInvestigationPage() {
  const courses = await listIncidentCourses()
  const { listPriceSales, videoFacts } = await loadCourseCardFacts(courses)

  return (
    <MainLandmark className="mx-auto w-full max-w-page-wide px-4 py-6 max-md:px-0 max-md:py-0 sm:px-6 lg:px-8">
      {courses.length ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(courseListJsonLd(INCIDENT_INVESTIGATION_TITLE, courses)) }} />
      ) : null}
      <Link href="/learn" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-bold text-ocean-700 hover:underline">
        <ArrowLeft aria-hidden="true" className="size-4" /> All courses
      </Link>
      <header className="mt-1 max-w-3xl">
        <h1 className="text-page-title font-bold text-navy-950">{INCIDENT_INVESTIGATION_TITLE}</h1>
        <p className="mt-2 text-base leading-7 text-muted">
          Each course looks at one maritime incident in one or two short videos: what happened, why it happened and what you can do differently on board. They are based on published official reports. The aim is to learn, not to blame.
        </p>
      </header>

      {courses.length ? (
        <section aria-labelledby="incident-list-heading" className="mt-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="incident-list-heading" className="text-section-title font-bold text-navy-950 max-md:text-card-title">Newest first</h2>
            <p className="text-sm font-semibold text-muted">{courses.length} {courses.length === 1 ? 'course' : 'courses'}</p>
          </div>
          <div className="mt-4 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {courses.map((course) => <CourseCard key={course.id} course={course} listPriceSales={listPriceSales} videos={videoFacts.get(course.id)} />)}
          </div>
        </section>
      ) : (
        <div className="mt-6 rounded-[1.5rem] border border-mist-200 bg-white p-8 text-center sm:p-10">
          <h2 className="text-xl font-bold text-navy-950">The first courses are on their way.</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-muted">New courses appear here once Sea N Shore has reviewed them.</p>
          <Link href="/learn" className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl bg-navy-950 px-4 text-sm font-bold text-white transition hover:bg-navy-900">
            Browse all courses <ArrowRight aria-hidden="true" className="size-4" />
          </Link>
        </div>
      )}
    </MainLandmark>
  )
}
