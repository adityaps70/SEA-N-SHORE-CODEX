import { createCashfreeSubscriptionsClient, type CashfreeSubscription, type CashfreeSubscriptionPayment } from '@/features/billing/cashfree-subscriptions'
import { loadCashfreeConfig, type CashfreeConfig } from '@/features/payments/cashfree-config'
import { cashfreeReportingFetch } from '@/features/payments/cashfree-health'
import type { CancelledAutoPayCheck, CancelledAutoPayStatus } from './membership-policy'

/**
 * "Give Organization Pro until <date>" (owner, 30 Dec 2026): a trial whose auto-pay was cancelled may be replaced only
 * when Cashfree confirms that no payment is waiting on it. READ ONLY: it reads each mandate (getSubscription) and its
 * payments (listSubscriptionPayments) with the billing code's own client, and makes no other call: it never changes
 * anything at the payment provider. Any doubt (not configured, another environment, unreachable, the payments list not offered, a
 * mandate that is not final) is 'unknown', and the caller changes nothing. Reference numbers are never logged.
 */

/** Mandate states after which Cashfree takes no more payments (subscription-service.ts, plus a link never approved). */
const FINAL_MANDATE_STATUSES = new Set(['CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED', 'LINK_EXPIRED'])

/** Pure: what one mandate's answer means. */
export function cancelledMandateStatus(subscription: Pick<CashfreeSubscription, 'status'>, payments: CashfreeSubscriptionPayment[] | null): CancelledAutoPayStatus {
  if (payments === null) return 'unknown'
  // A charge that went through means the organization paid; a ₹1 authorization (AUTH) is part of every setup.
  if (payments.some((payment) => payment.paymentType === 'CHARGE' && payment.status.toUpperCase() === 'SUCCESS')) return 'paid'
  if (payments.some((payment) => !['SUCCESS', 'FAILED', 'CANCELLED'].includes(payment.status.toUpperCase()))) return 'waiting'
  if (!FINAL_MANDATE_STATUSES.has(subscription.status.toUpperCase())) return 'unknown'
  return 'clear'
}

/** Pure: the answer for several mandates. Paid, then waiting, then unknown win over clear. */
export function combinedStatus(statuses: CancelledAutoPayStatus[]): CancelledAutoPayStatus {
  for (const status of ['paid', 'waiting', 'unknown'] as const) if (statuses.includes(status)) return status
  return 'clear'
}

type ReadOnlyClient = {
  getSubscription(subscriptionId: string): Promise<Pick<CashfreeSubscription, 'status'>>
  listSubscriptionPayments(subscriptionId: string): Promise<CashfreeSubscriptionPayment[] | null>
}

export function createCancelledAutoPayCheck(deps: {
  loadConfig?: () => Promise<CashfreeConfig | null>
  createClient?: (config: CashfreeConfig) => ReadOnlyClient
} = {}): CancelledAutoPayCheck {
  const loadConfig = deps.loadConfig ?? (() => loadCashfreeConfig())
  const createClient = deps.createClient ?? ((config: CashfreeConfig) => {
    const client = createCashfreeSubscriptionsClient(config, cashfreeReportingFetch('pg'))
    // Only the two reads are handed on.
    return { getSubscription: client.getSubscription, listSubscriptionPayments: client.listSubscriptionPayments }
  })

  return async (mandates) => {
    if (!mandates.length) return 'clear'
    try {
      const config = await loadConfig()
      if (!config) return 'unknown'
      const client = createClient(config)
      const statuses: CancelledAutoPayStatus[] = []
      for (const mandate of mandates) {
        if (mandate.environment !== config.environment) return 'unknown'
        const subscription = await client.getSubscription(mandate.providerSubscriptionId)
        const payments = await client.listSubscriptionPayments(mandate.providerSubscriptionId)
        statuses.push(cancelledMandateStatus(subscription, payments))
      }
      return combinedStatus(statuses)
    } catch (error) {
      console.error('admin_organization_pro_auto_pay_check_failed', { name: error instanceof Error ? error.name : null })
      return 'unknown'
    }
  }
}

export const checkCancelledAutoPay: CancelledAutoPayCheck = createCancelledAutoPayCheck()
