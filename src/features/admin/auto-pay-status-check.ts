import { createCashfreeSubscriptionsClient, type CashfreeSubscription, type CashfreeSubscriptionPayment } from '@/features/billing/cashfree-subscriptions'
import { loadCashfreeConfig, type CashfreeConfig } from '@/features/payments/cashfree-config'
import { cashfreeReportingFetch } from '@/features/payments/cashfree-health'
import type { AutoPayCheckResult, AutoPaySetupKind, AutoPayStatus, AutoPayStatusCheck } from './membership-policy'

/**
 * "Give Organization Pro until <date>" (owner, 30 Dec 2026): a trial whose auto-pay was cancelled, or whose auto-pay
 * setup was started and never finished (older than 7 days), may be replaced only when Cashfree shows the setup has
 * ended with no payment waiting. READ ONLY: it reads each setup (getSubscription) and its payments
 * (listSubscriptionPayments) with the billing code's own client, and makes no other call: it never changes anything at
 * the payment provider. Any doubt (not configured, another environment, unreachable, the payments list not offered,
 * an unexpected state) is 'unknown', and the caller changes nothing. Reference numbers are never logged.
 *
 * The mapped answer carries no expiry for an unfinished setup, so `expiresAt` is null here; the caller shows the
 * expiry only when one is known.
 */

/** Mandate states after which Cashfree takes no more payments (subscription-service.ts, plus a link never approved). */
const FINAL_MANDATE_STATUSES = new Set(['CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED', 'LINK_EXPIRED'])

/** States of a setup still waiting to be approved (subscription-ledger.ts reads them as created / pending approval). */
const WAITING_SETUP_STATUSES = new Set(['INITIALIZED', 'BANK_APPROVAL_PENDING'])

/** Pure: what one setup's answer means. */
export function setupStatus(
  subscription: Pick<CashfreeSubscription, 'status'>,
  payments: CashfreeSubscriptionPayment[] | null,
  kind: AutoPaySetupKind = 'cancelled',
): AutoPayStatus {
  if (payments === null) return 'unknown'
  // A charge that went through means the organization paid; a ₹1 authorization (AUTH) is part of every setup.
  if (payments.some((payment) => payment.paymentType === 'CHARGE' && payment.status.toUpperCase() === 'SUCCESS')) return 'paid'
  if (payments.some((payment) => !['SUCCESS', 'FAILED', 'CANCELLED'].includes(payment.status.toUpperCase()))) return 'waiting'
  const status = subscription.status.toUpperCase()
  if (FINAL_MANDATE_STATUSES.has(status)) return 'clear'
  if (kind === 'unfinished' && WAITING_SETUP_STATUSES.has(status)) return 'pending_setup'
  return 'unknown'
}

/** Kept for a cancelled auto-pay: the answer for one mandate. */
export function cancelledMandateStatus(subscription: Pick<CashfreeSubscription, 'status'>, payments: CashfreeSubscriptionPayment[] | null): AutoPayStatus {
  return setupStatus(subscription, payments, 'cancelled')
}

const PRIORITY: readonly AutoPayStatus[] = ['paid', 'waiting', 'pending_setup', 'unknown']

/** Pure: the answer for several setups. Paid, then waiting, then a pending setup, then unknown win over clear. */
export function combinedStatus(statuses: AutoPayStatus[]): AutoPayStatus {
  for (const status of PRIORITY) if (statuses.includes(status)) return status
  return 'clear'
}

/** Pure: the deciding answer, with the kind of setup it is about. */
export function combinedResult(results: AutoPayCheckResult[]): AutoPayCheckResult {
  const status = combinedStatus(results.map((result) => result.status))
  return results.find((result) => result.status === status) ?? { status: 'clear', kind: 'cancelled', expiresAt: null }
}

type ReadOnlyClient = {
  getSubscription(subscriptionId: string): Promise<Pick<CashfreeSubscription, 'status'>>
  listSubscriptionPayments(subscriptionId: string): Promise<CashfreeSubscriptionPayment[] | null>
}

export function createAutoPayStatusCheck(deps: {
  loadConfig?: () => Promise<CashfreeConfig | null>
  createClient?: (config: CashfreeConfig) => ReadOnlyClient
} = {}): AutoPayStatusCheck {
  const loadConfig = deps.loadConfig ?? (() => loadCashfreeConfig())
  const createClient = deps.createClient ?? ((config: CashfreeConfig) => {
    const client = createCashfreeSubscriptionsClient(config, cashfreeReportingFetch('pg'))
    // Only the two reads are handed on.
    return { getSubscription: client.getSubscription, listSubscriptionPayments: client.listSubscriptionPayments }
  })

  return async (setups) => {
    const unknown = (kind: AutoPaySetupKind): AutoPayCheckResult => ({ status: 'unknown', kind, expiresAt: null })
    if (!setups.length) return { status: 'clear', kind: 'cancelled', expiresAt: null }
    try {
      const config = await loadConfig()
      if (!config) return unknown(setups[0]!.kind)
      const client = createClient(config)
      const results: AutoPayCheckResult[] = []
      for (const setup of setups) {
        if (setup.environment !== config.environment) return unknown(setup.kind)
        const subscription = await client.getSubscription(setup.providerSubscriptionId)
        const payments = await client.listSubscriptionPayments(setup.providerSubscriptionId)
        results.push({ status: setupStatus(subscription, payments, setup.kind), kind: setup.kind, expiresAt: null })
      }
      return combinedResult(results)
    } catch (error) {
      console.error('admin_organization_pro_auto_pay_check_failed', { name: error instanceof Error ? error.name : null })
      return unknown(setups.some((setup) => setup.kind === 'unfinished') ? 'unfinished' : 'cancelled')
    }
  }
}

export const checkAutoPayStatus: AutoPayStatusCheck = createAutoPayStatusCheck()
