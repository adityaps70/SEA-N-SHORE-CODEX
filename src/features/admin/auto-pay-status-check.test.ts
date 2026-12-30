import { describe, expect, it, vi } from 'vitest'
import type { CashfreeSubscriptionPayment } from '@/features/billing/cashfree-subscriptions'
import type { CashfreeConfig } from '@/features/payments/cashfree-config'
import type { AutoPaySetupKind, AutoPayStatus } from './membership-policy'
import { cancelledMandateStatus, combinedResult, combinedStatus, createAutoPayStatusCheck, setupStatus } from './auto-pay-status-check'

/**
 * "Give Organization Pro until <date>" (owner, 30 Dec 2026): the read-only check that a cancelled auto-pay, or an
 * unfinished auto-pay setup, has ended with no payment waiting at Cashfree. Cashfree is mocked; placeholder references only.
 */

const config = { clientId: 'placeholder', clientSecret: 'placeholder', environment: 'sandbox', international: false } as CashfreeConfig
const mandate = { providerSubscriptionId: 'placeholder-mandate', environment: 'sandbox', kind: 'cancelled' as const }
const setup = { providerSubscriptionId: 'placeholder-setup', environment: 'sandbox', kind: 'unfinished' as const }
const answer = (status: AutoPayStatus, kind: AutoPaySetupKind = 'cancelled') => ({ status, kind, expiresAt: null })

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
    expect(combinedStatus(['clear', 'pending_setup', 'unknown'])).toBe('pending_setup')
    expect(combinedStatus(['pending_setup', 'waiting'])).toBe('waiting')
    // The deciding answer keeps the kind of setup it is about.
    expect(combinedResult([answer('clear'), answer('unknown', 'unfinished')])).toEqual(answer('unknown', 'unfinished'))
  })
})

describe('what Cashfree says about an unfinished auto-pay setup', () => {
  it('is clear once the setup is final (the link expired, or it was cancelled) with nothing waiting and no charge', () => {
    for (const status of ['LINK_EXPIRED', 'EXPIRED', 'CANCELLED', 'CUSTOMER_CANCELLED']) {
      expect(setupStatus({ status }, [payment({ paymentType: 'AUTH', status: 'FAILED' })], 'unfinished'), status).toBe('clear')
    }
  })

  it('is still waiting while Cashfree shows it waiting; unknown for anything unexpected; payments first', () => {
    expect(setupStatus({ status: 'INITIALIZED' }, [], 'unfinished')).toBe('pending_setup')
    expect(setupStatus({ status: 'bank_approval_pending' }, [], 'unfinished')).toBe('pending_setup')
    expect(setupStatus({ status: 'ACTIVE' }, [], 'unfinished')).toBe('unknown')
    expect(setupStatus({ status: 'SOMETHING_NEW' }, [], 'unfinished')).toBe('unknown')
    expect(setupStatus({ status: 'LINK_EXPIRED' }, null, 'unfinished')).toBe('unknown')
    expect(setupStatus({ status: 'LINK_EXPIRED' }, [payment({ status: 'PENDING' })], 'unfinished')).toBe('waiting')
    expect(setupStatus({ status: 'INITIALIZED' }, [payment({ status: 'SUCCESS' })], 'unfinished')).toBe('paid')
    // A cancelled auto-pay that Cashfree still shows waiting for approval is not clear either.
    expect(setupStatus({ status: 'INITIALIZED' }, [], 'cancelled')).toBe('unknown')
  })
})

describe('the read-only check', () => {
  it('reads the mandate and its payments and nothing else', async () => {
    const client = {
      getSubscription: vi.fn(async () => ({ status: 'CANCELLED' })),
      listSubscriptionPayments: vi.fn(async () => [payment({ paymentType: 'AUTH' })]),
    }
    const check = createAutoPayStatusCheck({ loadConfig: async () => config, createClient: () => client })
    await expect(check([mandate])).resolves.toEqual(answer('clear'))
    expect(client.getSubscription).toHaveBeenCalledWith('placeholder-mandate')
    expect(client.listSubscriptionPayments).toHaveBeenCalledWith('placeholder-mandate')
  })

  it('reads an unfinished setup the same way: ended, or still waiting (no expiry in Cashfree’s answer)', async () => {
    const statuses = ['LINK_EXPIRED', 'BANK_APPROVAL_PENDING']
    const client = {
      getSubscription: vi.fn(async () => ({ status: statuses.shift()! })),
      listSubscriptionPayments: vi.fn(async () => []),
    }
    const check = createAutoPayStatusCheck({ loadConfig: async () => config, createClient: () => client })
    await expect(check([setup])).resolves.toEqual(answer('clear', 'unfinished'))
    await expect(check([setup])).resolves.toEqual(answer('pending_setup', 'unfinished'))
    expect(client.getSubscription).toHaveBeenCalledTimes(2)
    expect(client.listSubscriptionPayments).toHaveBeenCalledTimes(2)
  })

  it('is unknown when Cashfree is not set up, is another environment, or cannot be reached, without logging references', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const reads = { getSubscription: vi.fn(async () => ({ status: 'CANCELLED' })), listSubscriptionPayments: vi.fn(async () => []) }
    await expect(createAutoPayStatusCheck({ loadConfig: async () => null, createClient: () => reads })([mandate])).resolves.toEqual(answer('unknown'))
    await expect(createAutoPayStatusCheck({ loadConfig: async () => config, createClient: () => reads })([{ ...mandate, environment: 'production' }])).resolves.toEqual(answer('unknown'))
    await expect(createAutoPayStatusCheck({ loadConfig: async () => null, createClient: () => reads })([setup])).resolves.toEqual(answer('unknown', 'unfinished'))
    expect(reads.getSubscription).not.toHaveBeenCalled()

    const down = { getSubscription: vi.fn(async () => { throw new Error('placeholder-mandate unreachable') }), listSubscriptionPayments: vi.fn() }
    await expect(createAutoPayStatusCheck({ loadConfig: async () => config, createClient: () => down })([mandate])).resolves.toEqual(answer('unknown'))
    await expect(createAutoPayStatusCheck({ loadConfig: async () => config, createClient: () => down })([mandate, setup])).resolves.toEqual(answer('unknown', 'unfinished'))
    expect(JSON.stringify(error.mock.calls)).not.toContain('placeholder-mandate')
    error.mockRestore()
  })

  it('asks nothing when there is no setup to check', async () => {
    const loadConfig = vi.fn(async () => config)
    await expect(createAutoPayStatusCheck({ loadConfig })([])).resolves.toEqual(answer('clear'))
    expect(loadConfig).not.toHaveBeenCalled()
  })
})
