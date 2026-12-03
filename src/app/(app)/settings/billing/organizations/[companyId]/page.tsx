import type { Metadata } from 'next'
import Link from 'next/link'
import { MobilePageBar } from '@/components/navigation/mobile-page-bar'
import { notFound } from 'next/navigation'
import { z } from 'zod'
import { ShieldCheck } from 'lucide-react'
import { canUseCapability, closedOrganizationMembership } from '@/features/access/policy'
import { getAccessContext } from '@/features/access/server'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { canManageOrganizationBilling } from '@/features/billing/billing-access'
import { CheckoutNotice, PlanBillingPanel } from '@/features/billing/components/plan-billing-panel'
import { PaymentHistory } from '@/features/billing/components/payment-history'
import { paymentHistoryRepository, paymentHistoryRows, type PaymentHistoryEntry } from '@/features/billing/payment-history'
import { loadCheckoutNotice, loadPlanBillingView } from '@/features/billing/page-data'
import { billingRepository } from '@/features/billing/repository'

export const metadata: Metadata = { title: 'Organization billing · Settings' }

type SearchParams = Promise<Record<string, string | string[] | undefined>>

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}

/**
 * Organization Pro for one workspace. Only its approved owner or administrators can see
 * this page and buy, cancel or change the plan (checked again in every server action).
 */
async function ClosedOrganizationBilling({ companyId }: { companyId: string }) {
  const [billing, payments] = await Promise.all([
    billingRepository.getOrganizationBillingOverview(companyId),
    paymentHistoryRepository.listForCompany(companyId).catch((error: unknown) => {
      console.error('payment_history_unavailable', { message: error instanceof Error ? error.message : null })
      return null as PaymentHistoryEntry[] | null
    }),
  ])
  if (!billing) notFound()
  const paymentRows = payments ? paymentHistoryRows(payments) : []
  return (
    <div className="mx-auto w-full max-w-page-narrow space-y-6 py-2 max-md:space-y-4 max-md:pt-0 sm:py-5">
      <MobilePageBar backHref="/settings/billing" title={billing.company.name} />
      <header>
        <Link href="/settings/billing" className="text-sm font-bold text-ocean-700 underline-offset-2 transition-colors hover:text-navy-950 hover:underline max-md:hidden">
          ← Membership & billing
        </Link>
        <p className="mt-4 text-xs font-bold uppercase tracking-[0.16em] text-ocean-700 max-md:mt-0">Organization billing</p>
        <h1 className="mt-1 break-words text-3xl font-semibold tracking-tight text-navy-950 max-md:text-xl">{billing.company.name}</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
          This organization has been closed. Its plan can’t be bought or changed; its payment records stay here.
        </p>
      </header>
      <PaymentHistory
        rows={paymentRows}
        unavailable={!payments}
        description="Organization Pro payments and seat packs bought for this organization. Seat packs have a GST tax invoice; subscription payments have a payment receipt."
      />
    </div>
  )
}

export default async function OrganizationBillingPage({
  params,
  searchParams,
}: {
  params: Promise<{ companyId: string }>
  searchParams?: SearchParams
}) {
  const { companyId } = await params
  if (!z.string().uuid().safeParse(companyId).success) notFound()

  const user = await requireAwsUser()
  const access = await getAccessContext(user.id)
  // Organization closure (0116): the owner and administrators of a closed organization keep its billing records,
  // read only. Nothing can be bought or changed (refused again in every billing action).
  const closedMembership = closedOrganizationMembership(access, companyId)
  if (closedMembership) {
    if (closedMembership.role !== 'owner' && closedMembership.role !== 'administrator') notFound()
    return await ClosedOrganizationBilling({ companyId })
  }
  // billing.manage comes with Organization Pro; owners and administrators of a free
  // organization must also be able to reach this page to buy it.
  if (!canManageOrganizationBilling(access, companyId) && !canUseCapability(access, 'billing.manage', { companyId })) notFound()

  const billing = await billingRepository.getOrganizationBillingOverview(companyId)
  if (!billing) notFound()

  const query = (await searchParams) ?? {}
  const subject = { kind: 'company' as const, companyId }
  const [view, checkoutNotice, payments] = await Promise.all([
    loadPlanBillingView(subject, { viewerId: user.id }),
    loadCheckoutNotice(first(query.checkout), subject),
    // Round H (H7): read-only payment records for Payment history; the page still renders without them.
    paymentHistoryRepository.listForCompany(companyId).catch((error: unknown) => {
      console.error('payment_history_unavailable', { message: error instanceof Error ? error.message : null })
      return null as PaymentHistoryEntry[] | null
    }),
  ])
  const paymentRows = payments ? paymentHistoryRows(payments) : []
  const canBuy = canManageOrganizationBilling(access, companyId)
  const blockedMessage = !canBuy
    ? 'Only the organization’s owner or an administrator can buy or change this plan.'
    : !billing.company.verified
      ? 'Organization Pro can be bought once Sea N Shore has verified this organization, because its features only work for verified organizations.'
      : null

  return (
    <div className="mx-auto w-full max-w-page-narrow space-y-6 py-2 max-md:space-y-4 max-md:pt-0 sm:py-5">
      <MobilePageBar backHref="/settings/billing" title={billing.company.name} />
      <header>
        <Link href="/settings/billing" className="text-sm font-bold text-ocean-700 underline-offset-2 transition-colors hover:text-navy-950 hover:underline max-md:hidden">
          ← Membership & billing
        </Link>
        <div className="mt-4 flex flex-col gap-3 max-md:mt-0 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 max-md:hidden">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-ocean-700">Organization billing</p>
            <h1 className="mt-1 break-words text-3xl font-semibold tracking-tight text-navy-950">{billing.company.name}</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
              Organization Pro for this workspace, renewing automatically through our payment provider, Cashfree. Only the owner and administrators can manage it.
            </p>
          </div>
          <span className={`w-fit shrink-0 rounded-full px-3 py-1.5 text-xs font-bold ${
            billing.company.verified ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'
          }`}>
            {billing.company.verified ? 'Verified organization' : 'Organization verification required'}
          </span>
        </div>
      </header>

      {checkoutNotice ? <CheckoutNotice notice={checkoutNotice.notice} checkoutId={checkoutNotice.checkoutId} /> : null}

      <PlanBillingPanel
        view={view}
        target={{ kind: 'organization', companyId }}
        eyebrow="Organization plan"
        description="Organization Pro unlocks the organization page, jobs, events and courses, multiple admins, applicant and student management, analytics, branding and team permissions."
        blockedMessage={blockedMessage}
        noticeCheckoutId={checkoutNotice?.checkoutId ?? null}
        anchorId="organization-pro"
        highlight={first(query.plan) === 'organization_pro'}
      />

      {paymentRows.length || !payments ? (
        <PaymentHistory
          rows={paymentRows}
          unavailable={!payments}
          description="Organization Pro payments and seat packs bought for this organization. Seat packs have a GST tax invoice; subscription payments have a payment receipt."
        />
      ) : null}

      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
        <div className="flex gap-3">
          <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-amber-800" />
          <div>
            <h2 className="font-bold text-amber-950">Payment does not replace verification</h2>
            <p className="mt-1 text-sm leading-6 text-amber-900">
              Organization Pro unlocks features for a verified organization. Members still use them through their approved workspace role.
            </p>
            <Link href="/plans" className="mt-3 inline-flex text-sm font-bold text-amber-950 hover:underline">
              Compare plan capabilities →
            </Link>
          </div>
        </div>
      </section>
    </div>
  )
}
