import Image from 'next/image'
// Round P3: prefetch on intent only (viewport prefetch of these links cost thousands of requests).
import Link from '@/components/navigation/intent-link'
import { ArrowRight, Award, BadgeCheck, BookOpen, CirclePlay } from 'lucide-react'
import { coursePrice, formatCourseAmount, isPaidCourse, struckListPrice, wasListPriceCharged, type ListPriceSale } from '../course-pricing'
import { courseVideoLabel, type CourseVideoFacts } from '../course-videos'
import type { MarketplaceCourse } from '../marketplace-repository'
import { CoursePublisherAvatar } from './course-publisher-avatar'

function levelLabel(level: MarketplaceCourse['level']) {
  if (level === 'all_levels') return 'All levels'
  return `${level.charAt(0).toUpperCase()}${level.slice(1)}`
}

function formatLabel(format: MarketplaceCourse['courseFormat']) {
  if (format === 'live_cohort') return 'Live cohort'
  if (format === 'hybrid') return 'Hybrid'
  return 'Recorded'
}

/** Round H (H7): the list price is struck through only when it was charged in the last 90 days. */
function PricingLabel({ course, listPriceRecentlyCharged }: { course: MarketplaceCourse; listPriceRecentlyCharged: boolean }) {
  if (!isPaidCourse(course)) return <>Free</>
  const price = coursePrice(course)
  if (!price) return <>{formatCourseAmount(course.priceMinor, course.currency)}</>
  const struck = struckListPrice(price, listPriceRecentlyCharged)
  if (!struck) return <>{formatCourseAmount(price.amountMinor, price.currency)}</>
  return (
    <>
      {formatCourseAmount(price.amountMinor, price.currency)}{' '}
      <span className="font-semibold text-muted line-through"><span className="sr-only">was </span>{formatCourseAmount(struck.listPriceMinor, price.currency)}</span>
    </>
  )
}

/**
 * Round E (E8): the image shows on its own (16:9, nothing laid over it), so text baked into a thumbnail is
 * never covered; the category and price sit in the card body.
 */
export function CourseCard({ course, reason = null, listPriceSales = [], videos = null }: {
  course: MarketplaceCourse
  reason?: string | null
  listPriceSales?: readonly ListPriceSale[]
  /** Incident Investigation cards: how many videos and how long they run. */
  videos?: CourseVideoFacts | null
}) {
  const videoLabel = courseVideoLabel(videos)
  const listPriceRecentlyCharged = wasListPriceCharged(listPriceSales, { courseId: course.id, listPriceMinor: course.priceMinor, currency: course.currency })
  const firstOutcome = course.learningOutcomes[0] ?? null
  const thumbnailPath = course.thumbnailPath

  return (
    <article className="group overflow-hidden rounded-[1.5rem] border border-mist-100 bg-white shadow-[var(--shadow-card)] transition duration-200 hover:-translate-y-0.5 hover:border-teal-200">
      <div className="relative aspect-video overflow-hidden bg-gradient-to-br from-navy-950 via-navy-900 to-teal-800 text-white">
        {thumbnailPath ? (
          <Image
            unoptimized
            fill
            sizes="(min-width: 1280px) 33vw, (min-width: 768px) 50vw, 100vw"
            src={`/api/learning-media/${thumbnailPath}`}
            alt={`${course.title} course cover`}
            className="object-cover transition duration-300 group-hover:scale-[1.02]"
          />
        ) : (
          <>
            <div className="absolute -right-10 -top-14 size-40 rounded-full border border-white/10 bg-white/5" />
            <div className="absolute -bottom-16 -left-8 size-36 rounded-full border border-teal-200/15 bg-teal-300/5" />
            <p className="absolute inset-x-5 bottom-5 text-sm font-medium text-white/85">Practical maritime learning from verified trainers and organizations</p>
          </>
        )}
      </div>

      <div className="p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-meta font-semibold text-teal-800">
            <BookOpen aria-hidden="true" className="size-3.5 shrink-0" /> <span className="truncate">{course.category}</span>
          </span>
          <span className="shrink-0 rounded-full bg-navy-950 px-2.5 py-1 text-meta font-bold text-white">
            <PricingLabel course={course} listPriceRecentlyCharged={listPriceRecentlyCharged} />
          </span>
        </div>

        <Link
          href={`/learn/courses/${course.slug}`}
          className="mt-3 inline-flex items-start gap-2 text-card-title font-bold text-navy-950 transition group-hover:text-teal-800"
        >
          {course.title}
          <ArrowRight aria-hidden="true" className="mt-1 size-4 shrink-0" />
        </Link>
        {reason ? <p className="mt-2 text-sm font-semibold text-ocean-800">{reason}</p> : null}
        {course.subtitle ? <p className="mt-2 text-sm leading-6 text-muted">{course.subtitle}</p> : null}

        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs font-bold text-muted">
          {videoLabel ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-ocean-50 px-2.5 py-1 text-ocean-800">
              <CirclePlay aria-hidden="true" className="size-3.5" /> {videoLabel}
            </span>
          ) : null}
          <span className="rounded-full bg-mist-50 px-2.5 py-1">{levelLabel(course.level)}</span>
          <span className="rounded-full bg-mist-50 px-2.5 py-1">{formatLabel(course.courseFormat)}</span>
          <span className="rounded-full bg-mist-50 px-2.5 py-1">{course.language}</span>
          {course.certificateEnabled ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2.5 py-1 text-teal-800">
              <Award aria-hidden="true" className="size-3.5" /> Certificate
            </span>
          ) : null}
        </div>

        <div className="mt-4 flex items-center gap-2 border-t border-mist-100 pt-4">
          {/* Round H (H6): the organization's logo when it publishes the course. */}
          <CoursePublisherAvatar course={course} />
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-navy-950">{course.mentorName}</p>
            <p className="mt-0.5 inline-flex items-center gap-1 text-xs font-bold text-teal-800">
              <BadgeCheck aria-hidden="true" className="size-3.5" /> Verified trainer
            </p>
          </div>
        </div>

        {firstOutcome ? (
          <div className="mt-4 rounded-xl border border-mist-100 bg-mist-50/70 p-3">
            <p className="text-meta font-semibold text-muted">You&apos;ll learn</p>
            <p className="mt-1 text-sm font-semibold leading-6 text-navy-950">{firstOutcome}</p>
          </div>
        ) : null}

        <Link
          href={`/learn/courses/${course.slug}`}
          className="mt-5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-navy-950 px-4 text-sm font-bold text-white transition hover:bg-navy-900"
        >
          View course <ArrowRight aria-hidden="true" className="size-4" />
        </Link>
      </div>
    </article>
  )
}
