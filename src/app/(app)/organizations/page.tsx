import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { Clock3, Search, ShieldAlert } from 'lucide-react'
import { getAccessContext } from '@/features/access/server'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { canUpgradeOrganization, isOrganizationBillingContact } from '@/features/billing/billing-access'
import { accessRoleLabel } from '@/features/organizations/access-request-labels'
import { organizationAccessRequestRepository } from '@/features/organizations/access-request-repository'
import { OrganizationAccessPanel, StatusChip } from '@/features/organizations/components/organization-access-panel'
import { OrganizationApplicationForm } from '@/features/organizations/components/organization-application-form'
import { OrganizationCard, VerifiedMark } from '@/features/organizations/components/organization-card'
import { OrganizationStatusBadge } from '@/features/profiles/components/organization-status-badge'
import { OrganizationCardMenu } from '@/features/organizations/components/leave-organization'
import { OrganizationLogo } from '@/features/organizations/components/organization-logo'
import { NewOrganizationPanel } from '@/features/organizations/components/new-organization-panel'
import { PhoneShowMoreList } from '@/features/organizations/components/phone-show-more-list'
import { DismissibleSuggestion } from '@/features/ranking/components/dismissible-suggestion'
import { getDiscoverOrganizationsForYou } from '@/features/ranking/suggestions'
import { RequestAccessForm, type RequestAccessState } from '@/features/organizations/components/request-access-form'
import { organizationManageHref, organizationPlanBillingHref } from '@/features/organizations/organization-page-profile'
import { organizationRepository } from '@/features/organizations/repository'
import { organizationWorkspaceRepository } from '@/features/organizations/workspace-repository'
import { buttonClass } from '@/components/ui/interactive-styles'
import { cn } from '@/lib/cn'

export const metadata: Metadata = { title: 'Organizations' }

function SectionHeader({ id, title, description, meta, className = '' }: { id: string; title: string; description?: string; meta?: ReactNode; className?: string }) {
  return (
    <div className={`mb-3 ${className}`}>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 id={id} className="text-lg font-bold text-navy-950 max-md:text-[17px]">{title}</h2>
        {meta}
      </div>
      {/* Phones: section intros are hidden (no page intros on phones). */}
      {description ? <p className="mt-0.5 max-w-3xl text-sm leading-6 text-muted max-md:hidden">{description}</p> : null}
    </div>
  )
}

const REGISTER_INTRO = 'For shipping and maritime companies, wellbeing and support services, training bodies, public bodies, associations and more. Sea N Shore verifies each organization before its workspace can publish.'
const VERIFICATION_NOTE = 'Verification confirms an organization is genuine. It does not start an Organization Pro subscription or give anyone extra permissions.'

const primaryButton = cn(buttonClass({ variant: 'primary', size: 'sm' }), 'flex-1 px-3')
const secondaryButton = cn(buttonClass({ variant: 'secondary', size: 'sm' }), 'flex-1 px-3')

/** Round G (G5): the one plain reason line on a personalised Discover card. */
function reasonChip(reason: string | null) {
  return reason ? <span className="text-xs font-semibold text-ocean-800">{reason}</span> : undefined
}

export default async function OrganizationsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; register?: string | string[]; name?: string | string[] }>
}) {
  const params = await searchParams
  const rawQuery = Array.isArray(params.q) ? params.q[0] : params.q
  const query = rawQuery?.trim().slice(0, 100) ?? ''
  const registerRequested = (Array.isArray(params.register) ? params.register[0] : params.register) === '1'
  // "Can't find it? Create its page" from the profile organization picker fills in the name.
  const prefillName = (Array.isArray(params.name) ? params.name[0] : params.name)?.trim().slice(0, 160) || undefined
  const user = await requireAwsUser()
  const [state, requests, memberships, followedOrganizations, searchResults, access, pendingCounts, discover] = await Promise.all([
    organizationRepository.getUserOrganizationState(user.id),
    organizationRepository.listUserAccessRequests(user.id),
    organizationRepository.listUserOrganizations(user.id),
    organizationWorkspaceRepository.listFollowedOrganizations(user.id),
    query.length >= 2 ? organizationRepository.searchCompanies(query) : Promise.resolve([]),
    getAccessContext(user.id),
    organizationAccessRequestRepository.countPendingForManager(user.id),
    // Round G (G5): personalised when ranking_settings.suggestions is on; else the verified list (v1).
    getDiscoverOrganizationsForYou(6).catch(() => null).then((personal) => personal ?? organizationWorkspaceRepository.listDiscoverOrganizations(user.id, 6).catch(() => null)),
  ])
  const nowIso = new Date().toISOString()

  const editable = state.kind === 'application' && (state.status === 'changes_requested' || state.status === 'rejected')
    ? await organizationRepository.getOrganizationApplication(user.id, state.applicationId)
    : null
  const canRegister = state.kind === 'none' || (state.kind === 'application' && state.status === 'approved')
  const memberCompanyIds = new Set(memberships.map((organization) => organization.id))
  if (state.kind === 'application') memberCompanyIds.add(state.company.id)
  const pendingCompanyIds = new Set(requests.filter((request) => request.status === 'pending').map((request) => request.company.id))
  const applicationInProgress = state.kind === 'application' && state.status !== 'approved' && !memberships.some((organization) => organization.id === state.company.id)
  const waitingTotal = Object.values(pendingCounts).reduce((sum, value) => sum + value, 0)
  const cards = await organizationWorkspaceRepository.listOrganizationCards(
    [...memberships.map((organization) => organization.id), ...(applicationInProgress && state.kind === 'application' ? [state.company.id] : [])],
    user.id,
  )
  const cardById = new Map(cards.map((card) => [card.id, card]))

  function requestState(companyId: string): RequestAccessState {
    if (memberCompanyIds.has(companyId)) return 'member'
    if (pendingCompanyIds.has(companyId)) return 'pending'
    return 'none'
  }

  const applicationCard = applicationInProgress && state.kind === 'application' ? cardById.get(state.company.id) : null

  return (
    // Phones: one column in this order: Your pages, Find an organization, then the rest.
    <div className="mx-auto w-full max-w-page-wide space-y-8 py-2 sm:py-4 max-md:flex max-md:flex-col max-md:gap-6 max-md:space-y-0 max-md:py-0">
      <header className="rounded-2xl border border-mist-100 bg-white p-5 shadow-[var(--shadow-card)] sm:p-6 max-md:rounded-none max-md:border-0 max-md:bg-transparent max-md:p-0 max-md:shadow-none">
        <h1 className="text-2xl font-bold tracking-tight text-navy-950 max-md:text-lg">Organizations</h1>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-muted max-md:hidden">
          Join the organizations you work with, or register a new one. Your personal account stays yours: each organization&apos;s owner and administrators decide who joins and with which role.
        </p>
        <nav aria-label="On this page" className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold max-md:-mx-4 max-md:mt-2 max-md:flex-nowrap max-md:gap-2 max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none] max-md:[&>a]:inline-flex max-md:[&>a]:min-h-8 max-md:[&>a]:shrink-0 max-md:[&>a]:items-center max-md:[&>a]:whitespace-nowrap max-md:[&>a]:rounded-full max-md:[&>a]:border max-md:[&>a]:border-mist-300 max-md:[&>a]:bg-white max-md:[&>a]:px-3.5 max-md:[&>a]:text-navy-800 max-md:[&>a]:no-underline">
          <a href="#your-pages" className="text-ocean-700 hover:underline">Your pages</a>
          {requests.length ? <a href="#your-requests" className="text-ocean-700 hover:underline">Your requests</a> : null}
          <a href="#find" className="text-ocean-700 hover:underline">Find an organization</a>
          <a href="#update-application" className="text-ocean-700 hover:underline">{editable ? 'Update your application' : 'Register an organization'}</a>
          <a href="#discover" className="text-ocean-700 hover:underline">Discover</a>
        </nav>
      </header>

      <section aria-labelledby="your-organizations" id="your-pages" className="scroll-mt-24">
        <SectionHeader
          id="your-organizations"
          title="Your pages"
          meta={waitingTotal ? <p className="text-sm font-medium text-amber-800">{waitingTotal} {waitingTotal === 1 ? 'request needs' : 'requests need'} your decision</p> : null}
        />

        {memberships.length || applicationInProgress ? (
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {memberships.map((organization) => {
              const card = cardById.get(organization.id)
              if (!card) return null
              const accessMembership = access.organizationMemberships.find((entry) => entry.companyId === organization.id)
              const waiting = pendingCounts[organization.id] ?? 0
              return (
                <li key={organization.id} className="min-w-0">
                  <OrganizationCard
                    organization={card}
                    meta={(
                      <>
                        <StatusChip tone="neutral">{accessRoleLabel(organization.role)}</StatusChip>
                        {organization.verified ? <StatusChip tone="success">Verified</StatusChip> : <StatusChip tone="warning">Not verified yet</StatusChip>}
                        <StatusChip tone={accessMembership?.plan === 'organization_pro' ? 'info' : 'neutral'}>
                          {accessMembership?.plan === 'organization_pro' ? 'Organization Pro' : 'Free plan'}
                        </StatusChip>
                      </>
                    )}
                    actions={(
                      <div className="space-y-2">
                        {waiting ? (
                          <Link href={organizationManageHref(organization.slug, 'requests')} className="flex min-h-9 items-center justify-center rounded-lg border border-amber-200 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100">
                            {waiting} {waiting === 1 ? 'request' : 'requests'} waiting
                          </Link>
                        ) : null}
                        <div className="flex gap-2">
                          <Link href={'/organizations/' + organization.slug} className={secondaryButton} aria-label={`View ${organization.name} page`}>View page</Link>
                          <Link href={organizationManageHref(organization.slug)} className={primaryButton} aria-label={`Manage ${organization.name}`}>Manage</Link>
                          {/* Round F: Leave organization, for every member whatever their role. */}
                          <OrganizationCardMenu companyId={organization.id} organizationName={organization.name} />
                        </div>
                        {canUpgradeOrganization(access, organization.id) ? (
                          <Link
                            href={organizationPlanBillingHref(organization.slug)}
                            className={cn(buttonClass({ variant: 'secondary', size: 'sm' }), 'flex px-3')}
                            aria-label={`Upgrade ${organization.name} to Organization Pro`}
                          >
                            Upgrade to Organization Pro
                          </Link>
                        ) : isOrganizationBillingContact(access, organization.id) ? (
                          <Link href={organizationPlanBillingHref(organization.slug)} className="block text-center text-xs font-semibold text-ocean-700 hover:underline" aria-label={`Plan & billing for ${organization.name}`}>
                            Plan & billing
                          </Link>
                        ) : null}
                      </div>
                    )}
                  />
                </li>
              )
            })}

            {applicationInProgress && state.kind === 'application' ? (
              <li className="min-w-0">
                <article className="flex h-full flex-col rounded-2xl border border-dashed border-mist-200 bg-white p-4 shadow-[var(--shadow-card)]">
                  <div className="flex items-center gap-3">
                    <OrganizationLogo company={{ id: state.company.id, name: state.company.name, logoPath: applicationCard?.logoPath ?? null }} size="md" />
                    <div className="min-w-0">
                      <p className="truncate font-bold text-navy-950">{state.company.name}</p>
                      <p className="text-xs text-muted">Application</p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <StatusChip tone="neutral">Owner</StatusChip>
                    {state.status === 'pending' ? <StatusChip tone="info">Sea N Shore is reviewing</StatusChip> : null}
                    {state.status === 'changes_requested' ? <StatusChip tone="warning">Changes requested</StatusChip> : null}
                    {state.status === 'rejected' ? <StatusChip tone="danger">Not approved</StatusChip> : null}
                    {state.status === 'suspended' ? <StatusChip tone="danger">Suspended</StatusChip> : null}
                  </div>
                  <div className="mt-auto flex gap-2 pt-4">
                    <Link href={'/organizations/' + state.company.slug} className={secondaryButton}>View page</Link>
                    {editable ? <a href="#update-application" className={primaryButton}>Update application</a> : null}
                  </div>
                </article>
              </li>
            ) : null}
          </ul>
        ) : (
          <p className="rounded-2xl border border-dashed border-mist-200 bg-white px-4 py-6 text-sm leading-6 text-muted">
            {pendingCompanyIds.size
              ? <>Your request to join is waiting for approval. You can follow it under <a href="#your-requests" className="font-semibold text-ocean-700 hover:underline">Your requests</a>.</>
              : 'You are not part of an organization yet. Find the one you work with below and request access, or register it if it is not on Sea N Shore.'}
          </p>
        )}

        {state.kind === 'application' && state.status === 'pending' ? (
          <div className="mt-3 flex gap-3 rounded-xl border border-sky-100 bg-sky-50 px-4 py-3 text-sky-950">
            <Clock3 className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
            <div>
              <h3 className="font-bold">Organization verification in progress</h3>
              <p className="mt-0.5 text-sm leading-6">Sea N Shore is reviewing {state.company.name}. You will see the result here. Verification and paid Organization Pro access remain separate.</p>
            </div>
          </div>
        ) : null}

        {state.kind === 'application' && state.status === 'suspended' ? (
          <div className="mt-3 flex gap-3 rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-red-950">
            <ShieldAlert className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
            <div>
              <h3 className="font-bold">Organization access suspended</h3>
              <p className="mt-0.5 text-sm leading-6">{state.company.name} cannot publish or decide access requests until Sea N Shore resolves the review.{state.adminReviewNote ? ` Note from Sea N Shore: ${state.adminReviewNote}` : ''}</p>
            </div>
          </div>
        ) : null}
      </section>

      {requests.length ? (
        <section aria-labelledby="your-requests-heading" id="your-requests" className="scroll-mt-24 max-md:order-2">
          <SectionHeader id="your-requests-heading" title="Your requests" description="Requests go to each organization's owner and administrators. If nobody responds within 7 days, or you disagree with a decision, you can ask Sea N Shore to review it." />
          <div className="overflow-hidden rounded-2xl border border-mist-100 bg-white shadow-[var(--shadow-card)]">
            <OrganizationAccessPanel initialRequests={requests} nowIso={nowIso} />
          </div>
        </section>
      ) : null}

      <section aria-labelledby="find-organization" id="find" className="scroll-mt-24 rounded-2xl border border-mist-100 bg-white p-4 shadow-[var(--shadow-card)] sm:p-5 max-md:order-1">
        <h2 id="find-organization" className="text-lg font-bold text-navy-950 max-md:text-[17px]">Find your organization</h2>
        <p className="mt-0.5 max-w-3xl text-sm leading-6 text-muted max-md:hidden">Search before registering so the same organization is not listed twice.</p>
        <form method="get" action="/organizations" className="mt-3 flex flex-col gap-2 sm:flex-row" role="search">
          <label className="relative flex-1">
            <span className="sr-only">Search organizations</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <input
              type="search"
              name="q"
              defaultValue={query}
              minLength={2}
              maxLength={100}
              placeholder="Company, charity, institute or other organization"
              className="min-h-11 w-full rounded-xl border border-mist-100 bg-white pl-9 pr-3 text-sm text-navy-950 outline-none focus:border-ocean-500 focus:ring-2 focus:ring-ocean-100"
            />
          </label>
          <button type="submit" className="min-h-11 cursor-pointer rounded-xl bg-navy-950 px-5 text-sm font-bold text-white hover:bg-navy-900">Search</button>
        </form>

        {query ? (
          <div className="mt-4">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-navy-950">Organization search results for &ldquo;{query}&rdquo;</h3>
              <Link href="/organizations" className="text-sm font-semibold text-ocean-700 hover:underline">Clear search</Link>
            </div>
            {query.length < 2 ? (
              <p className="rounded-xl border border-dashed border-mist-200 bg-white px-4 py-5 text-sm text-muted">Enter at least 2 characters to search.</p>
            ) : searchResults.length ? (
              <ul className="divide-y divide-mist-100 overflow-hidden rounded-xl border border-mist-100 bg-white">
                {searchResults.map((organization) => (
                  <li key={organization.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2">
                        <Link href={'/organizations/' + organization.slug} className="font-semibold text-navy-950 hover:text-ocean-700 hover:underline">{organization.name}</Link>
                        {organization.verified ? <StatusChip tone="success">Verified</StatusChip> : <OrganizationStatusBadge organization={organization} />}
                      </p>
                      <p className="mt-0.5 truncate text-sm text-muted">
                        {organization.companyType ?? 'Organization'}{organization.website ? ` · ${organization.website.replace(/^https?:\/\//, '')}` : ''}
                      </p>
                    </div>
                    <div className="sm:max-w-sm sm:shrink-0">
                      {organization.unclaimed ? (
                        // Nobody manages an unclaimed page, so nobody could approve a request to join.
                        <div className="text-sm sm:text-right">
                          <Link href={`/organizations/${organization.slug}/claim`} className="inline-flex min-h-9 items-center rounded-lg border border-mist-200 bg-white px-3 text-xs font-bold text-navy-950 transition hover:border-ocean-300 hover:bg-ocean-50">
                            Claim this page
                          </Link>
                          <p className="mt-1 text-xs text-muted">Nobody manages this page yet.</p>
                        </div>
                      ) : (
                        <RequestAccessForm company={organization} initialState={requestState(organization.id)} compact />
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-xl border border-dashed border-mist-200 bg-white px-4 py-5 text-sm text-muted">
                No organization matches &ldquo;{query}&rdquo;. Check the spelling or try a shorter name. If it is not on Sea N Shore yet, register it below.
              </p>
            )}
          </div>
        ) : null}
      </section>

      <section aria-labelledby="register-organization" id="update-application" className="scroll-mt-24 max-md:order-2">
        <SectionHeader
          id="register-organization"
          title={editable ? 'Update your organization application' : 'Register a new organization'}
          description={editable ? undefined : REGISTER_INTRO}
          // Phones: the collapsed "Register a new organization" button is the whole section until opened.
          className={!editable && canRegister ? 'max-md:hidden' : ''}
        />
        {editable ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">
              <strong>{state.kind === 'application' && state.status === 'rejected' ? 'Sea N Shore did not approve this application.' : 'Sea N Shore asked for changes.'}</strong>
              {state.kind === 'application' && state.adminReviewNote ? <> Review note: {state.adminReviewNote}</> : null}
              {' '}Update the details below and resubmit.
            </div>
            <OrganizationApplicationForm mode="resubmit" applicationId={state.kind === 'application' ? state.applicationId : ''} initial={editable} />
          </div>
        ) : canRegister ? (
          <NewOrganizationPanel initiallyOpen={registerRequested} prefillName={prefillName} phoneIntro={`${REGISTER_INTRO} ${VERIFICATION_NOTE}`} />
        ) : state.kind === 'application' && state.status === 'pending' ? (
          <p className="text-sm leading-6 text-muted">You can register another organization once Sea N Shore has reviewed {state.company.name}.</p>
        ) : (
          <p className="text-sm leading-6 text-muted">Registering new organizations is paused while {state.kind === 'application' ? state.company.name : 'your organization'} is suspended.</p>
        )}
      </section>

      <section aria-labelledby="following" className="max-md:order-2">
        <SectionHeader id="following" title="Following" meta={followedOrganizations.length ? <p className="text-sm font-medium text-muted">{followedOrganizations.length}</p> : null} />
        {followedOrganizations.length ? (
          <ul className="flex flex-wrap gap-2">
            {followedOrganizations.map((organization) => (
              <li key={organization.id}>
                <Link
                  href={'/organizations/' + organization.slug}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-mist-200 bg-white py-1 pl-1 pr-3 text-sm font-semibold text-navy-950 transition hover:border-ocean-200 hover:bg-ocean-50"
                >
                  <OrganizationLogo company={organization} size="xs" />
                  {organization.name}
                  {organization.verified ? <VerifiedMark className="size-3.5" /> : null}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm leading-6 text-muted">You are not following any organizations yet. Open an organization and choose Follow to see its updates.</p>
        )}
      </section>

      <section aria-labelledby="discover-heading" id="discover" className="scroll-mt-24 max-md:order-2">
        <SectionHeader
          id="discover-heading"
          title="Discover organizations"
          description="Verified shipping companies, training bodies, welfare and wellbeing services on Sea N Shore. Follow them to see their jobs, events and updates."
        />
        {discover === null ? (
          <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">Suggestions could not be loaded right now. Reload the page to try again.</p>
        ) : discover.length ? (
          <PhoneShowMoreList
            className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
            initial={3}
            moreLabel="See more organizations"
            items={discover.map((organization) => ({
              key: organization.id,
              node: 'reason' in organization ? (
                <DismissibleSuggestion kind="org" targetId={organization.id} name={organization.name}>
                  <OrganizationCard organization={organization} meta={reasonChip((organization as { reason: string | null }).reason)} />
                </DismissibleSuggestion>
              ) : <OrganizationCard organization={organization} />,
            }))}
          />
        ) : (
          <p className="text-sm leading-6 text-muted">You already follow every verified organization we can suggest. Use search to find more.</p>
        )}
      </section>

      {/* Phones: hidden; the same note is shown with the registration form. */}
      <p className="text-xs leading-5 text-muted max-md:hidden">
        {VERIFICATION_NOTE}
      </p>
    </div>
  )
}
