import type { Metadata } from 'next'
import { cache } from 'react'
import { notFound } from 'next/navigation'
import Link from '@/components/navigation/intent-link'
import { guideCoverSrc } from '@/features/guides/guide-cover'
import { guideReadingMinutes, sanitizeGuideHtml } from '@/features/guides/guide-html'
import { formatGuideDate, GUIDES_INDEX_PATH, isGuideSlug } from '@/features/guides/guide-policy'
import { guideJsonLd, guideMetadata } from '@/features/guides/guide-seo'
import { guidesRepository } from '@/features/guides/repository'
import { jsonLd } from '@/lib/seo/meta'
import { siteOrigin } from '@/lib/site-url'

/**
 * SEO round 1 (8): one published guide. Open to everyone and indexable, with schema.org Article data. Related jobs
 * show only while they are open; related courses only while they are public.
 */

type Props = { params: Promise<{ slug: string }> }

const loadGuide = cache(async (slug: string) => (isGuideSlug(slug) ? guidesRepository.getPublishedBySlug(slug) : null))

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const guide = await loadGuide((await params).slug)
  if (!guide) return { title: 'Guide not found', robots: { index: false, follow: true } }
  return guideMetadata(guide, await guideCoverSrc(guide.coverPath))
}

export default async function GuidePage({ params }: Props) {
  const guide = await loadGuide((await params).slug)
  if (!guide) notFound()

  const origin = siteOrigin()
  const [coverSrc, jobs, courses] = await Promise.all([
    guideCoverSrc(guide.coverPath),
    guidesRepository.liveRelatedJobs(guide.relatedJobIds).catch(() => []),
    guidesRepository.publicRelatedCourses(guide.relatedCourseIds).catch(() => []),
  ])
  let host: string | null = null
  try {
    host = new URL(origin).host
  } catch {}
  const body = sanitizeGuideHtml(guide.bodyHtml, host)
  const published = formatGuideDate(guide.publishedAt)
  const updated = formatGuideDate(guide.updatedAt)

  return (
    <article className="mx-auto w-full max-w-page-narrow px-4 py-8 sm:px-6 lg:py-12">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(guideJsonLd(guide, origin, coverSrc)) }} />
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link href={GUIDES_INDEX_PATH} className="font-semibold text-ocean-700 hover:underline">← All guides</Link>
      </nav>
      <header className="mt-4">
        <h1 className="font-heading text-3xl font-bold leading-tight tracking-tight text-navy-950 sm:text-4xl">{guide.title}</h1>
        <p className="mt-3 text-lg leading-8 text-muted">{guide.summary}</p>
        <p className="mt-3 text-sm text-muted">
          By the Sea N Shore team
          {published && guide.publishedAt ? <> · <time dateTime={guide.publishedAt}>{published}</time></> : null}
          {updated && updated !== published ? <> · Updated <time dateTime={guide.updatedAt}>{updated}</time></> : null}
          {' · '}{guideReadingMinutes(body)} min read
        </p>
      </header>
      {coverSrc ? (
        // eslint-disable-next-line @next/next/no-img-element -- signed CDN address of an admin-uploaded cover
        <img src={coverSrc} alt={guide.coverAlt ?? ''} fetchPriority="high" className="mt-6 aspect-[1200/630] w-full rounded-2xl object-cover" />
      ) : null}
      <div className="lesson-article mt-8" dangerouslySetInnerHTML={{ __html: body }} />

      {jobs.length || courses.length ? (
        <aside aria-labelledby="guide-related-heading" className="mt-12 rounded-2xl border border-mist-100 bg-white p-5">
          <h2 id="guide-related-heading" className="font-heading text-lg font-bold text-navy-950">Related on Sea N Shore</h2>
          {jobs.length ? (
            <>
              <h3 className="mt-4 text-sm font-semibold uppercase tracking-wide text-muted">Open jobs</h3>
              <ul className="mt-2 grid gap-2">
                {jobs.map((job) => (
                  <li key={job.id}>
                    <Link href={`/jobs/${job.id}`} className="font-semibold text-ocean-700 hover:underline">{job.title}</Link>
                    <span className="text-sm text-muted"> · {job.companyName}{job.location ? `, ${job.location}` : ''}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {courses.length ? (
            <>
              <h3 className="mt-4 text-sm font-semibold uppercase tracking-wide text-muted">Courses</h3>
              <ul className="mt-2 grid gap-2">
                {courses.map((course) => (
                  <li key={course.id}>
                    <Link href={`/learn/courses/${course.slug}`} className="font-semibold text-ocean-700 hover:underline">{course.title}</Link>
                    <span className="text-sm text-muted"> · {course.publisherName}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </aside>
      ) : null}
    </article>
  )
}
