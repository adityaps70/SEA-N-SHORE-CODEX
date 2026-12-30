import type { Metadata } from 'next'
import Link from '@/components/navigation/intent-link'
import { notFound } from 'next/navigation'
import { Building2, Globe, Lock, Search, ShieldCheck } from 'lucide-react'
import { MobilePageBar } from '@/components/navigation/mobile-page-bar'
import { canAccessPlatformAdmin } from '@/features/admin/access'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { CommunityIconEditor, CommunityMediaControls } from '@/features/community/components/community-media-controls'
import { CommunityModerationPanel } from '@/features/community/components/community-moderation-panel'
import { EditGroupForm } from '@/features/community/components/edit-group-form'
import { communityCategoryRepository } from '@/features/community/category-repository'
import { GroupCover, GroupIconTile } from '@/features/community/components/group-icon-tile'
import { GroupMembersList } from '@/features/community/components/group-members-list'
import { GroupMembershipButton } from '@/features/community/components/group-membership-button'
import { GroupPageMenu } from '@/features/community/components/group-page-menu'
import { JoinRequestsPanel } from '@/features/community/components/join-requests-panel'
import { WelcomePostPrompt } from '@/features/community/components/welcome-post-prompt'
import { shouldShowWelcomePrompt } from '@/features/community/welcome-post'
import { communityRepository } from '@/features/community/repository'
import {
  GROUP_PAGE_TABS,
  GROUP_ROLE_LABELS,
  groupHref,
  groupTabHref,
  parseGroupPageTab,
  viewerAdministersGroup,
  viewerCanSeeGroupContent,
  viewerIsActiveMember,
  type GroupJoinPolicy,
  type GroupMember,
} from '@/features/community/types'
import { FeedList } from '@/features/feed/components/feed-list'
import { PostComposer } from '@/features/feed/components/post-composer'
import { getFeedPage } from '@/features/feed/queries'
import { OrganizationPageTabs } from '@/features/organizations/components/organization-page-tabs'
import { PageSection } from '@/features/organizations/components/organization-page-content'
import { getOwnProfile } from '@/features/profiles/queries'
import { createMediaImageSrc } from '@/lib/images/media-image-src'
import { pluralize } from '@/lib/format'
import { feedVideoConversionEnabled } from '@/features/feed/video-conversion-switch'

/**
 * SEO round 1 (6b): the full community page for signed-in members, unchanged (posts, members, moderators,
 * join requests and moderation). Signed-out visitors get the about-only public-page.tsx; ./page.tsx picks.
 */
export async function signedInCommunityMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const user = await requireAwsUser().catch(() => null)
  const group = user ? await communityRepository.getBySlug(user.id, slug).catch(() => null) : null
  if (!group || group.archived) return { title: 'Group' }
  return { title: group.name, description: group.description || undefined }
}

type SearchParams = Promise<{ tab?: string | string[]; q?: string | string[]; requests?: string | string[]; edit?: string | string[]; mediaUpload?: string | string[] }>

function single(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value) ?? ''
}

async function withAvatars(members: GroupMember[]) {
  return Promise.all(members.map(async (member) => ({
    ...member,
    avatarUrl: member.avatarPath ? await createMediaImageSrc(member.avatarPath).catch(() => null) : null,
  })))
}

function JoinToSee({ what, group }: { what: string; group: { name: string; id: string; visibility: 'public' | 'private'; joinPolicy: GroupJoinPolicy; viewerMembership: { status: 'active' | 'pending' | 'removed'; role: 'member' | 'admin' | 'owner' } | null } }) {
  return (
    <div className="rounded-xl border border-dashed border-mist-200 bg-mist-50/60 px-4 py-8 text-center">
      <Lock aria-hidden="true" className="mx-auto size-6 text-muted" />
      <p className="mt-2 font-semibold text-navy-950">Join to see {what}</p>
      <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-muted">
        {group.name} is a private group. Its {what} are visible to members{group.joinPolicy === 'approval' ? ' once a moderator approves your request' : ' once you join'}.
      </p>
      <div className="mx-auto mt-4 flex max-w-xs justify-center">
        <GroupMembershipButton groupId={group.id} groupName={group.name} visibility={group.visibility} joinPolicy={group.joinPolicy} initialStatus={group.viewerMembership?.status ?? null} role={group.viewerMembership?.role ?? null} appearance="page" />
      </div>
    </div>
  )
}

export async function SignedInCommunityPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams?: SearchParams }) {
  const { slug } = await params
  const search = (await searchParams) ?? {}
  const user = await requireAwsUser()
  const group = await communityRepository.getBySlug(user.id, slug)
  if (!group || group.archived) notFound()

  const isMember = viewerIsActiveMember(group)
  // Round 9C: Sea N Shore administrators moderate every community (settings, approvals, posts, media).
  const viewerIsPlatformAdmin = await canAccessPlatformAdmin(user.id)
  const isAdmin = viewerAdministersGroup(group) || viewerIsPlatformAdmin
  const isOwner = group.viewerMembership?.status === 'active' && group.viewerMembership.role === 'owner'
  // The banner and photo are managed by the owner, moderators and platform administrators.
  const canManageMedia = isAdmin
  const canSee = viewerCanSeeGroupContent(group) || viewerIsPlatformAdmin
  const requestsRequested = single(search.requests) === '1'
  const tab = requestsRequested ? 'members' : parseGroupPageTab(search.tab, isMember ? 'posts' : 'about')
  const editing = isAdmin && single(search.edit) === '1'
  const memberQuery = single(search.q).trim().slice(0, 100)
  const pagePath = groupHref(group.slug)

  const [admins, profile, feedPage, members, requests, moderators, pendingCount, categories] = await Promise.all([
    tab === 'about' ? communityRepository.listMembers(group.id, { adminsOnly: true, limit: 20 }).then(withAvatars).catch((): GroupMember[] => []) : [],
    tab === 'posts' && isMember ? getOwnProfile() : null,
    tab === 'posts' && canSee ? getFeedPage({ groupId: group.id }) : null,
    tab === 'members' && canSee ? communityRepository.listMembers(group.id, { search: memberQuery }).then(withAvatars) : [],
    // Waiting requests are listed for moderators whatever the join setting: switching to Open never approves them.
    tab === 'members' && isAdmin ? communityRepository.listPendingRequests(group.id).then(withAvatars) : [],
    tab === 'posts' && canSee ? communityRepository.listMembers(group.id, { adminsOnly: true, limit: 200 }).catch((): GroupMember[] => []) : [],
    // Round H (H7): the Moderation panel's join-request count (the Members tab lists the requests themselves).
    isAdmin && tab !== 'members' ? communityRepository.countPendingRequests(group.id).catch(() => 0) : 0,
    // Round I (I2): the edit form's category picker.
    editing ? communityCategoryRepository.listPickerOptions() : [],
  ])
  // "Owner" / "Moderator" chips next to the author of posts inside the community.
  const roleBadges = Object.fromEntries(moderators.filter((entry) => entry.role !== 'member').map((entry) => [entry.profileId, GROUP_ROLE_LABELS[entry.role] as 'Owner' | 'Moderator']))
  const showJoinRequests = isAdmin && (group.joinPolicy === 'approval' || requests.length > 0)
  // Round H (H7): a new community's owner is asked for a welcome post until an owner or moderator has posted.
  const showWelcomePrompt = tab === 'posts' && isOwner && Boolean(profile) && shouldShowWelcomePrompt({
    isOwner,
    postAuthorIds: (feedPage?.posts ?? []).map((post) => post.author.id),
    moderatorIds: moderators.map((entry) => entry.profileId),
  })

  const tabs = GROUP_PAGE_TABS.map((entry) => ({ ...entry, href: groupTabHref(group.slug, entry.id) }))
  const visibilityLabel = group.visibility === 'private' ? 'Private group' : 'Public group'
  const VisibilityIcon = group.visibility === 'private' ? Lock : Globe

  return (
    <div className="mx-auto w-full max-w-page-wide py-2 sm:py-4 max-md:py-0">
      <MobilePageBar backHref="/community" title={group.name} className="max-md:mb-0" />
      <div className="space-y-4 max-md:space-y-2">
        {single(search.mediaUpload) === "failed" && canManageMedia ? <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">Community created. The banner/photo didn’t upload — you can add it from the community page.</div> : null}
        <section aria-labelledby="group-name" className="rounded-2xl border border-mist-100 bg-white shadow-[var(--shadow-card)] max-md:-mx-4 max-md:rounded-none max-md:border-x-0 max-md:border-t-0 max-md:shadow-none">
          <div className="relative">
            <GroupCover coverUrl={group.coverUrl} name={group.name} className="h-32 rounded-t-2xl sm:h-44 max-md:h-28 max-md:rounded-none" />
            {canManageMedia ? (
              <div className="absolute right-3 top-3 z-10">
                <CommunityMediaControls groupId={group.id} kind="cover" hasImage={Boolean(group.coverUrl)} canManage />
              </div>
            ) : null}
          </div>
          <div className="px-4 sm:px-6">
            <div className="relative -mt-10 w-fit sm:-mt-12">
              {/* Round H (H6): Change / Remove sit in an overlay (hover, focus or the touch Edit button), never over the photo. */}
              <CommunityIconEditor groupId={group.id} hasImage={Boolean(group.iconUrl)} canManage={canManageMedia}>
                <GroupIconTile icon={group.icon} iconUrl={group.iconUrl} size="xl" />
              </CommunityIconEditor>
            </div>
            <div className="mt-3 min-w-0">
              <h1 id="group-name" className="break-words text-2xl font-bold tracking-tight text-navy-950 sm:text-[1.75rem] max-md:text-[22px] max-md:leading-7">{group.name}</h1>
              <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted">
                <VisibilityIcon aria-hidden="true" className="size-3.5" />
                <span>{visibilityLabel}</span>
                <span aria-hidden="true">·</span>
                <Link href={groupTabHref(group.slug, 'members')} scroll={false} className="font-semibold text-ocean-700 hover:underline">{pluralize(group.memberCount, 'member')}</Link>
                {group.viewerMembership?.status === 'pending' ? <span className="rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs font-bold text-amber-900">Request pending</span> : null}
              </p>
            </div>
            <div className="mt-4 flex flex-wrap items-start gap-2 max-md:flex-nowrap max-md:items-center">
              <GroupMembershipButton
                groupId={group.id}
                groupName={group.name}
                visibility={group.visibility}
                joinPolicy={group.joinPolicy}
                initialStatus={group.viewerMembership?.status ?? null}
                role={group.viewerMembership?.role ?? null}
                appearance="page"
              />
              <GroupPageMenu groupId={group.id} groupName={group.name} pagePath={pagePath} editHref={isAdmin ? `${groupTabHref(group.slug, 'about')}&edit=1` : null} />
            </div>
            <div className="mt-4 border-t border-mist-100 max-md:-mx-4 max-md:mt-3 max-md:px-1">
              <OrganizationPageTabs tabs={tabs} active={tab} label={`${group.name} sections`} />
            </div>
          </div>
        </section>

        {isAdmin && tab !== 'members' ? (
          <CommunityModerationPanel
            pendingCount={pendingCount}
            approvalRequired={group.joinPolicy === 'approval'}
            requestsHref={`${pagePath}?requests=1`}
            membersHref={groupTabHref(group.slug, 'members')}
            editHref={`${groupTabHref(group.slug, 'about')}&edit=1`}
          />
        ) : null}

        {tab === 'about' ? (
          <>
            {editing ? (
              <PageSection id="edit-group-heading" title="Edit group">
                <EditGroupForm group={group} doneHref={groupTabHref(group.slug, 'about')} categories={categories} />
              </PageSection>
            ) : null}
            <PageSection id="about-heading" title="About">
              {group.ownerOrganization ? (
                <p className="mb-3 flex items-center gap-1.5 text-sm text-muted">
                  <Building2 aria-hidden="true" className="size-4 text-ocean-700" />
                  <span>By <Link href={`/organizations/${group.ownerOrganization.slug}`} className="font-semibold text-ocean-700 hover:underline">{group.ownerOrganization.name}</Link></span>
                </p>
              ) : null}
              <p className="mb-3 text-sm text-muted">
                {group.joinPolicy === 'approval' ? 'Approval required — a moderator approves join requests.' : 'Open — anyone can join.'}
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
            <PageSection id="admins-heading" title="Moderators">
              {admins.length ? (
                <GroupMembersList groupId={group.id} members={admins} viewerId={user.id} canManage={false} />
              ) : <p className="text-sm text-muted">This group has no active moderators yet.</p>}
            </PageSection>
          </>
        ) : null}

        {tab === 'posts' ? (
          !canSee ? (
            <PageSection id="posts-heading" title="Posts"><JoinToSee what="posts" group={group} /></PageSection>
          ) : (
            // Owner (15 Nov): posts sit in the home feed's column width (max-w-feed), with the same cards and media.
            <div className="mx-auto w-full max-w-feed space-y-4 max-md:space-y-2" data-testid="community-posts-column">
              {showWelcomePrompt ? <WelcomePostPrompt group={{ id: group.id, name: group.name, description: group.description }} /> : null}
              {isMember && profile ? (
                <PostComposer profile={profile} group={{ id: group.id, name: group.name }} videoConversion={feedVideoConversionEnabled()} />
              ) : !isMember ? (
                <div className="rounded-2xl border border-mist-100 bg-white px-4 py-3 text-sm text-muted shadow-[var(--shadow-card)] max-md:-mx-4 max-md:rounded-none max-md:border-x-0 max-md:shadow-none">
                  <ShieldCheck aria-hidden="true" className="mr-1.5 inline size-4 text-ocean-700" />
                  Join {group.name} to post here. Members see group posts in their Home feed too.
                </div>
              ) : null}
              {feedPage && feedPage.posts.length ? (
                <FeedList key={`group:${group.id}:${feedPage.posts.map((post) => `${post.id}:${post.updatedAt}`).join('|')}`} initialPage={feedPage} scope={{ groupId: group.id }} roleBadges={roleBadges} />
              ) : (
                <div className="rounded-2xl border border-dashed border-mist-200 bg-white px-5 py-10 text-center shadow-[var(--shadow-card)] max-md:-mx-4 max-md:rounded-none max-md:border-x-0 max-md:shadow-none">
                  <p className="font-semibold text-navy-950">No posts in {group.name} yet</p>
                  <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-muted">{isMember ? 'Start the first discussion: a question, a lesson from the fleet or something the group should know.' : 'Join the group to start the first discussion.'}</p>
                </div>
              )}
            </div>
          )
        ) : null}

        {tab === 'members' ? (
          !canSee ? (
            <PageSection id="members-heading" title="Members"><JoinToSee what="members" group={group} /></PageSection>
          ) : (
            <>
              {showJoinRequests ? (
                <PageSection id="join-requests-heading" title={requests.length ? `Join requests (${requests.length})` : 'Join requests'} className={requestsRequested ? 'ring-2 ring-ocean-200' : ''}>
                  <JoinRequestsPanel groupId={group.id} requests={requests} />
                </PageSection>
              ) : null}
              <PageSection
                id="members-heading"
                title={`Members (${group.memberCount})`}
                action={(
                  <form action={pagePath} method="get" role="search" className="relative">
                    <input type="hidden" name="tab" value="members" />
                    <label htmlFor="member-search" className="sr-only">Search members</label>
                    <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
                    <input id="member-search" name="q" type="search" defaultValue={memberQuery} maxLength={100} placeholder="Search members" className="min-h-9 w-56 max-w-full rounded-lg border border-mist-200 bg-white pl-9 pr-3 text-sm text-ink outline-none focus:border-ocean-500 focus:ring-2 focus:ring-ocean-100" />
                  </form>
                )}
              >
                {members.length
                  ? <GroupMembersList groupId={group.id} members={members} viewerId={user.id} canManage={isAdmin} canTransferOwnership={isOwner} />
                  : <p className="text-sm text-muted">{memberQuery ? `No members match “${memberQuery}”.` : 'No members yet.'}</p>}
              </PageSection>
            </>
          )
        ) : null}
      </div>
    </div>
  )
}
