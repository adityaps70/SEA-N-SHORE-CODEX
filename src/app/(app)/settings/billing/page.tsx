import type { Metadata } from 'next'
import { readOwnFoundingBadge } from '@/features/billing/founding-badge-repository'
import { FoundingBadgeVisibility } from '@/features/billing/components/founding-badge-visibility'
import { FoundingMemberCard } from '@/features/billing/components/founding-member-card'
import { FoundingMemberCheckout } from '@/features/billing/components/founding-member-checkout'
import { FoundingMemberPlanStatus } from '@/features/billing/components/founding-member-plan-status'
import { foundingCurrentPlan } from '@/features/billing/founding-member-current-plan'
import { createFoundingMemberRepository, type FoundingCardState } from '@/features/billing/founding-member-repository'
import { getGatewayByName } from '@/features/payments/provider'
import Link from 'next/link'
import { MobilePageBar } from '@/components/navigation/mobile-page-bar'
import { ShieldCheck } from 'lucide-react'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { getAccessContext } from '@/features/access/server'
import { planPriceLine } from '@/features/billing/billing-view'
import { CollapsiblePlanSection } from '@/features/billing/components/collapsible-plan-section'
import { OrganizationProChooser } from '@/features/billing/components/organization-pro-chooser'
import { CheckoutNotice, PlanBillingPanel } from '@/features/billing/components/plan-billing-panel'
import { PaymentHistory } from '@/features/billing/components/payment-history'
import { paymentHistoryRepository, paymentHistoryRows, type PaymentHistoryEntry } from '@/features/billing/payment-history'
import { organizationProCandidates, resolveOrganizationProPath } from '@/features/billing/organization-pro-path'
import { loadCheckoutNotice, loadPlanBillingView } from '@/features/billing/page-data'
import { subscriptionRepository } from '@/features/billing/subscription-repository'
import type { PlanPrice } from '@/features/billing/subscription-types'
import { organizationRepository } from '@/features/organizations/repository'
import { publicTrialOfferLabel } from '@/features/billing/trial-copy'

export const metadata: Metadata = { title: 'Membership & billing · Settings' }

type SearchParams = Promise<Record<string, string | string[] | undefined>>

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}

const CREATOR_PRO_DESCRIPTION = 'Creator Pro is for independent recruiters, trainers, consultants, coaches and event organizers: post jobs, create events and publish courses.'

/**
 * Personal plan (Creator Pro) and the organization plans this member manages, both
 * renewing through the payment provider Cashfree.
 * - ?plan=organization_pro (from /plans): the organizations first, each with its plan and
 *   "Upgrade to Organization Pro"; Creator Pro stays a summary card until asked for.
 * - ?plan=creator_pro: the Creator Pro checkout first, as before.
 * - no plan: both as summaries; Creator Pro opens by itself when the member has no
 *   organization, or when it needs attention (a payment problem or a mandate in progress).
 * Cashfree's return route adds ?checkout=<id>. The organization checkout itself lives on
 * /settings/billing/organizations/<id> (canManageOrganizationBilling is checked there and
 * in every billing action).
 */
export default async function BillingSettingsPage({ searchParams }: { searchParams?: SearchParams }) {
  const user = await requireAwsUser()
  const params = (await searchParams) ?? {}
  const requestedPlan = first(params.plan)
  const subject = { kind: 'profile' as const, profileId: user.id }
  const [access, organizationData, view, checkoutNotice, prices, payments, closedOrganizations, foundingBadge, founding, cashfreeReady] = await Promise.all([
    getAccessContext(user.id),
    Promise.all([
      organizationRepository.listUserOrganizations(user.id),
      organizationRepository.getUserOrganizationState(user.id),
    ]).catch((error: unknown) => {
      console.error('billing_organizations_unavailable', { message: error instanceof Error ? error.message : null })
      return null
    }),
    loadPlanBillingView(subject, { viewerId: user.id }),
    loadCheckoutNotice(first(params.checkout), subject),
    subscriptionRepository.listActivePrices().catch(() => [] as PlanPrice[]),
    // Round H (H7): read-only payment records for Payment history; the page still renders without them.
    paymentHistoryRepository.listForProfile(user.id).catch((error: unknown) => {
      console.error('payment_history_unavailable', { message: error instanceof Error ? error.message : null })
      return null as PaymentHistoryEntry[] | null
    }),
    // Organization closure (0116): closed organizations the member managed keep their billing records (read only).
    Promise.resolve().then(() => organizationRepository.listUserClosedOrganizations(user.id)).catch(() => [] as Array<{ id: string; name: string; closedAt: string }>),
    // The Founding Member badge switch shows only to its holders (owner, 28 Dec 2026).
    readOwnFoundingBadge(user.id),
    // Founding Member (owner, 29 Dec 2026): the card while the switch is on and before its end date, or the buyer's own
    // plan. Website only. A failed read hides it.
    createFoundingMemberRepository().card(user.id, new Date()).catch((): FoundingCardState => ({ visible: false })),
    getGatewayByName('cashfree').then(Boolean).catch(() => false),
  ])
  const [organizations, application] = organizationData ?? [[], { kind: 'none' as const }]
  const organizationPath = organizationData ? resolveOrganizationProPath({ access, organizations, application }) : null
  const candidates = organizationProCandidates(access, organizations)

  const wantsOrganizationPro = requestedPlan === 'organization_pro'
  const wantsCreatorPro = requestedPlan === 'creator_pro'
  const hasOrganizations = organizations.length > 0 || (application.kind === 'application' && application.status !== 'approved')
  const personalNeedsAttention = view.state === 'past_due' || Boolean(view.pending)
  const creatorOpen = Boolean(checkoutNotice)
    || wantsCreatorPro
    || (!wantsOrganizationPro && (!hasOrganizations || personalNeedsAttention))

  const creatorPanel = (
    <PlanBillingPanel
      view={view}
      target={{ kind: 'personal' }}
      eyebrow="Personal plan"
      description={CREATOR_PRO_DESCRIPTION}
      highlight={wantsCreatorPro}
      blockedMessage={access.accountActive ? null : 'Your account is restricted right now, so plans can’t be bought. Contact the Sea N Shore team for help.'}
      noticeCheckoutId={checkoutNotice?.checkoutId ?? null}
      anchorId="creator-pro"
    />
  )
  const creatorSection = (
    <CollapsiblePlanSection
      anchorId="creator-pro"
      eyebrow="Personal plan"
      title={view.headline}
      statusLabel={view.statusLabel}
      summary={view.state === 'free'
        ? 'Creator Pro is for independent recruiters, trainers, consultants, coaches and event organizers who publish under their own name.'
        : 'For independent recruiters, trainers, consultants, coaches and event organizers who publish under their own name.'}
      priceLine={view.state === 'free' ? planPriceLine(prices, 'creator_pro') : view.current?.priceLabel ?? null}
      note={view.state === 'free' ? view.trialOffer : null}
      openLabel={view.state === 'free' ? 'Get Creator Pro' : 'Manage Creator Pro'}
      defaultOpen={creatorOpen}
    >
      {creatorPanel}
    </CollapsiblePlanSection>
  )
  const organizationSection = (
    <OrganizationProChooser
      path={organizationPath}
      candidates={candidates}
      priceLine={planPriceLine(prices, 'organization_pro')}
      trialLine={publicTrialOfferLabel('organization_pro')}
      highlight={wantsOrganizationPro}
    />
  )
  const wantsFounding = requestedPlan === 'founding_member'
  const foundingSection = founding.visible ? (
    <FoundingMemberCard
      state={founding}
      action={founding.status === 'member'
        ? <FoundingMemberPlanStatus order={founding.order} />
        : <FoundingMemberCheckout paymentsConfigured={cashfreeReady} currentPlan={foundingCurrentPlan(view)} blockedMessage={access.accountActive ? null : 'Your account is restricted right now, so plans can’t be bought. Contact the Sea N Shore team for help.'} />}
    />
  ) : null
  const foundingFirst = Boolean(founding.visible && (wantsFounding || founding.status === 'member'))

  const paymentRows = payments ? paymentHistoryRows(payments) : []
  const history = paymentRows.length || !payments ? (
    <PaymentHistory
      rows={paymentRows}
      unavailable={!payments}
      description="Your Creator Pro payments, courses you bought and event tickets. Course purchases have a GST tax invoice; subscription payments and event tickets have a payment receipt."
    />
  ) : null

  return (
    <div className="mx-auto w-full max-w-page-narrow space-y-6 py-2 max-md:space-y-4 max-md:pt-0 sm:py-5">
      <MobilePageBar backHref="/settings" title="Plan & billing" />
      {/* Phones: the page bar is the title; your plan and its status are the first card below. */}
      <header className="max-md:hidden">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-ocean-700">Account</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight text-navy-950">Membership & billing</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
          Your personal plan and the organization plans you manage. Paid plans renew automatically through our payment provider, Cashfree, until you cancel auto-renew.
        </p>
      </header>

      {checkoutNotice ? <CheckoutNotice notice={checkoutNotice.notice} checkoutId={checkoutNotice.checkoutId} /> : null}

      {foundingBadge.holds ? <FoundingBadgeVisibility initialHidden={foundingBadge.hidden} /> : null}

      {foundingFirst ? foundingSection : null}

      {wantsOrganizationPro ? (
        <>
          {organizationSection}
          {creatorSection}
          {foundingFirst ? null : foundingSection}
          {history}
        </>
      ) : (
        <>
          {creatorSection}
          {foundingFirst ? null : foundingSection}
          {history}
          {organizationSection}
        </>
      )}

      {closedOrganizations.length ? (
        <section aria-labelledby="closed-organizations-heading" className="rounded-2xl border border-mist-100 bg-white p-5">
          <h2 id="closed-organizations-heading" className="font-bold text-navy-950">Closed organizations</h2>
          <p className="mt-1 text-sm leading-6 text-muted">Their plans can’t be changed. Their payment records stay available.</p>
          <ul className="mt-3 space-y-2">
            {closedOrganizations.map((organization) => (
              <li key={organization.id} className="text-sm">
                <Link href={`/settings/billing/organizations/${organization.id}`} className="font-semibold text-ocean-700 underline-offset-2 hover:underline">
                  {organization.name} · billing records
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
        <div className="flex gap-3">
          <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-amber-800" />
          <div>
            <h2 className="font-bold text-amber-950">Payment does not replace verification</h2>
            <p className="mt-1 text-sm leading-6 text-amber-900">
              A paid plan can unlock a capability, but recruiter, trainer, event-host and organization verification still determine whether that capability can actually be used.
            </p>
            <Link href="/plans" className="mt-2 inline-flex text-sm font-bold text-amber-950 hover:underline">
              Compare plans →
            </Link>
          </div>
        </div>
      </section>
    </div>
  )
}
