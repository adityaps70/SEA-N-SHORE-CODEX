import { z } from 'zod'
import { canUsePlatformAdminAuthority } from '@/features/admin/mfa-gate'
import { buildPlanBillingView, formatBillingDate } from './billing-view'
import { checkoutStateCopy, earlierPaymentWentThroughCopy, type CheckPlanCheckoutResult } from './checkout-messages'
import { PLAN_LABELS, planForSubject, TEST_BILLING_INTERVAL, type BillingSubject } from './plans'
import { subscriptionRepository, type SubscriptionRepository } from './subscription-repository'
import { subscriptionService, type SubscriptionService } from './subscription-service'
import { isSetAsideForEarlierPayment, type CheckoutRecord } from './subscription-types'
import { loadPlanTrialSettings, loadTrialOffer, subjectOutsideIndia, type TrialOfferView } from './trial-offer'

/** Server-side data for the billing pages (Creator Pro and Organization Pro). */

function sameSubject(checkout: CheckoutRecord, subject: BillingSubject) {
  if (checkout.subject.kind === 'profile') return subject.kind === 'profile' && checkout.subject.profileId === subject.profileId
  return subject.kind === 'company' && checkout.subject.companyId === subject.companyId
}

export async function loadPlanBillingView(subject: BillingSubject, deps: {
  repository?: SubscriptionRepository
  service?: Pick<SubscriptionService, 'isConfigured'>
  now?: Date
  /**
   * Owner (2 Dec): the signed-in viewer. When they are a platform administrator, the plan's admin-only test price (if
   * one is on) is offered on this page as well; for anyone else it is never read. The checkout checks again.
   */
  viewerId?: string
  isPlatformAdmin?: (userId: string) => Promise<boolean>
  /**
   * Auto-pay free trials (PR 4): which trial the subject is offered (default: trial-offer.ts loadTrialOffer, reusing
   * the billing read here). A failure falls back to trialOffer's rules with the default settings.
   */
  loadOffer?: (subject: BillingSubject, input: { now: Date; billing: Awaited<ReturnType<SubscriptionRepository['getSubjectBilling']>> }) => Promise<TrialOfferView>
} = {}) {
  const repository = deps.repository ?? subscriptionRepository
  const service = deps.service ?? subscriptionService
  const now = deps.now ?? new Date()
  const plan = planForSubject(subject)
  // Read alongside the billing state (the offer needs that state too); every read fails safe.
  const settings = deps.loadOffer ? null : loadPlanTrialSettings()
  const outsideIndia = deps.loadOffer ? null : subjectOutsideIndia(subject).catch(() => false)
  const loadOffer = deps.loadOffer ?? ((offerSubject: BillingSubject, input: { now: Date; billing: Awaited<ReturnType<SubscriptionRepository['getSubjectBilling']>> }) => loadTrialOffer(offerSubject, {
    now: input.now,
    billing: input.billing,
    settings: () => settings!,
    outsideIndia: () => outsideIndia!,
  }))
  const includeAdminTestPrice = deps.viewerId ? await (deps.isPlatformAdmin ?? canUsePlatformAdminAuthority)(deps.viewerId).catch(() => false) : false
  const [billing, prices, configuration, adminTestPrice] = await Promise.all([
    repository.getSubjectBilling(subject, now),
    repository.listActivePrices(),
    service.isConfigured().catch(() => ({ configured: false as const, environment: null })),
    includeAdminTestPrice
      ? repository.getActivePrice(plan, TEST_BILLING_INTERVAL, { includeAdminOnly: true }).catch(() => null)
      : Promise.resolve(null),
  ])
  const offer = await loadOffer(subject, { now, billing }).catch((error: unknown) => {
    console.error('billing_trial_offer_unavailable', { message: error instanceof Error ? error.message : null })
    return null
  })
  return buildPlanBillingView({ plan, billing, prices, configured: configuration.configured, now, adminTestPrice: adminTestPrice?.adminOnly ? adminTestPrice : null, offer: offer?.offer ?? null })
}

/**
 * The status banner after Cashfree sends the customer back (?checkout=<id>). Read from
 * the database (the return route has just asked Cashfree), and only for the viewer's
 * own subject, so the URL alone cannot show a false "active".
 */
export async function loadCheckoutNotice(checkoutId: string | undefined, subject: BillingSubject, repository: SubscriptionRepository = subscriptionRepository): Promise<{ checkoutId: string; notice: CheckPlanCheckoutResult } | null> {
  const id = z.string().uuid().safeParse(checkoutId)
  if (!id.success) return null
  const checkout = await repository.getCheckout(id.data).catch(() => null)
  if (!checkout || !sameSubject(checkout, subject)) return null
  const planLabel = PLAN_LABELS[checkout.planCode]
  const state = checkout.status === 'active' || checkout.status === 'on_hold'
    ? 'active'
    : checkout.status === 'pending_approval'
      ? 'pending_approval'
      : checkout.status === 'failed'
        ? 'failed'
        : checkout.status === 'created'
          ? 'waiting'
          : 'closed'
  if (isSetAsideForEarlierPayment(checkout)) return { checkoutId: checkout.id, notice: earlierPaymentWentThroughCopy(planLabel) }
  const notice = checkoutStateCopy(state, { planLabel, renewsOn: formatBillingDate(checkout.nextChargeAt) })
  if (state === 'waiting') {
    return {
      checkoutId: checkout.id,
      notice: {
        state: 'waiting',
        title: 'We haven’t received your approval yet',
        message: 'If you approved auto-pay in Cashfree, it can take a minute to reach us — check the status below. If you closed the window, no money was taken and you can start again.',
      },
    }
  }
  return { checkoutId: checkout.id, notice }
}
