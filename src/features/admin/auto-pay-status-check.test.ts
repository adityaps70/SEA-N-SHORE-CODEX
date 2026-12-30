import { describe, expect, it, vi } from 'vitest'
import type { CashfreeSubscriptionPayment } from '@/features/billing/cashfree-subscriptions'
import type { CashfreeConfig } from '@/features/payments/cashfree-config'
import { cancelledMandateStatus, combinedStatus, createCancelledAutoPayCheck } from './auto-pay-status-check'

/**
 * "Give Organization Pro until <date>" (owner, 30 Dec 2026): the read-only check that a cancelled auto-pay has no
 * payment waiting at Cashfree. Cashfree is mocked; placeholder references only.
 */

const config = { clientId: 'placeholder', clientSecret: 'placeholder', environment: 'sandbox', international: false } as CashfreeConfig
const mandate = { providerSubscriptionId: 'placeholder-mandate', environment: 'sandbox' }

function payment(overrides: Partial<CashfreeSubscriptionPayment>): CashfreeSubscriptionPayment {
  return {
    paymentId: null, cfPaymentId: null, paymentType: 'CHARGE', status: 'SUCCESS', amountMinor: 100, currency: 'INR',
    scheduledFor: null, initiatedAt: null, completedAt: null, failureReason: null, ...overrides,
  }
}

describe('what Cashfree says about a cancelled auto-pay', () => {
  it('is clear only for a final mandate with no payment waiting and no charge taken', () => {
    expect(cancelledMandateStatus({ status: 'CANCELLED' }, [])).toBe('clear')
    expect(cancelledMandateStatus({ status: 'customer_cancelled' }, [payment({ paymentType: 'AUTH', status: 'SUCCESS' }), payment({ status: 'FAILED' }), payment({ status: 'CANCELLED' })])).toBe('clear')
  })

  it('is waiting for any payment that is not finished, paid for a charge taken, and unknown when unclear', () => {
    for (const status of ['PENDING', 'INITIALIZED', 'SCHEDULED', 'SOMETHING_NEW']) {
      expect(cancelledMandateStatus({ status: 'CANCELLED' }, [payment({ status })]), status).toBe('waiting')
    }
    expect(cancelledMandateStatus({ status: 'CANCELLED' }, [payment({ status: 'SUCCESS' })])).toBe('paid')
    // The payments list not offered, or a mandate Cashfree does not show as final.
    expect(cancelledMandateStatus({ status: 'CANCELLED' }, null)).toBe('unknown')
    expect(cancelledMandateStatus({ status: 'ACTIVE' }, [])).toBe('unknown')
    expect(cancelledMandateStatus({ status: 'ON_HOLD' }, [])).toBe('unknown')
  })

  it('combines several mandates on the safe side', () => {
    expect(combinedStatus([])).toBe('clear')
    expect(combinedStatus(['clear', 'unknown'])).toBe('unknown')
    expect(combinedStatus(['unknown', 'waiting', 'clear'])).toBe('waiting')
    expect(combinedStatus(['waiting', 'paid'])).toBe('paid')
  })
})

describe('the read-only check', () => {
  it('reads the mandate and its payments and nothing else', async () => {
    const client = {
      getSubscription: vi.fn(async () => ({ status: 'CANCELLED' })),
      listSubscriptionPayments: vi.fn(async () => [payment({ paymentType: 'AUTH' })]),
    }
    const check = createCancelledAutoPayCheck({ loadConfig: async () => config, createClient: () => client })
    await expect(check([mandate])).resolves.toBe('clear')
    expect(client.getSubscription).toHaveBeenCalledWith('placeholder-mandate')
    expect(client.listSubscriptionPayments).toHaveBeenCalledWith('placeholder-mandate')
  })

  it('is unknown when Cashfree is not set up, is another environment, or cannot be reached, without logging references', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const reads = { getSubscription: vi.fn(async () => ({ status: 'CANCELLED' })), listSubscriptionPayments: vi.fn(async () => []) }
    await expect(createCancelledAutoPayCheck({ loadConfig: async () => null, createClient: () => reads })([mandate])).resolves.toBe('unknown')
    await expect(createCancelledAutoPayCheck({ loadConfig: async () => config, createClient: () => reads })([{ ...mandate, environment: 'production' }])).resolves.toBe('unknown')
    expect(reads.getSubscription).not.toHaveBeenCalled()

    const down = { getSubscription: vi.fn(async () => { throw new Error('placeholder-mandate unreachable') }), listSubscriptionPayments: vi.fn() }
    await expect(createCancelledAutoPayCheck({ loadConfig: async () => config, createClient: () => down })([mandate])).resolves.toBe('unknown')
    expect(JSON.stringify(error.mock.calls)).not.toContain('placeholder-mandate')
    error.mockRestore()
  })

  it('asks nothing when there is no cancelled mandate', async () => {
    const loadConfig = vi.fn(async () => config)
    await expect(createCancelledAutoPayCheck({ loadConfig })([])).resolves.toBe('clear')
    expect(loadConfig).not.toHaveBeenCalled()
  })
})
