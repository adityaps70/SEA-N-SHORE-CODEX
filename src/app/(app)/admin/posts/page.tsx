import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ExternalLink, UserRound } from 'lucide-react'
import { secondaryButtonClass, textLinkClass } from '@/components/ui/interactive-styles'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { decideAllPostsAccess } from '@/features/admin/all-posts/access'
import {
  ALL_POSTS_POST_TYPE_LABELS,
  allPostsHref,
  hasAllPostsFilters,
  parseAllPostsSearchParams,
} from '@/features/admin/all-posts/filters'
import { signAllPostsMedia } from '@/features/admin/all-posts/media'
import { allPostsRepository, type AllPostsRow } from '@/features/admin/all-posts/repository'
import { AdminChip, AdminEmptyState, AdminPageHeader, AdminPanel, looksLikeTestAccount } from '@/features/admin/components/admin-ui'
import { AllPostsFiltersForm } from '@/features/admin/components/all-posts-filters'
import { AllPostsPostContent } from '@/features/admin/components/all-posts-post-content'
import { AllPostsRemovePanel } from '@/features/admin/components/all-posts-remove-panel'
import { countryName } from '@/features/countries/catalog'
import { pluralize } from '@/lib/format'

export const metadata: Metadata = { title: 'All posts · Admin' }

const IST = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
})

function postedAt(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : `${IST.format(date)} IST`
}

/** Where the post was posted, as short labels (a job share published as an organization has both). */
function placeLabels(post: AllPostsRow) {
  const labels: Array<{ key: string; text: string; tone: 'neutral' | 'info' | 'warning' }> = []
  if (post.community) {
    labels.push({ key: 'community', text: `Community: ${post.community.name}`, tone: 'info' })
    if (post.community.isPrivate) labels.push({ key: 'private', text: 'Private community', tone: 'warning' })
    if (post.community.archived) labels.push({ key: 'archived', text: 'Archived community', tone: 'neutral' })
  }
  if (post.organization) labels.push({ key: 'organization', text: `Organization: ${post.organization.name}`, tone: 'info' })
  if (post.jobShare) labels.push({ key: 'job', text: `Job share: ${post.jobShare.title}`, tone: 'info' })
  if (!labels.length) labels.push({ key: 'home', text: 'Home feed', tone: 'neutral' })
  return labels
}

export default async function AdminAllPostsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  // Platform administrators, and country admins with the Moderation section (their countries' posts; "act" may
  // remove). features/admin/all-posts/access.ts says who may view and act (ALL_POSTS_COUNTRY_SECTION, the same
  // section as here; access.test.ts checks it); the list query and remove check it again.
  const access = await requireAdminAccess('moderation')
  const allowed = decideAllPostsAccess(access)
  if (!allowed) notFound()
  const userId = access.user.id

  const { filters, cursor } = parseAllPostsSearchParams(await searchParams)
  const [page, places] = await Promise.all([
    allPostsRepository.listPosts(userId, filters, { cursor }),
    allPostsRepository.listPlaceOptions(userId),
  ])
  const filtered = hasAllPostsFilters(filters)
  // Signed only after the access checks above, for posts this admin's scope returned (and the originals they repost).
  const views = await signAllPostsMedia(page.posts.flatMap((post) => [...post.media, ...(post.repostOf?.media ?? [])]))

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="All posts"
        meta={`${pluralize(page.posts.length, 'post')} on this page`}
        description={allowed.countries
          ? `Every live post from your countries (${allowed.countries.map((code) => countryName(code) ?? code).join(', ')}), newest first: home feed, communities (private ones included), organizations and job shares. Test accounts are included and marked.${allowed.canAct ? '' : ' You can view these posts; removing them needs Moderation "act".'}`
          : 'Every live post on the platform, newest first: home feed, communities (private ones included), organizations and job shares. Test accounts are included and marked. Removed posts are in Deleted content.'}
        // Deleted content is a platform page (a country admin's removals are restored there by an administrator).
        actions={access.kind === 'platform' ? <Link href="/admin/deleted-content" className={secondaryButtonClass}>Deleted content</Link> : undefined}
      />

      <AllPostsFiltersForm filters={filters} places={places} countries={allowed.countries} />

      <AdminPanel>
        {page.posts.length === 0 ? (
          <AdminEmptyState
            title={cursor ? 'No older posts' : 'No posts match these filters'}
            description={filtered ? 'Change or clear the filters to see more posts.' : undefined}
          />
        ) : (
          <ul className="divide-y divide-mist-100">
            {page.posts.map((post) => {
              const testAccount = post.author.testAccount || post.author.loadTest || looksLikeTestAccount(post.author)
              const authorHref = access.kind === 'platform'
                ? `/admin/users/${post.author.id}`
                : post.author.slug ? `/people/${post.author.slug}` : null
              const country = countryName(post.country)
              return (
                <li key={post.id} className="grid gap-3 px-4 py-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
                  <article aria-label={`Post by ${post.author.fullName}`} className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                      <span className="font-semibold text-navy-950">{post.author.fullName}</span>
                      {testAccount ? <AdminChip tone="warning">Test account</AdminChip> : null}
                      <span aria-hidden="true" className="text-muted">·</span>
                      <time dateTime={post.createdAt} className="text-meta text-muted">{postedAt(post.createdAt)}</time>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {placeLabels(post).map((label) => <AdminChip key={label.key} tone={label.tone}>{label.text}</AdminChip>)}
                      {post.postType !== 'standard' ? <AdminChip>{ALL_POSTS_POST_TYPE_LABELS[post.postType]}</AdminChip> : null}
                      {country ? <AdminChip>{country}</AdminChip> : null}
                      {post.reports.total > 0 ? (
                        <AdminChip tone={post.reports.open > 0 ? 'danger' : 'neutral'}>
                          Reported{post.reports.open > 0 ? ` · ${post.reports.open} open` : ''}
                        </AdminChip>
                      ) : null}
                    </div>
                    <AllPostsPostContent post={post} views={views} formatTime={postedAt} />
                    <p className="mt-3 text-meta text-muted">
                      {pluralize(post.counts.reactions, 'reaction')} · {pluralize(post.counts.comments, 'comment')} · {pluralize(post.reports.total, 'report')}
                    </p>
                  </article>
                  <div className="flex flex-col gap-2 lg:items-stretch">
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                      <Link href={`/posts/${post.id}`} className={`inline-flex items-center gap-1 ${textLinkClass}`}>
                        <ExternalLink aria-hidden="true" className="size-3.5" /> Open post
                      </Link>
                      {authorHref ? (
                        <Link href={authorHref} className={`inline-flex items-center gap-1 ${textLinkClass}`}>
                          <UserRound aria-hidden="true" className="size-3.5" /> View author
                        </Link>
                      ) : null}
                      {post.reports.open > 0 ? (
                        <Link href="/admin/moderation?status=open&type=post" className={textLinkClass}>Reports</Link>
                      ) : null}
                    </div>
                    {allowed.canAct ? <AllPostsRemovePanel postId={post.id} /> : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </AdminPanel>

      {cursor || page.nextCursor ? (
        <nav aria-label="All posts pages" className="flex flex-wrap items-center justify-between gap-3">
          {cursor ? <Link href={allPostsHref(filters)} className={secondaryButtonClass}>Back to newest</Link> : <span />}
          {page.nextCursor ? <Link href={allPostsHref(filters, page.nextCursor)} className={secondaryButtonClass}>Older posts</Link> : null}
        </nav>
      ) : null}
    </div>
  )
}
