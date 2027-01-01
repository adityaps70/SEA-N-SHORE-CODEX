import Link from 'next/link'
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { BarChart3, CreditCard, ExternalLink, GraduationCap, Handshake, Inbox, LayoutDashboard, Lock, Palette, UsersRound } from 'lucide-react'
import { MobilePageBar } from '@/components/navigation/mobile-page-bar'
import { organizationManageHref, organizationPlanBillingHref } from '../organization-page-profile'
import { OrganizationLogo } from './organization-logo'

export type ManageNavId = 'overview' | 'requests' | 'team' | 'branding' | 'analytics' | 'billing' | 'training' | 'opportunities'

type NavItem = {
  id: ManageNavId
  label: string
  href: string
  icon: LucideIcon
  badge?: number
  locked?: boolean
}

/**
 * Frame for every "Manage page" screen: organization identity, a link back to the
 * public page and the section navigation (side bar on desktop, scrollable row on phones).
 */
export function OrganizationManageShell({
  workspace,
  active,
  summary,
  showRequests,
  pendingRequests = 0,
  locked = {},
  showBilling = false,
  showTraining = false,
  showOpportunities = false,
  children,
}: {
  workspace: { id: string; slug: string; name: string; logoPath: string | null }
  active: ManageNavId
  /** One line under the name, e.g. "Owner · Free plan". */
  summary?: string | null
  /** Requests are shown to owners, administrators and Sea N Shore reviewers. */
  showRequests: boolean
  pendingRequests?: number
  /** Sections the viewer cannot use yet; they stay reachable and explain why. */
  locked?: Partial<Record<'team' | 'branding' | 'analytics', boolean>>
  /** "Plan & billing" is shown to the owner and administrators, on the free plan too. */
  showBilling?: boolean
  /** D3: "Crew training" for the owner, administrators and learning managers. */
  showTraining?: boolean
  /** Franchise and partnership listings, for the owner and administrators while that section is switched on. */
  showOpportunities?: boolean
  children: ReactNode
}) {
  const slug = workspace.slug
  const items: NavItem[] = [
    { id: 'overview', label: 'Overview', href: organizationManageHref(slug), icon: LayoutDashboard },
    ...(showRequests ? [{ id: 'requests' as const, label: 'Requests', href: organizationManageHref(slug, 'requests'), icon: Inbox, badge: pendingRequests }] : []),
    // Early in the list so it is visible without scrolling the phone section row.
    ...(showBilling ? [{ id: 'billing' as const, label: 'Plan & billing', href: organizationPlanBillingHref(slug), icon: CreditCard }] : []),
    ...(showTraining ? [{ id: 'training' as const, label: 'Crew training', href: `/organizations/${slug}/training`, icon: GraduationCap }] : []),
    ...(showOpportunities ? [{ id: 'opportunities' as const, label: 'Opportunities', href: `/organizations/${slug}/opportunities`, icon: Handshake }] : []),
    { id: 'team', label: 'Team & roles', href: `/organizations/${slug}/team`, icon: UsersRound, locked: locked.team },
    { id: 'branding', label: 'Branding', href: `/organizations/${slug}/branding`, icon: Palette, locked: locked.branding },
    { id: 'analytics', label: 'Analytics', href: `/organizations/${slug}/analytics`, icon: BarChart3, locked: locked.analytics },
  ]

  const activeLabel = items.find((item) => item.id === active)?.label ?? 'Overview'

  return (
    <div className="mx-auto w-full max-w-page-wide space-y-4 py-2 sm:py-4 max-md:space-y-3 max-md:py-0">
      {/* Phones: back to the public page, and the section name in the bar. */}
      <MobilePageBar backHref={`/organizations/${slug}`} title={`Manage · ${activeLabel}`} />
      <div className="flex flex-col gap-3 rounded-2xl border border-mist-100 bg-white p-4 shadow-[var(--shadow-card)] sm:flex-row sm:items-center sm:justify-between max-md:gap-0 max-md:rounded-none max-md:border-0 max-md:bg-transparent max-md:p-0 max-md:shadow-none">
        <div className="flex min-w-0 items-center gap-3">
          <OrganizationLogo company={workspace} size="md" className="max-md:size-10 max-md:rounded-lg" />
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-ocean-700 max-md:hidden">Manage page</p>
            <p className="truncate text-lg font-bold text-navy-950 max-md:text-[15px] max-md:font-semibold">{workspace.name}</p>
            {summary ? <p className="truncate text-sm text-muted max-md:text-[13px]">{summary}</p> : null}
          </div>
        </div>
        {/* The back arrow in the phone bar returns to the page. */}
        <Link
          href={`/organizations/${slug}`}
          className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-mist-200 bg-white px-4 text-sm font-bold text-navy-950 transition hover:border-ocean-300 hover:bg-ocean-50 max-md:hidden"
        >
          View page <ExternalLink aria-hidden="true" className="size-4" />
        </Link>
      </div>

      <div className="grid gap-4 lg:grid-cols-[14rem_minmax(0,1fr)] lg:items-start">
        <nav aria-label="Manage page sections" className="relative min-w-0 rounded-2xl border border-mist-100 bg-white p-1.5 shadow-[var(--shadow-card)] lg:sticky lg:top-24 max-md:-mx-4 max-md:rounded-none max-md:border-x-0 max-md:px-2 max-md:shadow-none">
          {/* Phones: a fade at the right edge hints that the row scrolls sideways. */}
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 bg-gradient-to-l from-white to-transparent md:hidden" />
          <ul className="flex gap-1 overflow-x-auto [scrollbar-width:none] lg:flex-col lg:overflow-visible max-md:snap-x max-md:scroll-px-2 max-md:pr-8">
            {items.map((item) => {
              const current = item.id === active
              const Icon = item.icon
              return (
                <li key={item.id} className="shrink-0 max-md:snap-start">
                  <Link
                    href={item.href}
                    aria-current={current ? 'page' : undefined}
                    className={`flex min-h-10 cursor-pointer items-center gap-2.5 whitespace-nowrap rounded-xl px-3 text-sm font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-ocean-500 max-md:min-h-11 max-md:rounded-full ${current
                      ? 'bg-ocean-50 text-ocean-800'
                      : 'text-navy-900 hover:bg-mist-50'}`}
                  >
                    <Icon aria-hidden="true" className={`size-4 shrink-0 ${current ? 'text-ocean-700' : 'text-muted'}`} />
                    <span className="flex-1">{item.label}</span>
                    {item.locked ? <Lock aria-label="Needs Organization Pro or another role" className="size-3.5 text-muted" /> : null}
                    {item.badge ? (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                        {item.badge}<span className="sr-only"> waiting</span>
                      </span>
                    ) : null}
                  </Link>
                </li>
              )
            })}
          </ul>
        </nav>
        <div className="min-w-0 space-y-4">{children}</div>
      </div>
    </div>
  )
}
