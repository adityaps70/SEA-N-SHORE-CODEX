import { MainLandmark } from '@/components/layout/main-landmark'
import type { Metadata } from 'next'
// Round P3: prefetch on intent only (viewport prefetch of these links cost thousands of requests).
import Link from '@/components/navigation/intent-link'
import { ArrowRight, BookOpen, ChevronDown, GraduationCap, LogIn, Search } from 'lucide-react'
import { getAccessContext } from '@/features/access/server'
import { getVerifiedUser } from '@/features/auth/queries'
import { DismissibleSuggestion } from '@/features/ranking/components/dismissible-suggestion'
import { getRecommendedCourses } from '@/features/ranking/course-suggestions'
import { permanentRedirect } from 'next/navigation'
import { INCIDENTS_PATH, isIncidentInvestigation, PUBLIC_COURSE_CATEGORIES } from '@/features/learning/course-categories'
import { IncidentCard } from '@/features/learning/components/incident-card'
import { incidentRepository, type IncidentCardData } from '@/features/learning/incident-repository'
import { authHrefWithReturn } from '@/lib/auth/return-path'
import { loadCourseCardFacts } from '@/features/learning/course-card-facts'
import { catalogueMetadata } from '@/features/learning/course-seo'
import { marketplaceRepository } from '@/features/learning/marketplace-repository'
import { CourseCard } from '@/features/learning/components/course-card'
import { learningRepository } from '@/features/learning/repository'
import { organizationRepository } from '@/features/organizations/repository'

// Public: anyone can browse the catalogue. Signed-in members also get My learning and Studio links.
export const metadata: Metadata = catalogueMetadata()

/** Round 8 phone chips: 32px+ tall, selected = navy-950 filled. */
const PHONE_CHIP_CLASS = 'inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-mist-300 bg-white px-3.5 text-sm font-semibold text-navy-900 transition hover:bg-mist-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ocean-500'
const PHONE_CHIP_ACTIVE_CLASS = '!border-navy-950 !bg-navy-950 !text-white'

/** Incidents (owner's mockup, 26 Dec): the newest four on Learn, then "See all". */
const INCIDENT_ROW_SIZE = 4

/** Learn's tabs, kept in the address (?tab=). My learning is its own page. */
const LEARN_TABS = ['all', 'incidents', 'courses'] as const
type LearnTab = (typeof LEARN_TABS)[number]

/** Owner's mockup: pill tabs, the active one navy with white text, the others outlined. */
const TAB_CLASS = 'inline-flex min-h-10 shrink-0 items-center whitespace-nowrap rounded-full border border-mist-300 bg-white px-4 text-sm font-semibold text-navy-900 transition hover:bg-mist-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ocean-500'
const TAB_ACTIVE_CLASS = '!border-navy-950 !bg-navy-950 !text-white'

type LearnSearchParams = {
  category?: string | string[]
  search?: string | string[]
  tab?: string | string[]
}

type LearnPageProps = {
  searchParams: Promise<LearnSearchParams>
}

function normalizeParam(value: string | string[] | undefined) {
  const first = Array.isArray(value) ? value[0] : value
  return first?.trim() || null
}

export default async function LearnPage({ searchParams }: LearnPageProps) {
  const params = await searchParams
  const category = normalizeParam(params.category)
  const search = normalizeParam(params.search)
  const requestedTab = normalizeParam(params.tab)
  const tab: LearnTab = (LEARN_TABS as readonly string[]).includes(requestedTab ?? '') ? requestedTab as LearnTab : 'all'
  // Incidents are no longer a course category: an old ?category=Incident Investigation link opens Incidents.
  if (category && isIncidentInvestigation({ category })) permanentRedirect(INCIDENTS_PATH)
  const user = await getVerifiedUser()
  const showCourses = tab !== 'incidents'
  // A category is a course filter, so it hides Incidents; a search also looks through incidents.
  const showIncidents = tab !== 'courses' && !category
  const [listedCourses, mentorState, access, organizations, recommended, incidents] = await Promise.all([
    showCourses ? marketplaceRepository.listPublishedCourses({ category, search }) : Promise.resolve([]),
    user ? learningRepository.getMentorApplicationState(user.id) : null,
    user ? getAccessContext(user.id) : null,
    user ? organizationRepository.listUserOrganizations(user.id) : [],
    // Round G (G5): a personal row for signed-in members when ranking_settings.suggestions is on.
    showCourses && !category && !search ? getRecommendedCourses(user?.id ?? null).catch(() => null) : Promise.resolve(null),
    showIncidents ? incidentRepository.listIncidentCards({ search }).catch(() => [] as IncidentCardData[]) : Promise.resolve([] as IncidentCardData[]),
  ])
  // Incidents (owner, 26 Dec) are never shown as courses: not in the list, its count or the suggestions. The queries
  // leave them out already; this keeps it so whatever a query returns.
  const courses = listedCourses.filter((course) => !isIncidentInvestigation(course))
  const recommendedCourses = recommended?.filter((entry) => !isIncidentInvestigation(entry.course)) ?? null
  const { listPriceSales, videoFacts } = await loadCourseCardFacts([...courses, ...(recommendedCourses ?? []).map((entry) => entry.course)])
  const isActiveTrainer = mentorState?.kind === 'mentor' && mentorState.mentorStatus === 'active'
  const hasOrganizationLmsAccess = organizations.some((organization) =>
    organization.role === 'owner'
    || organization.role === 'administrator'
    || organization.role === 'lms_manager')
  const hasLearningStudio = isActiveTrainer || hasOrganizationLmsAccess
  const hasCreatorPro = access?.personalPlan === 'creator_pro'
  const hasFilters = Boolean(category || search)
  // Newest first. All: the newest four, then See all. The Incidents tab: every one.
  const shownIncidents = tab === 'incidents' ? incidents : incidents.slice(0, INCIDENT_ROW_SIZE)
  // Keep an old ?category= link selectable even if that label is no longer in the standard list.
  const publicCategories: readonly string[] = PUBLIC_COURSE_CATEGORIES
  const categoryOptions: readonly string[] = category && !publicCategories.includes(category) ? [...publicCategories, category] : publicCategories
  const teachHref = hasLearningStudio ? '/learn/studio' : '/learn/teach'
  function categoryHref(value: string | null) {
    const next = new URLSearchParams()
    if (search) next.set('search', search)
    if (value) next.set('category', value)
    if (tab === 'courses') next.set('tab', 'courses')
    const query = next.toString()
    return query ? `/learn?${query}` : '/learn'
  }
  function tabHref(value: LearnTab) {
    const next = new URLSearchParams()
    if (search) next.set('search', search)
    if (value !== 'all') next.set('tab', value)
    const query = next.toString()
    return query ? `/learn?${query}` : '/learn'
  }
  const myLearningHref = user ? '/learn/my-learning' : authHrefWithReturn('/auth/sign-in', '/learn/my-learning')

  return (
    <MainLandmark className="mx-auto w-full max-w-page-wide px-4 py-6 max-md:px-0 max-md:py-0 sm:px-6 lg:px-8">
      <section className="overflow-hidden rounded-2xl bg-navy-950 px-5 py-5 text-white shadow-md max-md:py-4 sm:px-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="max-w-3xl text-page-title font-bold max-md:text-lg">
              Learn from verified maritime professionals.
            </h1>
            <p className="mt-1.5 hidden max-w-2xl text-sm leading-6 text-white/72 md:block">
              Practical courses taught by professionals whose experience Sea N Shore has checked, and reviewed before they are published.
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-3 rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm max-md:hidden">
            {user ? (
              <Link href="/learn/my-learning" className="inline-flex items-center gap-2 rounded-lg border border-white/20 px-3 py-2 text-sm font-bold text-white transition hover:bg-white/10">
                <GraduationCap aria-hidden="true" className="size-4" /> My learning
              </Link>
            ) : (
              <Link href="/auth/sign-in" className="inline-flex items-center gap-2 rounded-lg border border-white/20 px-3 py-2 text-sm font-bold text-white transition hover:bg-white/10">
                <LogIn aria-hidden="true" className="size-4" /> Sign in
              </Link>
            )}
            {hasLearningStudio ? (
              <>
                <span className="text-white/75">Build and manage your courses</span>
                <Link href="/learn/studio" className="inline-flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm font-bold text-navy-950 transition hover:bg-teal-50">
                  Learning Studio <ArrowRight aria-hidden="true" className="size-4" />
                </Link>
              </>
            ) : (
              <>
                <span className="text-white/75" title={hasCreatorPro ? 'Your Creator Pro plan is ready for publishing once you are verified.' : 'Publishing your own courses also needs Creator Pro after verification.'}>
                  Teach what you know
                </span>
                <Link href="/learn/teach" className="inline-flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm font-bold text-navy-950 transition hover:bg-teal-50">
                  Trainer verification <ArrowRight aria-hidden="true" className="size-4" />
                </Link>
              </>
            )}
          </div>
        </div>
      </section>

      <nav aria-label="Learning sections" className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] max-md:mt-3 md:mx-0 md:px-0 [&::-webkit-scrollbar]:hidden">
        <Link href={tabHref('all')} aria-current={tab === 'all' ? 'page' : undefined} className={`${TAB_CLASS} ${tab === 'all' ? TAB_ACTIVE_CLASS : ''}`}>All</Link>
        <Link href={tabHref('incidents')} aria-current={tab === 'incidents' ? 'page' : undefined} className={`${TAB_CLASS} ${tab === 'incidents' ? TAB_ACTIVE_CLASS : ''}`}>Incident Investigation</Link>
        <Link href={tabHref('courses')} aria-current={tab === 'courses' ? 'page' : undefined} className={`${TAB_CLASS} ${tab === 'courses' ? TAB_ACTIVE_CLASS : ''}`}>Courses</Link>
        <Link href={myLearningHref} className={TAB_CLASS}>
          <GraduationCap aria-hidden="true" className="mr-1.5 size-4" /> My learning
        </Link>
        {/* Phones: the hero's Teach / Learning Studio link is hidden there, so it follows the tabs. */}
        <Link href={teachHref} className={`${TAB_CLASS} md:hidden`}>
          {hasLearningStudio ? 'Studio' : 'Teach'}
        </Link>
      </nav>

      <section className="mt-4 rounded-xl border border-mist-100 bg-white p-4 max-md:mt-3 max-md:border-0 max-md:bg-transparent max-md:p-0">
        <form action="/learn" method="get" className="flex flex-col gap-3 sm:flex-row sm:items-center">
          {tab !== 'all' ? <input type="hidden" name="tab" value={tab} /> : null}
          <div className="relative flex-1">
            <Search aria-hidden="true" className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <input aria-label={showCourses ? 'Search maritime courses' : 'Search Incident Investigation'} type="search" name="search" enterKeyHint="search" defaultValue={search ?? ''} placeholder={showCourses ? 'Search courses, skills, trainers or organizations' : 'Search Incident Investigation'} className="w-full rounded-xl border border-mist-200 bg-mist-50/60 py-3 pl-10 pr-4 text-sm font-semibold text-navy-950 outline-none transition placeholder:font-normal placeholder:text-muted focus:border-teal-400 focus:bg-white max-md:min-h-11 max-md:rounded-full max-md:bg-white max-md:py-2.5 max-md:text-[15px]" />
          </div>
          {/* Phones pick a category from the chip row below; the (hidden) select still carries it when searching. */}
          {showCourses ? (
          <label className="relative max-md:hidden sm:w-52">
            <span className="sr-only">Category</span>
            <select name="category" defaultValue={category ?? ''} className="w-full cursor-pointer appearance-none rounded-xl border border-mist-200 bg-mist-50/60 py-3 pl-4 pr-10 text-sm font-semibold text-navy-950 outline-none transition hover:border-mist-300 focus:border-teal-400 focus:bg-white">
              <option value="">All categories</option>
              {categoryOptions.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
            <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
          </label>
          ) : null}
          <button type="submit" className="cursor-pointer rounded-xl bg-navy-950 px-5 py-3 text-sm font-bold text-white transition hover:bg-navy-900 max-md:sr-only">{showCourses ? 'Search courses' : 'Search'}</button>
          {hasFilters ? <Link href={tab === 'all' ? '/learn' : `/learn?tab=${tab}`} className="px-2 py-2 text-center text-sm font-bold text-ocean-700 hover:underline max-md:hidden">Clear filters</Link> : null}
        </form>
        {showCourses ? (
        <nav aria-label="Course categories" className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] md:hidden [&::-webkit-scrollbar]:hidden">
          <Link href={categoryHref(null)} aria-current={category ? undefined : 'page'} className={`${PHONE_CHIP_CLASS} ${category ? '' : PHONE_CHIP_ACTIVE_CLASS}`}>
            All
          </Link>
          {categoryOptions.map((item) => (
            <Link key={item} href={categoryHref(item)} aria-current={item === category ? 'page' : undefined} className={`${PHONE_CHIP_CLASS} ${item === category ? PHONE_CHIP_ACTIVE_CLASS : ''}`}>
              {item}
            </Link>
          ))}
        </nav>
        ) : null}
      </section>

      {recommendedCourses?.length ? (
        <section aria-labelledby="recommended-courses-heading" className="mt-7 max-md:mt-4">
          <h2 id="recommended-courses-heading" className="text-section-title font-bold text-navy-950 max-md:text-card-title">Recommended for you</h2>
          <p className="mt-1 text-sm text-muted">From your certificates, rank and what members in your rank are taking.</p>
          <div className="mt-4 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {recommendedCourses.map(({ course, reason }) => (
              <DismissibleSuggestion key={course.id} kind="course" targetId={course.id} name={course.title}>
                <CourseCard course={course} reason={reason} listPriceSales={listPriceSales} videos={videoFacts.get(course.id)} />
              </DismissibleSuggestion>
            ))}
          </div>
        </section>
      ) : null}

      {showIncidents && (shownIncidents.length || tab === 'incidents') ? (
        <section aria-labelledby="incidents-heading" className="mt-7 max-md:mt-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id="incidents-heading" className="text-section-title font-bold text-navy-950 max-md:text-card-title">Incident Investigation</h2>
              <p className="mt-1 text-sm text-muted">Real incidents at sea, told in a few minutes.</p>
            </div>
            {tab === 'all' ? (
              <Link href={INCIDENTS_PATH} aria-label="See all of Incident Investigation" className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-bold text-ocean-700 hover:underline">
                See all <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
            ) : null}
          </div>
          {shownIncidents.length ? (
            tab === 'incidents' ? (
              <ul aria-label="Incident Investigation" className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {shownIncidents.map((incident) => <li key={incident.id}><IncidentCard incident={incident} /></li>)}
              </ul>
            ) : (
              /* Phones: one row that swipes sideways, the next card peeking in; tablets two or three; computers four. */
              <ul aria-label="Newest incidents" className="-mx-4 mt-4 flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 [scrollbar-width:none] lg:mx-0 lg:grid lg:snap-none lg:grid-cols-4 lg:overflow-visible lg:px-0 lg:pb-0 [&::-webkit-scrollbar]:hidden">
                {shownIncidents.map((incident) => (
                  <li key={incident.id} className="w-[78%] shrink-0 snap-start sm:w-[45%] md:w-[31%] lg:w-auto">
                    <IncidentCard incident={incident} />
                  </li>
                ))}
              </ul>
            )
          ) : (
            <p className="mt-4 rounded-2xl border border-mist-200 bg-white p-6 text-sm text-muted">{search ? 'No incidents match this search.' : 'No incidents published yet.'}</p>
          )}
        </section>
      ) : null}

      {showCourses ? (
      <section className="mt-7 max-md:mt-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-section-title font-bold text-navy-950 max-md:text-card-title">{hasFilters ? 'Courses matching your filters' : 'Published maritime courses'}</h2>
          </div>
          <p className="text-sm font-semibold text-muted">{courses.length} {courses.length === 1 ? 'course' : 'courses'}</p>
        </div>

        {courses.length ? (
          <div className="mt-4 grid gap-5 md:grid-cols-2 xl:grid-cols-3">{courses.map((course) => <CourseCard key={course.id} course={course} listPriceSales={listPriceSales} videos={videoFacts.get(course.id)} />)}</div>
        ) : (
          <div className="mt-4 rounded-[1.5rem] border border-dashed border-mist-200 bg-white p-8 text-center shadow-[var(--shadow-card)] sm:p-10">
            <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-teal-50 text-teal-800"><BookOpen aria-hidden="true" className="size-5" /></span>
            <h2 className="mt-4 text-xl font-bold text-navy-950">{hasFilters ? 'No published courses match these filters yet.' : 'No published courses yet.'}</h2>
            <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-muted">
              {hasFilters ? 'Try another maritime category or remove the current filters. Only courses that have completed Sea N Shore review appear here.' : 'The learning catalog is ready for reviewed maritime courses. New courses will appear here after they complete Sea N Shore quality review.'}
            </p>
            {hasFilters ? (
              <Link href="/learn" className="mt-5 inline-flex items-center gap-2 rounded-xl bg-navy-950 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-navy-900">
                Browse all courses <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
            ) : (
              <Link href="/learn/teach" className="mt-5 inline-flex items-center gap-2 rounded-xl bg-navy-950 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-navy-900">
                Teach on Sea N Shore <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
            )}
          </div>
        )}
      </section>
      ) : null}
    </MainLandmark>
  )
}
