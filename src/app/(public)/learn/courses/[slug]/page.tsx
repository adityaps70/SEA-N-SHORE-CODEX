import { MainLandmark } from '@/components/layout/main-landmark'
import type { Metadata } from 'next'
import { cache } from 'react'
import Image from 'next/image'
import Link from '@/components/navigation/intent-link'
import { notFound, permanentRedirect } from 'next/navigation'
import {
  ArrowLeft,
  Award,
  BadgeCheck,
  BookOpen,
  CheckCircle2,
  Clock3,
  Globe2,
  GraduationCap,
  LockKeyhole,
  LogIn,
  ShieldCheck,
  Star,
  Users,
} from 'lucide-react'
import { MobilePageBar } from '@/components/navigation/mobile-page-bar'
import { getVerifiedUser } from '@/features/auth/queries'
import { getLearnersAlsoTook } from '@/features/ranking/course-suggestions'
import { jsonLdScript } from '@/components/marketing/faq/faq-data'
import { courseJsonLd, courseMetadata } from '@/features/learning/course-seo'
import { incidentPath, isIncidentInvestigation } from '@/features/learning/course-categories'
import { authHrefWithReturn } from '@/lib/auth/return-path'
import { publicCourseRepository, type PublicCurriculumSection } from '@/features/learning/public-course-repository'
import { CourseTrailer } from '@/features/learning/components/course-trailer'
import { CourseActionBar, type CourseActionBarMode } from '@/features/learning/components/course-action-bar'
import { PageActionsSheet } from '@/features/learning/components/page-actions-sheet'
import { EnrollFreeControl } from '@/features/learning/components/enroll-free-control'
import { CoursePurchasePanel, type CoursePurchaseState } from '@/features/learning/components/course-purchase-panel'
import { coursePrice, formatCourseAmount, isPaidCourse, struckListPrice, wasListPriceCharged, type ListPriceSale } from '@/features/learning/course-pricing'
import { formatCourseDuration } from '@/features/learning/course-duration'
import { coursePageRepository, type CertificatePreviewSettings, type CoursePublisherCard as CoursePublisherCardData } from '@/features/learning/course-page-repository'
import { CoursePublisherCard } from '@/features/learning/components/course-publisher-card'
import { CertificatePreview } from '@/features/learning/components/certificate-preview'
import { createMediaImageSrc } from '@/lib/images/media-image-src'
import { loadCoursePurchaseState } from '@/features/learning/course-purchase-state'
import { batchRepository } from '@/features/learning/batches/batch-repository'
import { batchClosedReason, type CourseBatch } from '@/features/learning/batches/batch-rules'
import { CourseBatchPicker } from '@/features/learning/batches/components/course-batch-picker'
import { enrollmentRepository } from '@/features/learning/enrollment-repository'
import { marketplaceRepository, type MarketplaceCourse, type PublishedCourseOverview } from '@/features/learning/marketplace-repository'
import { CoursePublisherAvatar } from '@/features/learning/components/course-publisher-avatar'
import { splitDescription } from '@/features/learning/description'
import { lessonTypeLabel } from '@/features/learning/lesson-type-labels'
import { CurriculumAccordion, type CurriculumModuleView } from '@/features/learning/components/curriculum-accordion'
import { courseRatingRepository, type OwnerReplyView, type PublicCourseReviews } from '@/features/learning/course-rating-repository'
import { CourseReviewsSection, formatAverageRating } from '@/features/learning/components/course-reviews-section'
import { blockedReviewersAmong } from '@/features/learning/course-review-blocks'
import { reviewsShownTo } from '@/features/learning/course-review-visibility'
import { courseVideoSource } from '@/features/learning/lesson-media-source'
import type { VideoStream } from '@/features/learning/components/use-hls-stream'

type PublishedCoursePageProps = {
  params: Promise<{ slug: string }>
  /** Round D: `?batch=` is the batch chosen on a batch course. */
  searchParams?: Promise<{ batch?: string | string[] }>
}

function levelLabel(level: MarketplaceCourse['level']) {
  if (level === 'all_levels') return 'All levels'
  return `${level.charAt(0).toUpperCase()}${level.slice(1)}`
}

function formatLabel(format: MarketplaceCourse['courseFormat']) {
  if (format === 'live_cohort') return 'Live cohort'
  if (format === 'hybrid') return 'Hybrid'
  return 'Recorded'
}

/**
 * Round H (H7): the list price is struck through ("Save N%") only when the course really sold at it on
 * Sea N Shore in the last 90 days (`listPriceRecentlyCharged`); otherwise the selling price stands alone.
 */
function PriceBlock({ course, listPriceRecentlyCharged }: { course: MarketplaceCourse; listPriceRecentlyCharged: boolean }) {
  if (!isPaidCourse(course)) return <p className="mt-2 text-3xl font-extrabold tracking-tight">Free</p>
  const price = coursePrice(course)
  if (!price) return <p className="mt-2 text-3xl font-extrabold tracking-tight">{formatCourseAmount(course.priceMinor, course.currency)}</p>
  const struck = struckListPrice(price, listPriceRecentlyCharged)
  if (!struck) {
    return <p className="mt-2 text-3xl font-extrabold tracking-tight">{formatCourseAmount(price.amountMinor, price.currency)}</p>
  }
  return (
    <div className="mt-2">
      <p className="text-3xl font-extrabold tracking-tight">
        <span className="sr-only">Now </span>{formatCourseAmount(price.amountMinor, price.currency)}
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-white/60 line-through decoration-white/60">
          <span className="sr-only">Was </span>{formatCourseAmount(struck.listPriceMinor, price.currency)}
        </span>
        <span className="rounded-full bg-teal-400/15 px-2.5 py-0.5 text-xs font-bold text-teal-100">Save {struck.savePercent}%</span>
      </p>
    </div>
  )
}

/** Card on desktop; a flat full-width white band on phones. */
const PHONE_FLAT_SECTION = 'rounded-[1.5rem] border border-mist-100 bg-white p-6 shadow-[var(--shadow-card)] max-md:-mx-4 max-md:rounded-none max-md:border-x-0 max-md:p-4 max-md:shadow-none sm:p-7'

/** Round H (H7): a section with no items is left out by the page, so there is no filler copy here. */
function EvidenceList({ items }: { items: string[] }) {
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li key={item} className="flex gap-3 text-sm leading-6 text-navy-950">
          <CheckCircle2 aria-hidden="true" className="mt-1 size-4 shrink-0 text-teal-700" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  )
}

function CourseDescription({ text }: { text: string }) {
  const [intro, rest] = splitDescription(text)
  return (
    <div className="mt-5 max-w-3xl space-y-2 text-sm leading-7 text-white/66 sm:text-base">
      <p>{intro}</p>
      {rest ? (
        <details className="group">
          <summary className="cursor-pointer list-none text-sm font-bold text-teal-200 transition hover:text-white group-open:hidden">
            Read the full description
          </summary>
          <p>{rest}</p>
        </details>
      ) : null}
    </div>
  )
}

/** Trimmed, non-empty entries of a course list field (outcomes, audience, requirements). */
function filledItems(items: string[]) {
  return items.map((item) => item.trim()).filter(Boolean)
}

function priceChipLabel(course: MarketplaceCourse) {
  // The chip shows the selling price only; any struck-through price is in the Course access card.
  if (!isPaidCourse(course)) return 'Free'
  const price = coursePrice(course)
  return price ? formatCourseAmount(price.amountMinor, price.currency) : formatCourseAmount(course.priceMinor, course.currency)
}

function actionBarMode(isFree: boolean, initiallyEnrolled: boolean, purchase: CoursePurchaseState | null, completed: boolean, batchCourse = false): CourseActionBarMode | null {
  // Round D: on a batch course the learner first chooses a batch in the "Course access" card.
  if (batchCourse && !initiallyEnrolled && (isFree || purchase?.kind === 'buy')) return { kind: 'choose', label: 'Choose a batch' }
  if (isFree) return initiallyEnrolled ? { kind: 'continue', label: completed ? 'Review course' : 'Continue learning' } : { kind: 'enroll' }
  if (!purchase) return null
  if (purchase.kind === 'enrolled') return { kind: 'continue', label: purchase.completed ? 'Review course' : 'Continue learning' }
  if (purchase.kind === 'buy' && purchase.configured && !purchase.blockedMessage) {
    // Round C: a choice of plans, or a renewal, is made in the "Course access" card.
    if (purchase.renewal) return { kind: 'choose', label: 'Renew access' }
    if ((purchase.plans?.length ?? 0) > 1) return { kind: 'choose', label: 'See plans' }
    // C4: buying needs the billing state for the GST invoice, so the phone bar opens the checkout section.
    return { kind: 'choose', label: `Buy — ${purchase.priceLabel}` }
  }
  return null
}

const EMPTY_OVERVIEW: PublishedCourseOverview = { sections: [], lessonCount: 0, durationSeconds: 0, learnerCount: 0, publisher: null }
const EMPTY_REVIEWS: PublicCourseReviews = { averageRating: null, reviewCount: 0, reviews: [] }

/** Round H (H7): a scaled-down sample of the certificate, for courses that issue one. */
function CertificatePreviewSection({ settings, course }: { settings: CertificatePreviewSettings; course: MarketplaceCourse }) {
  return (
    <section aria-labelledby="certificate-preview-heading" className={PHONE_FLAT_SECTION}>
      <h2 id="certificate-preview-heading" className="flex items-center gap-2 text-section-title font-bold text-navy-950 max-md:text-lg">
        <Award aria-hidden="true" className="size-5 text-teal-700" /> Certificate
      </h2>
      <p className="mt-2 text-sm leading-6 text-muted">Complete the course to earn a certificate like this one, with your name and a verification code.</p>
      <div className="mx-auto mt-4 max-w-md">
        <CertificatePreview settings={settings} courseTitle={course.title} mentorName={course.mentorName} />
      </div>
    </section>
  )
}

/** Learning round C: the average of approved reviews, e.g. "★ 4.6 · 12 ratings". */
function RatingSummary({ reviews, className = '' }: { reviews: PublicCourseReviews; className?: string }) {
  if (!reviews.reviewCount || reviews.averageRating === null) return null
  const average = formatAverageRating(reviews.averageRating)
  return (
    <a href="#course-reviews" className={`inline-flex items-center gap-1.5 font-semibold hover:underline ${className}`}>
      <Star aria-hidden="true" className="size-4 fill-amber-400 text-amber-400" />
      <span className="sr-only">Rated </span>{average}<span className="sr-only"> out of 5</span>
      <span aria-hidden="true">·</span> {reviews.reviewCount.toLocaleString('en-IN')} {reviews.reviewCount === 1 ? 'rating' : 'ratings'}
    </a>
  )
}

/** Phone course header (round 8): cover, chips, title, trainer link and learners. */
function PhoneCourseHeader({ course, overview, trailerUrl, trailerStream = null, reviews = EMPTY_REVIEWS }: { course: MarketplaceCourse; overview: PublishedCourseOverview; trailerUrl: string | null; trailerStream?: VideoStream | null; reviews?: PublicCourseReviews }) {
  const duration = formatCourseDuration(overview.durationSeconds)
  const publisherHref = overview.publisher
    ? overview.publisher.kind === 'organization' ? `/organizations/${overview.publisher.slug}` : `/people/${overview.publisher.slug}`
    : null
  const [intro, rest] = splitDescription(course.description, 220)
  return (
    <div data-testid="phone-course-header" className="-mx-4 -mt-3 bg-white md:hidden max-md:order-1">
      <div className="relative aspect-[16/9] overflow-hidden bg-gradient-to-br from-navy-950 via-navy-900 to-teal-800">
        {trailerUrl ? (
          <CourseTrailer
            slot="phone"
            src={trailerUrl}
            stream={trailerStream}
            poster={course.thumbnailPath ? `/api/learning-media/${course.thumbnailPath}` : undefined}
            label={`${course.title} trailer`}
            className="absolute inset-0 size-full bg-navy-950 object-contain"
            fallback={course.thumbnailPath ? (
              <Image
                unoptimized
                fill
                sizes="100vw"
                src={`/api/learning-media/${course.thumbnailPath}`}
                alt={`${course.title} course cover`}
                className="object-cover"
              />
            ) : null}
          />
        ) : course.thumbnailPath ? (
          <Image
            unoptimized
            fill
            priority
            sizes="100vw"
            src={`/api/learning-media/${course.thumbnailPath}`}
            alt={`${course.title} course cover`}
            className="object-cover"
          />
        ) : (
          <span className="absolute inset-0 grid place-items-center text-teal-200">
            <BookOpen aria-hidden="true" className="size-10" />
          </span>
        )}
      </div>
      <div className="px-4 pb-4 pt-4">
        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          <span className="rounded-full bg-teal-50 px-3 py-1 text-teal-800">{priceChipLabel(course)}</span>
          {course.certificateEnabled ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-mist-100 px-3 py-1 text-navy-900">
              <Award aria-hidden="true" className="size-4" /> Certificate
            </span>
          ) : null}
          {duration ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-mist-100 px-3 py-1 text-navy-900">
              <Clock3 aria-hidden="true" className="size-4" /> <span className="sr-only">Total length </span>{duration}
            </span>
          ) : null}
        </div>
        <h1 className="mt-3 text-[1.5rem] font-bold leading-8 text-navy-950">{course.title}</h1>
        <p className="mt-1.5 text-[15px] text-navy-900">
          By{' '}
          {publisherHref ? (
            <Link href={publisherHref} className="font-semibold text-ocean-700 hover:underline">{course.mentorName}</Link>
          ) : (
            <span className="font-semibold">{course.mentorName}</span>
          )}
          <span aria-hidden="true"> · </span>
          <span className="text-muted">{overview.publisher?.kind === 'organization' ? 'Verified organization' : 'Verified trainer'}</span>
        </p>
        <RatingSummary reviews={reviews} className="mt-1 text-sm text-navy-900" />
        {overview.learnerCount > 0 ? (
          <p className="mt-1 text-sm text-muted">
            <Users aria-hidden="true" className="mr-1 inline size-4 align-[-3px]" />
            {overview.learnerCount.toLocaleString('en-IN')} {overview.learnerCount === 1 ? 'learner' : 'learners'}
          </p>
        ) : null}
        {course.subtitle ? <p className="mt-3 text-[15px] leading-6 text-navy-900">{course.subtitle}</p> : null}
        {rest || intro.length > 140 ? (
          <details className="group mt-2 text-sm leading-6 text-muted">
            <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
              <span className="line-clamp-2 group-open:line-clamp-none">{intro}</span>
              <span className="font-semibold text-navy-700 group-open:hidden">more</span>
            </summary>
            {rest ? <p className="mt-2">{rest}</p> : null}
          </details>
        ) : (
          <p className="mt-2 text-sm leading-6 text-muted">{intro}</p>
        )}
      </div>
    </div>
  )
}

/**
 * The curriculum outline: every section and material title (no content), as the same accordion as the
 * course player (round E): Module 1 open, the rest collapsed, each with its item count and total time.
 * Free previews open for anyone; everything else shows a lock until the visitor enrols.
 */
function CourseCurriculum({ slug, sections, enrolled }: { slug: string; sections: PublicCurriculumSection[]; enrolled: boolean }) {
  const lessonCount = sections.reduce((total, section) => total + section.lessons.length, 0)
  if (!lessonCount) return null
  const previews = sections.reduce((total, section) => total + section.lessons.filter((lesson) => lesson.preview).length, 0)
  const modules: CurriculumModuleView[] = sections.map((section, sectionIndex) => {
    const seconds = section.lessons.reduce((total, lesson) => total + (lesson.durationSeconds ?? 0), 0)
    const count = `${section.lessons.length} ${section.lessons.length === 1 ? 'item' : 'items'}`
    return {
      id: `${sectionIndex}-${section.title}`,
      title: section.title,
      summary: seconds ? `${count} · ${formatCourseDuration(seconds)}` : count,
      items: section.lessons.map((lesson) => ({
        id: lesson.id,
        title: lesson.title,
        href: lesson.preview ? `/learn/courses/${slug}/preview/${lesson.id}` : null,
        meta: [lessonTypeLabel(lesson.lessonType), lesson.durationSeconds ? formatCourseDuration(lesson.durationSeconds) : null].filter(Boolean).join(' · '),
        status: lesson.preview ? 'preview' as const : enrolled ? 'outline' as const : 'locked' as const,
        statusLabel: lesson.preview ? 'Free preview' : null,
      })),
    }
  })
  return (
    <section aria-label="Curriculum" className={`${PHONE_FLAT_SECTION} lg:order-3 lg:col-span-2`}>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-section-title font-bold text-navy-950">What’s inside</h2>
        <p className="text-sm font-semibold text-ocean-700">
          {lessonCount} {lessonCount === 1 ? 'material' : 'materials'}{previews ? ` · ${previews} free ${previews === 1 ? 'preview' : 'previews'}` : ''}
        </p>
      </div>
      <div className="mt-4">
        <CurriculumAccordion modules={modules} label="What’s inside" />
      </div>
      {!enrolled ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted">
          <LockKeyhole aria-hidden="true" className="size-4 shrink-0" /> Enrol to continue with every material, quiz and assignment.
        </p>
      ) : null}
    </section>
  )
}

/** For visitors who are not signed in: enrolling and buying need a Sea N Shore account. */
function SignInToEnrol({ isFree, returnPath }: { isFree: boolean; returnPath: string }) {
  return (
    <div className="mt-6 space-y-2">
      <Link href={authHrefWithReturn('/auth/sign-in', returnPath)} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-navy-950 transition hover:bg-teal-50">
        <LogIn aria-hidden="true" className="size-4" /> {isFree ? 'Sign in to enrol' : 'Sign in to buy'}
      </Link>
      <p className="text-center text-xs text-white/65">
        New to Sea N Shore? <Link href={authHrefWithReturn('/auth/sign-up', returnPath)} className="font-bold text-teal-200 underline-offset-2 hover:underline">Create a free account</Link>
      </p>
    </div>
  )
}

/** Round H: the owner's reply controls are a convenience; the page renders without them if the lookup fails. */
async function loadReplyOwnerView(userId: string, courseId: string): Promise<OwnerReplyView | null> {
  try {
    return await courseRatingRepository.getOwnerReplyView(userId, courseId)
  } catch {
    return null
  }
}

const loadPublishedCourse = cache((slug: string) => marketplaceRepository.getPublishedCourseBySlug(slug))

export async function generateMetadata({ params }: PublishedCoursePageProps): Promise<Metadata> {
  const { slug } = await params
  const course = await loadPublishedCourse(slug)
  if (!course) return { title: 'Course not found', robots: { index: false } }
  if (isIncidentInvestigation(course)) permanentRedirect(incidentPath(course.slug))
  return courseMetadata(course)
}

export default async function PublishedCoursePage({ params, searchParams }: PublishedCoursePageProps) {
  const { slug } = await params
  const batchParam = (await searchParams)?.batch
  const course = await loadPublishedCourse(slug)

  if (!course) return notFound()
  // Incidents (26 Dec) have their own page (src/proxy.ts redirects first; this is the fallback).
  if (isIncidentInvestigation(course)) permanentRedirect(incidentPath(course.slug))

  // Public page: signed-out visitors see the course and its free previews; enrolling needs an account.
  const user = await getVerifiedUser()
  const [enrollment, overview, curriculum, trailer, reviews, alsoTook, listPriceSales, publisher, certificateSettings, replyOwnerView] = await Promise.all([
    user ? enrollmentRepository.getLearnerEnrollment(user.id, course.id) : Promise.resolve(null),
    // The summary and outline are conveniences: the course page must still render without them.
    marketplaceRepository.getPublishedCourseOverview(course.id).catch(() => EMPTY_OVERVIEW),
    publicCourseRepository.getPublicCurriculum(course.id).catch(() => [] as PublicCurriculumSection[]),
    // Round P3: a ready rendition's signed MP4 and HLS playlist, or the uploaded file.
    course.trailerPath ? courseVideoSource(course.trailerPath, 'trailer').catch(() => null) : Promise.resolve(null),
    courseRatingRepository.getPublicReviews(course.id).catch(() => EMPTY_REVIEWS),
    // Round G (G5): co-enrolment (at least 3 shared learners), signed-in members, suggestions switch on.
    getLearnersAlsoTook(course.id, user?.id ?? null).catch(() => null),
    // Round H (H7): read-only extras; each one simply hides its part of the page when it fails.
    isPaidCourse(course) ? coursePageRepository.listRecentListPriceSales([course.id]).catch(() => [] as ListPriceSale[]) : Promise.resolve([] as ListPriceSale[]),
    coursePageRepository.getPublisherCard(course.id).catch(() => null as CoursePublisherCardData | null),
    course.certificateEnabled ? coursePageRepository.getCertificatePreviewSettings(course.id).catch(() => null) : Promise.resolve(null),
    // Round H: the course owner replies to reviews (null for everyone else).
    user ? loadReplyOwnerView(user.id, course.id) : Promise.resolve(null),
  ])
  const trailerUrl = trailer?.url ?? null
  // The owner's 24 Dec rule: a blocked person's written review never shows; the average and count are unchanged.
  const shownReviews = await reviewsShownTo(reviews, user?.id ?? null, blockedReviewersAmong)
  const listPriceRecentlyCharged = wasListPriceCharged(listPriceSales, { courseId: course.id, listPriceMinor: course.priceMinor, currency: course.currency })
  const publisherPhotoUrl = publisher?.photoPath ? await createMediaImageSrc(publisher.photoPath).catch(() => null) : null
  const totalDuration = formatCourseDuration(overview.durationSeconds)
  const outcomes = filledItems(course.learningOutcomes)
  const audience = filledItems(course.targetAudience)
  const requirements = filledItems(course.requirements)
  const initiallyEnrolled = enrollment?.status === 'active' || enrollment?.status === 'completed'
  const isFree = !isPaidCourse(course)
  const purchase: CoursePurchaseState | null = isFree || !user ? null : await loadCoursePurchaseState({ userId: user.id, course, enrollment, listPriceSales })
  // Round D: a batch course lists its batches; the learner picks one before enrolling or buying.
  const batchCourse = (await batchRepository.courseMode(course.id).catch(() => 'self_paced' as const)) === 'batches'
  const batches: CourseBatch[] = batchCourse && !initiallyEnrolled ? await batchRepository.listForLearners(course.id).catch(() => []) : []
  const selectedBatch = batches.find((batch) => batch.id === batchParam && !batchClosedReason(batch)) ?? null
  const barMode = user ? actionBarMode(isFree, initiallyEnrolled, purchase, enrollment?.status === 'completed', batchCourse) : null
  const coursePath = `/learn/courses/${course.slug}`

  return (
    <MainLandmark className="mx-auto w-full max-w-page-wide px-4 py-6 max-md:flex max-md:flex-col max-md:px-0 max-md:py-0 sm:px-6 lg:px-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(courseJsonLd(course, overview.publisher, reviews, overview.durationSeconds)) }} />
      <MobilePageBar
        backHref="/learn"
        className="max-md:order-first"
        right={(
          <PageActionsSheet
            label="More course actions"
            actions={[
              { kind: 'share', url: coursePath, title: course.title },
              { kind: 'copy', url: coursePath },
              { kind: 'link', href: '/learn/my-learning', label: 'My learning', icon: <GraduationCap aria-hidden="true" /> },
            ]}
          />
        )}
      />
      <Link
        href="/learn"
        className="inline-flex items-center gap-2 text-sm font-bold text-teal-800 transition hover:text-teal-700 max-md:hidden"
      >
        <ArrowLeft aria-hidden="true" className="size-4" /> Explore courses
      </Link>

      <PhoneCourseHeader course={course} overview={overview} trailerUrl={trailerUrl} trailerStream={trailer?.stream ?? null} reviews={reviews} />

      <section id="course-access" className="mt-4 scroll-mt-20 overflow-hidden rounded-[1.9rem] bg-navy-950 text-white shadow-[var(--shadow-card)] max-md:order-3 max-md:rounded-2xl">
        <div className="grid lg:grid-cols-[1.45fr_0.55fr]">
          <div className="p-6 max-md:hidden sm:p-8 lg:p-10">
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-teal-100">
                <BookOpen aria-hidden="true" className="size-3.5" /> {course.category}
              </span>
              <span className="rounded-full bg-white/10 px-3 py-1 text-white/80">
                {levelLabel(course.level)}
              </span>
              <span className="rounded-full bg-white/10 px-3 py-1 text-white/80">
                {formatLabel(course.courseFormat)}
              </span>
            </div>

            {/* SEO round 1: the phone header holds the page's one <h1> (Google reads the phone layout); this wide-screen
                title is the same heading for assistive technology, without a second <h1> in the HTML. */}
            <div role="heading" aria-level={1} className="mt-5 max-w-4xl text-page-title font-bold">
              {course.title}
            </div>
            {course.subtitle ? (
              <p className="mt-4 max-w-3xl text-base font-medium leading-7 text-white/78 sm:text-lg">{course.subtitle}</p>
            ) : null}
            <RatingSummary reviews={reviews} className="mt-4 text-sm text-white/85" />
            <CourseDescription text={course.description} />
            {trailerUrl ? (
              <CourseTrailer
                slot="desktop"
                src={trailerUrl}
                stream={trailer?.stream ?? null}
                poster={course.thumbnailPath ? `/api/learning-media/${course.thumbnailPath}` : undefined}
                label={`${course.title} trailer`}
                className="mt-6 aspect-video w-full max-w-3xl rounded-2xl bg-navy-900"
                fallback={<div aria-hidden="true" className="mt-6 aspect-video w-full max-w-3xl rounded-2xl bg-navy-900 max-md:hidden" />}
              />
            ) : null}

            <div className="mt-7 flex flex-wrap gap-2 text-xs font-bold text-white/82">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1">
                <Globe2 aria-hidden="true" className="size-3.5 text-teal-200" /> {course.language}
              </span>
              {course.certificateEnabled ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1">
                  <Award aria-hidden="true" className="size-3.5 text-teal-200" /> Certificate
                </span>
              ) : null}
              {/* Round H (H7): total length from the material durations; hidden when unknown. */}
              {totalDuration ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1">
                  <Clock3 aria-hidden="true" className="size-3.5 text-teal-200" /> <span className="sr-only">Total length </span>{totalDuration}
                </span>
              ) : null}
            </div>
          </div>

          <aside className="border-t border-white/10 bg-white/[0.055] p-6 max-md:border-t-0 max-md:p-5 sm:p-8 lg:border-l lg:border-t-0 lg:p-6">
            <h2 className="sr-only">Course access</h2>
            <PriceBlock course={course} listPriceRecentlyCharged={listPriceRecentlyCharged} />
            <p className="mt-2 text-sm leading-6 text-white/65">
              {isFree
                ? 'Learning access is free for signed-in Sea N Shore members. Enroll with your existing account.'
                : 'One-time payment for your Sea N Shore account. The course unlocks as soon as your payment is confirmed.'}
            </p>

            {batchCourse && !initiallyEnrolled && !(purchase && purchase.kind !== 'buy') ? (
              <CourseBatchPicker coursePath={`/learn/courses/${course.slug}`} batches={batches} selectedId={selectedBatch?.id ?? null} />
            ) : null}

            {!user ? (
              <SignInToEnrol isFree={isFree} returnPath={coursePath} />
            ) : isFree ? (
              <div className="mt-6">
                {/* Remounts after the phone bar enrolls and the page refreshes. */}
                <EnrollFreeControl key={initiallyEnrolled ? 'enrolled' : 'open'} courseId={course.id} initiallyEnrolled={initiallyEnrolled} batchId={selectedBatch?.id ?? null} batchRequired={batchCourse} />
              </div>
            ) : purchase ? (
              <div className="mt-6">
                <CoursePurchasePanel course={{ id: course.id, slug: course.slug, title: course.title }} state={purchase} batchId={selectedBatch?.id ?? null} batchRequired={batchCourse} />
              </div>
            ) : null}

            {/* Phones show the trainer in the course header instead. */}
            <div className="mt-6 rounded-[1.3rem] border border-white/10 bg-navy-950/45 p-4 max-md:hidden">
              <div className="flex items-center gap-3">
                {/* Round H (H6): the organization's logo when it publishes the course. */}
                <CoursePublisherAvatar course={course} className="size-11 bg-white text-sm text-navy-950" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-white">{course.mentorName}</p>
                  <p className="mt-1 inline-flex items-center gap-1 text-xs font-bold text-teal-200">
                    <BadgeCheck aria-hidden="true" className="size-3.5" /> Verified trainer
                  </p>
                </div>
              </div>
              <p className="mt-4 flex gap-2 text-xs leading-5 text-white/62">
                <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-teal-200" />
                Trainer credentials and this course were reviewed before publication on Sea N Shore.
              </p>
            </div>
          </aside>
        </div>
      </section>

      {/* Two columns on desktop with the full-width curriculum after the first row (lg:order); phones keep source order.
          Round H (H6): items-start, so a short box (Who this course is for) is as tall as its content, not its row. */}
      <div data-testid="course-detail-sections" className="mt-6 grid gap-6 max-md:order-2 max-md:mt-2 max-md:gap-2 lg:grid-cols-[1.15fr_0.85fr] lg:items-start">
        {outcomes.length ? (
          <section
            aria-label="What you will learn"
            className={`${PHONE_FLAT_SECTION} lg:order-1`}
          >
            <h2 className="text-section-title font-bold text-navy-950">What you will learn</h2>
            <div className="mt-5 max-md:mt-3">
              <EvidenceList items={outcomes} />
            </div>
          </section>
        ) : null}

        <CourseCurriculum slug={course.slug} sections={curriculum} enrolled={initiallyEnrolled} />

        {audience.length ? (
          <section
            aria-label="Who this course is for"
            className={`${PHONE_FLAT_SECTION} self-start lg:order-2`}
          >
            <h2 className="flex items-center gap-2 text-section-title font-bold text-navy-950">
              <Users aria-hidden="true" className="size-5 text-teal-700" /> Who this course is for
            </h2>
            <div className="mt-5">
              <EvidenceList items={audience} />
            </div>
          </section>
        ) : null}

        {/* Hotfix (Oct 2026): below the curriculum, each desktop column is its own stack, so a tall box on one side
            (About the organization) no longer leaves a gap above the next box on the other (Certificate). Below lg the
            stacks dissolve (contents) into one column in source order, so what is seen, tabbed through and read aloud
            match: requirements, certificate, publisher. */}
        <div data-testid="course-detail-lower" className="flex flex-col gap-6 max-md:gap-2 lg:order-4 lg:col-span-2 lg:grid lg:grid-cols-[1.15fr_0.85fr] lg:items-start">
          {requirements.length || certificateSettings ? (
            <div data-testid="course-detail-lower-left" className="contents lg:flex lg:flex-col lg:gap-6">
              {requirements.length ? (
                <section
                  aria-label="Requirements"
                  className={PHONE_FLAT_SECTION}
                >
                  <h2 className="text-section-title font-bold text-navy-950">Requirements</h2>
                  <div className="mt-5">
                    <EvidenceList items={requirements} />
                  </div>
                </section>
              ) : null}

              {certificateSettings ? <CertificatePreviewSection settings={certificateSettings} course={course} /> : null}
            </div>
          ) : null}

          <div data-testid="course-detail-lower-right" className="contents lg:flex lg:flex-col lg:gap-6">
            {publisher ? (
              <CoursePublisherCard
                course={course}
                publisher={publisher}
                photoUrl={publisherPhotoUrl}
                className={PHONE_FLAT_SECTION}
              />
            ) : null}

            <section className="rounded-[1.5rem] border border-mist-100 bg-mist-50/70 p-6 max-md:hidden sm:p-7">
              <span className="grid size-11 place-items-center rounded-2xl bg-navy-950 text-white">
                <GraduationCap aria-hidden="true" className="size-5" />
              </span>
              <h2 className="mt-4 text-card-title font-bold text-navy-950">Built for professional maritime development</h2>
              <p className="mt-2 text-sm leading-6 text-muted">
                Published courses pass through Sea N Shore review so the marketplace stays focused on credible, role-relevant maritime learning.
              </p>
            </section>
          </div>
        </div>

        {alsoTook?.length ? (
          <section aria-labelledby="also-took-heading" className={`${PHONE_FLAT_SECTION} lg:order-7 lg:col-span-2`}>
            <h2 id="also-took-heading" className="text-lg font-bold text-navy-950">Learners also took</h2>
            <ul className="mt-3 divide-y divide-mist-100">
              {alsoTook.map((other) => (
                <li key={other.id}>
                  <Link href={`/learn/courses/${other.slug}`} className="flex min-h-14 flex-col justify-center py-2 hover:bg-mist-50">
                    <span className="font-semibold text-navy-950">{other.title}</span>
                    <span className="text-sm text-muted">{other.category} · {other.mentorName}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <CourseReviewsSection
          data={shownReviews}
          viewerId={user?.id ?? null}
          publisherName={course.mentorName}
          ownerView={replyOwnerView}
          className={`${PHONE_FLAT_SECTION} scroll-mt-20 lg:order-6 lg:col-span-2`}
        />
      </div>

      {barMode ? <CourseActionBar course={{ id: course.id, slug: course.slug, title: course.title }} mode={barMode} /> : null}
    </MainLandmark>
  )
}