import type { Metadata } from 'next'
import Link from 'next/link'
import { AdminEmptyState, AdminFilterBar, AdminPageHeader, AdminPanel } from '@/features/admin/components/admin-ui'
import { pluralize } from '@/lib/format'
import { ModerationActionPanel } from '@/features/admin/components/moderation-action-panel'
import { PendingCourseReviewsPanel } from '@/features/admin/components/pending-course-reviews-panel'
import { CourseReviewRepliesPanel } from '@/features/admin/components/course-review-replies-panel'
import { courseRatingRepository } from '@/features/learning/course-rating-repository'
import { adminRepository } from '@/features/admin/repository'
import {
  MODERATION_REPORT_STATUSES,
  MODERATION_TARGET_TYPES,
  REPORT_REASON_LABELS,
  type ModerationReportStatus,
  type ModerationTargetType,
  type ModerationReportReason,
} from '@/features/moderation/types'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { allows } from '@/features/country-admins/sections'

export const metadata: Metadata = { title: 'Moderation · Admin' }

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

function targetHref(targetType: ModerationTargetType, targetId: string) {
  if (targetType === 'post') return `/posts/${targetId}`
  if (targetType === 'job') return `/jobs/${targetId}`
  if (targetType === 'event') return `/events/${targetId}`
  if (targetType === 'profile') return `/admin/users/${targetId}`
  // Round 9B: community groups open in the admin Communities list, which links to the group page.
  if (targetType === 'group') return `/admin/communities?group=${targetId}`
  return null
}

export default async function AdminModerationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const requestedStatus = firstValue(params.status)
  const requestedType = firstValue(params.type)

  const status = MODERATION_REPORT_STATUSES.includes(requestedStatus as ModerationReportStatus)
    ? requestedStatus as ModerationReportStatus
    : 'open'
  const targetType = MODERATION_TARGET_TYPES.includes(requestedType as ModerationTargetType)
    ? requestedType as ModerationTargetType
    : 'all'

  // Round GP Part E: country admins with Moderation see reports on their countries' items (decisions need "act").
  // Course ratings and owner replies are under Learning for them.
  const access = await requireAdminAccess('moderation')
  const user = access.user
  const panelMode = access.kind === 'platform' ? 'platform' : allows(access.permissions, 'moderation', 'act') ? 'country' : 'view'
  // Learning round C: course reviews wait for approval before they are public; they lead the open queue.
  const showPendingReviews = access.kind === 'platform' && status === 'open' && (targetType === 'all' || targetType === 'course_review')
  const [cases, pendingReviews, reviewReplies] = await Promise.all([
    adminRepository.listModerationCases(user.id, {
      status,
      targetType,
      limit: 100,
    }),
    showPendingReviews ? courseRatingRepository.listPendingReviews(user.id) : Promise.resolve([]),
    // Round H: course owners' replies to reviews, hidden or restored here.
    showPendingReviews ? courseRatingRepository.listReviewReplies(user.id) : Promise.resolve([]),
  ])

  const statusFilters: Array<{ value: ModerationReportStatus; label: string }> = [
    { value: 'open', label: 'Open' },
    { value: 'reviewing', label: 'Reviewing' },
    { value: 'resolved', label: 'Resolved' },
    { value: 'dismissed', label: 'Dismissed' },
  ]
  const typeFilters: Array<{ value: ModerationTargetType | 'all'; label: string }> = [
    { value: 'all', label: 'All content' },
    { value: 'post', label: 'Posts' },
    { value: 'comment', label: 'Comments' },
    { value: 'job', label: 'Jobs' },
    { value: 'event', label: 'Events' },
    { value: 'profile', label: 'Profiles' },
    { value: 'group', label: 'Groups' },
    { value: 'course_review', label: 'Course reviews' },
    { value: 'message', label: 'Messages' },
  ]

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="Moderation & reports"
        meta={pluralize(cases.length, 'case') + ' in this view'}
        description="Reports about the same post, comment, job, event, profile, course review or message are grouped into one case; repeated reports raise its priority."
      />

      {showPendingReviews ? <PendingCourseReviewsPanel reviews={pendingReviews} /> : null}
      {showPendingReviews ? <CourseReviewRepliesPanel replies={reviewReplies} /> : null}

      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <AdminFilterBar
          label="Report status"
          options={statusFilters.map((filter) => ({
            href: `/admin/moderation?status=${filter.value}&type=${targetType}`,
            label: filter.label,
            active: status === filter.value,
          }))}
        />
        <AdminFilterBar
          label="Content type"
          options={typeFilters.map((filter) => ({
            href: `/admin/moderation?status=${status}&type=${filter.value}`,
            label: filter.label,
            active: targetType === filter.value,
          }))}
        />
      </div>

      <section className="space-y-4">
        {cases.map((item) => {
          const href = access.kind === 'platform' || (item.targetType !== 'profile' && item.targetType !== 'group') ? targetHref(item.targetType, item.targetId) : null
          const copyrightPrefix = '[COPYRIGHT/IP COMPLAINT]\n'
          const automatedPrefix = '[AUTOMATED MODERATION]\n'
          const copyrightComplaint = item.latestDetails?.startsWith(copyrightPrefix) ?? false
          const automatedDetails = item.latestDetails?.startsWith(automatedPrefix) ?? false
          const displayDetails = copyrightComplaint
            ? item.latestDetails?.slice(copyrightPrefix.length) ?? null
            : automatedDetails
              ? item.latestDetails?.slice(automatedPrefix.length) ?? null
              : item.latestDetails
          const highPriority = item.hasAutomatedFlag || copyrightComplaint || item.reasons.some((reason) => [
            'scam',
            'unsafe_or_illegal',
            'recruitment_fee',
            'fake_company',
            'suspicious_communication',
            'impersonation',
            'spam_or_scam',
            'fake_profile',
          ].includes(reason))

          return (
            <article key={`${item.targetType}-${item.targetId}`} className="rounded-xl border border-mist-100 bg-white p-5">
              <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-navy-950 px-2.5 py-1 text-xs font-bold uppercase tracking-[0.08em] text-white">
                      {item.targetType.replaceAll('_', ' ')}
                    </span>
                    <span className="rounded-full bg-red-50 px-2.5 py-1 text-xs font-bold text-red-800">
                      {item.reportCount} report{item.reportCount === 1 ? '' : 's'}
                    </span>
                    {copyrightComplaint ? (
                      <span className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-bold text-violet-800">Copyright / IP complaint</span>
                    ) : null}
                    {item.hasAutomatedFlag ? (
                      <span className="rounded-full bg-sky-50 px-2.5 py-1 text-xs font-bold text-sky-800">Automated flag</span>
                    ) : null}
                    {highPriority ? (
                      <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-800">Priority review</span>
                    ) : null}
                    <span className="rounded-full bg-mist-50 px-2.5 py-1 text-xs font-bold capitalize text-muted">
                      {item.targetState}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap items-start gap-x-3 gap-y-1">
                    <h3 className="text-xl font-bold text-navy-950">{item.title}</h3>
                    {href ? (
                      <Link href={href} className="text-sm font-bold text-ocean-700 hover:underline">
                        {item.targetType === 'profile' ? 'Open profile' : 'Open content'}
                      </Link>
                    ) : null}
                  </div>

                  {item.excerpt ? (
                    <p className="mt-3 line-clamp-4 whitespace-pre-wrap text-sm leading-6 text-ink">{item.excerpt}</p>
                  ) : (
                    <p className="mt-3 text-sm italic text-muted">{item.targetType === 'profile' ? 'Profile information is unavailable.' : 'Content is unavailable or has already been removed.'}</p>
                  )}

                  <div className="mt-4 flex flex-wrap gap-2">
                    {item.reasons.map((reason) => (
                      <span key={reason} className="rounded-lg bg-mist-50 px-2.5 py-1.5 text-xs font-semibold text-navy-950">
                        {REPORT_REASON_LABELS[reason as ModerationReportReason] ?? reason.replaceAll('_', ' ')}
                      </span>
                    ))}
                  </div>

                  {displayDetails ? (
                    <blockquote className="mt-4 rounded-2xl border-l-4 border-red-300 bg-red-50/60 px-4 py-3 text-sm leading-6 text-red-950">
                      “{displayDetails}”
                    </blockquote>
                  ) : null}

                  <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-xs font-medium text-muted">
                    <span>First report: {formatDate(item.firstReportedAt)}</span>
                    <span>Latest report: {formatDate(item.latestReportedAt)}</span>
                    {item.owner.id ? (
                      item.owner.slug
                        ? <Link href={`/people/${item.owner.slug}`} className="font-semibold text-ocean-700 hover:underline">Owner: {item.owner.fullName}</Link>
                        : <span>Owner: {item.owner.fullName}</span>
                    ) : <span>Owner unavailable</span>}
                  </div>
                </div>

                <ModerationActionPanel
                  targetType={item.targetType}
                  targetId={item.targetId}
                  targetState={item.targetState}
                  mode={panelMode}
                />
              </div>
            </article>
          )
        })}

        {cases.length === 0 ? (
          <AdminPanel>
            <AdminEmptyState title="No moderation cases in this view" description="Change the status or content filter to review another queue." />
          </AdminPanel>
        ) : null}
      </section>
    </div>
  )
}
