import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Building2 } from 'lucide-react'
import { closedOrganizationMembership } from '@/features/access/policy'
import { getAccessContext } from '@/features/access/server'
import { canUsePlatformAdminAuthority } from '@/features/admin/mfa-gate'
import type { OrganizationWorkspace } from '../workspace-repository'

export function formatClosedDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(date)
}

/**
 * Organization closure (0116): what a member of a closed organization sees on its page and in its workspace
 * (Manage, Team, Branding, Analytics, Training). Plain text, no workspace tools. Owners and administrators keep a
 * link to the organization's billing records, which stay available.
 */
export function OrganizationClosedState({
  name,
  closedAt,
  billingHref,
}: {
  name: string
  closedAt: string
  billingHref?: string | null
}) {
  return (
    <section
      aria-labelledby="organization-closed-heading"
      className="mx-auto w-full max-w-page-narrow rounded-2xl border border-mist-100 bg-white p-6 shadow-[var(--shadow-card)]"
    >
      <div className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-mist-50 text-navy-950">
          <Building2 aria-hidden="true" className="size-5" />
        </span>
        <div className="min-w-0">
          <h1 id="organization-closed-heading" className="text-xl font-bold tracking-tight text-navy-950">This organization has been closed</h1>
          <p className="mt-0.5 break-words text-sm text-muted">{name} · closed on {formatClosedDate(closedAt)}</p>
        </div>
      </div>
      <p className="mt-4 text-sm leading-6 text-ink">
        Its page, jobs and other listings are no longer shown on Sea N Shore, and nothing can be changed or published
        for it. Your own records stay available.
      </p>
      {billingHref ? (
        <p className="mt-3 text-sm">
          <Link href={billingHref} className="font-semibold text-ocean-700 underline-offset-2 hover:underline">
            See the organization’s billing records
          </Link>
        </p>
      ) : null}
    </section>
  )
}

/**
 * A closed organization's page or workspace screen: its approved members (and Sea N Shore administrators) see the
 * closed state; everyone else gets "not found", as for any page that is not shown.
 */
export async function ClosedOrganizationWorkspace({
  userId,
  workspace,
}: {
  userId: string
  workspace: Pick<OrganizationWorkspace, 'id' | 'name'> & { closure?: OrganizationWorkspace['closure'] }
}) {
  if (!workspace.closure) notFound()
  const access = await getAccessContext(userId)
  const membership = closedOrganizationMembership(access, workspace.id)
  if (!membership && !(await canUsePlatformAdminAuthority(userId).catch(() => false))) notFound()
  const billingContact = membership?.role === 'owner' || membership?.role === 'administrator'
  return (
    <OrganizationClosedState
      name={workspace.name}
      closedAt={workspace.closure.closedAt}
      billingHref={billingContact ? `/settings/billing/organizations/${workspace.id}` : null}
    />
  )
}
