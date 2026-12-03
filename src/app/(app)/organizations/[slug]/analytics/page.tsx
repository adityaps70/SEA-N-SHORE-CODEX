import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { BookOpen, BriefcaseBusiness, CalendarDays, Crown, UsersRound } from 'lucide-react'
import { canUseCapability } from '@/features/access/policy'
import { getAccessContext } from '@/features/access/server'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { isOrganizationBillingContact } from '@/features/billing/billing-access'
import { OrganizationManageShell } from '@/features/organizations/components/organization-manage-shell'
import { OrganizationUpgradeAction } from '@/features/organizations/components/organization-upgrade-action'
import { loadManageShellContext } from '@/features/organizations/manage-context'
import { organizationWorkspaceRepository } from '@/features/organizations/workspace-repository'
import { ClosedOrganizationWorkspace } from '@/features/organizations/components/organization-closed-state'

export const metadata: Metadata = { title: 'Organization analytics' }

export default async function OrganizationAnalyticsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const user = await requireAwsUser()
  const workspace = await organizationWorkspaceRepository.getBySlug(slug)
  if (!workspace) notFound()
  // Organization closure (0116): its members see the closed state; everyone else gets not found.
  if (workspace.closure) return await ClosedOrganizationWorkspace({ userId: user.id, workspace })

  const access = await getAccessContext(user.id)
  const membership = access.organizationMemberships.find((entry) => entry.companyId === workspace.id)
  if (!membership) notFound()

  const canViewAnalytics = canUseCapability(access, 'analytics.view', { companyId: workspace.id })
  const [metrics, shell] = await Promise.all([
    canViewAnalytics ? organizationWorkspaceRepository.getMetrics(workspace.id) : null,
    loadManageShellContext(user.id, workspace.id, access),
  ])

  return (
    <OrganizationManageShell workspace={workspace} active="analytics" {...shell}>
      <div>
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-ocean-700 max-md:hidden">Organization Pro</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-navy-950 max-md:sr-only">Workspace analytics</h1>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-muted max-md:hidden">
          One cross-module view of the organization’s activity across Jobs, Events and Learning.
        </p>
      </div>

      {metrics ? (
        <section aria-label="Workspace metrics" className="grid gap-4 max-md:grid-cols-2 max-md:gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {[
            { label: 'Published jobs', value: metrics.publishedJobs, icon: BriefcaseBusiness },
            { label: 'Job applications', value: metrics.applications, icon: UsersRound },
            { label: 'Published events', value: metrics.publishedEvents, icon: CalendarDays },
            { label: 'Event attendees', value: metrics.attendees, icon: UsersRound },
            { label: 'Published courses', value: metrics.publishedCourses, icon: BookOpen },
            { label: 'Course enrollments', value: metrics.enrollments, icon: UsersRound },
          ].map((metric) => {
            const Icon = metric.icon
            return (
              <article key={metric.label} className="rounded-2xl border border-mist-100 bg-white p-5 shadow-[var(--shadow-card)] max-md:rounded-xl max-md:p-3">
                <Icon aria-hidden="true" className="size-5 text-ocean-700 max-md:size-4" />
                <p className="mt-4 text-3xl font-bold text-navy-950 max-md:mt-2 max-md:text-2xl">{metric.value}</p>
                <p className="mt-1 text-sm font-semibold text-muted max-md:mt-0.5 max-md:text-xs">{metric.label}</p>
              </article>
            )
          })}
        </section>
      ) : (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5 sm:p-6">
          <div className="flex gap-3">
            <Crown className="mt-0.5 size-5 shrink-0 text-amber-900" aria-hidden="true" />
            <div>
              <h2 className="font-bold text-amber-950">Analytics access is not enabled for this workspace role</h2>
              <p className="mt-2 text-sm leading-6 text-amber-900">
                Organization analytics requires Organization Pro and an Owner, Administrator or Analyst role.
              </p>
              <OrganizationUpgradeAction slug={workspace.slug} canBuy={isOrganizationBillingContact(access, workspace.id)} plan={membership.plan} verified={membership.verified} />
            </div>
          </div>
        </section>
      )}
    </OrganizationManageShell>
  )
}
