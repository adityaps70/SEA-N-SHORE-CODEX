import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AdminPageHeader } from '@/features/admin/components/admin-ui'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { GuideForm } from '@/features/guides/components/guide-form'
import { GuideStatusPanel } from '@/features/guides/components/guide-status-panel'
import { guideCoverSrc } from '@/features/guides/guide-cover'
import { guidePath } from '@/features/guides/guide-policy'
import { guidesRepository } from '@/features/guides/repository'
import { siteOrigin } from '@/lib/site-url'

export const metadata: Metadata = { title: 'Edit guide · Admin' }
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** SEO round 1 (8): Admin › Guides › one guide. Edit, publish, unpublish or delete it. */
export default async function AdminGuidePage({ params, searchParams }: {
  params: Promise<{ guideId: string }>
  searchParams: Promise<{ created?: string }>
}) {
  await requireAdminAccess('platform')
  const [{ guideId }, { created }] = await Promise.all([params, searchParams])
  if (!UUID.test(guideId)) notFound()
  const guide = await guidesRepository.getById(guideId)
  if (!guide) notFound()

  const origin = siteOrigin()
  const [coverSrc, courses] = await Promise.all([
    guideCoverSrc(guide.coverPath),
    guidesRepository.courseSlugsByIds(guide.relatedCourseIds),
  ])
  const relatedLinks = [
    ...guide.relatedJobIds.map((id) => `${origin}/jobs/${id}`),
    ...guide.relatedCourseIds.flatMap((id) => (courses.get(id) ? [`${origin}/learn/courses/${courses.get(id)}`] : [])),
  ].join('\n')

  return (
    <div className="w-full max-w-4xl space-y-5">
      <Link href="/admin/guides" className="text-sm font-semibold text-ocean-700 hover:underline">← All guides</Link>
      <AdminPageHeader title={guide.title} />
      {created ? <p role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900">Draft saved. Publish it below when it is ready.</p> : null}
      <GuideStatusPanel guideId={guide.id} status={guide.status} publicPath={guidePath(guide.slug)} />
      <GuideForm
        guideId={guide.id}
        initial={{
          title: guide.title,
          slug: guide.slug,
          summary: guide.summary,
          bodyHtml: guide.bodyHtml,
          coverPath: guide.coverPath ?? '',
          coverAlt: guide.coverAlt ?? '',
          relatedLinks,
        }}
        coverSrc={coverSrc}
        slugLocked={Boolean(guide.publishedAt)}
        siteOrigin={origin}
      />
    </div>
  )
}
