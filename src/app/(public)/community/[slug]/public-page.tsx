import Link from '@/components/navigation/intent-link'
import { notFound } from 'next/navigation'
import { Building2, Globe, Lock } from 'lucide-react'
import { buttonClass, textLinkClass } from '@/components/ui/interactive-styles'
import { GroupCover, GroupIconTile } from '@/features/community/components/group-icon-tile'
import { communityRepository } from '@/features/community/repository'
import { groupHref } from '@/features/community/types'
import { PageSection } from '@/features/organizations/components/organization-page-content'
import { authHrefWithReturn } from '@/lib/auth/return-path'
import { cn } from '@/lib/cn'
import { pluralize } from '@/lib/format'

/**
 * SEO round 1 (6b): a public community's about page for signed-out visitors and search engines: name,
 * photo, banner, category, member count, description and rules, with sign-in to join. Owner-approved: no
 * member list, no posts and no moderator names (group posts were written for members only). Private,
 * archived and load-test communities are not found.
 */
export async function PublicCommunityPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const group = await communityRepository.getPublicBySlug(slug)
  if (!group) notFound()

  const path = groupHref(group.slug)

  return (
    <div className="mx-auto w-full max-w-page-wide py-2 sm:py-4 max-md:py-0">
      <div className="space-y-4 max-md:space-y-2">
        <section aria-labelledby="group-name" className="rounded-2xl border border-mist-100 bg-white shadow-[var(--shadow-card)] max-md:-mx-4 max-md:rounded-none max-md:border-x-0 max-md:border-t-0 max-md:shadow-none">
          <GroupCover coverUrl={group.coverUrl} name={group.name} className="h-32 rounded-t-2xl sm:h-44 max-md:h-28 max-md:rounded-none" />
          <div className="px-4 pb-5 sm:px-6">
            <div className="relative -mt-10 w-fit sm:-mt-12">
              <GroupIconTile icon={group.icon} iconUrl={group.iconUrl} size="xl" />
            </div>
            <div className="mt-3 min-w-0">
              <h1 id="group-name" className="break-words text-2xl font-bold tracking-tight text-navy-950 sm:text-[1.75rem] max-md:text-[22px] max-md:leading-7">{group.name}</h1>
              <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted">
                <Globe aria-hidden="true" className="size-3.5" />
                <span>Public group</span>
                <span aria-hidden="true">·</span>
                <span>{pluralize(group.memberCount, 'member')}</span>
                {group.category && !group.category.hidden ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{group.category.name}</span>
                  </>
                ) : null}
              </p>
              {group.ownerOrganization ? (
                <p className="mt-2 flex items-center gap-1.5 text-sm text-muted">
                  <Building2 aria-hidden="true" className="size-4 text-ocean-700" />
                  <span>By <Link href={`/organizations/${group.ownerOrganization.slug}`} className={textLinkClass}>{group.ownerOrganization.name}</Link></span>
                </p>
              ) : null}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
              <Link href={authHrefWithReturn('/auth/sign-in', path)} className={cn(buttonClass(), 'max-sm:w-full')}>Sign in to join</Link>
              <p className="text-sm text-muted">
                New to Sea N Shore?{' '}
                <Link href={authHrefWithReturn('/auth/sign-up', path)} className={textLinkClass}>Create a free account</Link>
              </p>
            </div>
          </div>
        </section>

        <PageSection id="about-heading" title="About">
          <p className="mb-3 text-sm text-muted">
            {group.joinPolicy === 'approval' ? 'Approval required — a moderator approves join requests.' : 'Open — any member can join.'}
          </p>
          {group.description
            ? <p className="whitespace-pre-line text-sm leading-7 text-ink">{group.description}</p>
            : <p className="text-sm text-muted">The moderators have not added a description yet.</p>}
        </PageSection>
        <PageSection id="rules-heading" title="Rules">
          {group.rules
            ? <p className="whitespace-pre-line text-sm leading-7 text-ink">{group.rules}</p>
            : <p className="text-sm text-muted">Keep it professional and useful. The moderators have not written specific rules yet.</p>}
        </PageSection>
        <PageSection id="members-only-heading" title="Posts and members">
          <p className="flex gap-2 text-sm leading-6 text-muted">
            <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ocean-700" />
            <span>Posts and the member list are for Sea N Shore members. Sign in to read the discussions and join {group.name}.</span>
          </p>
        </PageSection>
      </div>
    </div>
  )
}
