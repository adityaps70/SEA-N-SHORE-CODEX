import type { TestDatabase } from '@/lib/db/test-database'
import type { DatabaseQueryClient } from '@/lib/db/client'
import type { BillingInterval, BillingSubject } from '@/features/billing/plans'
import { applyCancellation, applyMandatePayment, applyMandateUpdate } from '@/features/billing/subscription-ledger'
import { createSqlBillingStore, insertCheckout, mapPlanPrice } from '@/features/billing/subscription-store'
import { trialEndsAt } from '@/features/billing/plans'
import { TRIAL_BILLING_PROVIDER } from '@/features/billing/subscription-types'
import { trialProviderId } from '@/features/billing/trials'

/** Test-only: puts a member or organization on a plan through the real billing rules, as Cashfree's answers would. */
export function billingWorld(db: TestDatabase) {
  const inTx = <T,>(work: (tx: DatabaseQueryClient) => Promise<T>) => db.transaction((query) => work({
    query: async (text: string, values?: readonly unknown[]) => ({ rows: await query(text, values) }),
  } as unknown as DatabaseQueryClient))
  const actor = { type: 'provider' } as const

  /** An auto-pay the member approved at `at`. Nothing is charged yet. */
  async function approve(subject: BillingSubject, interval: BillingInterval, options: { at?: Date; startsAt?: Date; trialUntil?: Date } = {}) {
    const at = options.at ?? new Date()
    const plan = subject.kind === 'profile' ? 'creator_pro' : 'organization_pro'
    const [price] = await db.query(`select * from public.plan_prices where plan_code = $1 and billing_interval = $2 and active limit 1`, [plan, interval])
    const id = crypto.randomUUID()
    const createdBy = subject.kind === 'profile' ? subject.profileId
      : String((await db.query('select created_by from public.companies where id = $1', [subject.companyId]))[0]!.created_by)
    const startsAt = options.trialUntil ?? options.startsAt ?? null
    await inTx((tx) => insertCheckout(tx, {
      id, subject, createdBy, price: mapPlanPrice(price!), environment: 'sandbox', providerSubscriptionId: `snss_${id.replaceAll('-', '')}`,
      startsAt, replacesCheckoutId: null, ...(options.trialUntil ? { trialUntil: options.trialUntil } : {}),
    }))
    await inTx((tx) => applyMandateUpdate(createSqlBillingStore(tx), id, { providerStatus: 'ACTIVE', occurredAt: at, nextScheduleDate: startsAt, fromApi: true }, at, actor))
    return id
  }

  /** The bank's answer to one payment of that auto-pay. */
  const charge = (checkoutId: string, options: { at?: Date; status?: 'SUCCESS' | 'FAILED' } = {}) => {
    const at = options.at ?? new Date()
    return inTx((tx) => applyMandatePayment(createSqlBillingStore(tx), checkoutId, {
      payment: {
        paymentId: crypto.randomUUID(), cfPaymentId: crypto.randomUUID(), paymentType: 'CHARGE', status: options.status ?? 'SUCCESS', amountMinor: null, currency: 'INR',
        scheduledFor: at.toISOString(), initiatedAt: at.toISOString(), completedAt: null, failureReason: null,
      },
      occurredAt: at,
    }, at, actor))
  }

  const cancel = (checkoutId: string, options: { endNow?: boolean } = {}) =>
    inTx((tx) => applyCancellation(createSqlBillingStore(tx), checkoutId, { now: new Date(), actor, endNow: options.endNow, reason: 'test' }))

  /** Any other status Cashfree reports for that auto-pay (paused, on hold, active again). */
  const status = (checkoutId: string, providerStatus: string) =>
    inTx((tx) => applyMandateUpdate(createSqlBillingStore(tx), checkoutId, { providerStatus, occurredAt: new Date(), fromApi: true }, new Date(), actor))

  /**
   * A running no-payment trial (the terms before 1 Jan 2027), as members who started one before the switch have it.
   * Recorded directly rather than through startTrial: from 1 Jan 2027 the trial rules offer only the auto-pay trial, so
   * asking them with today's clock no longer gives a no-payment one.
   */
  const freeTrial = (profileId: string) => inTx(async (tx) => {
    const store = createSqlBillingStore(tx)
    const subject = { kind: 'profile', profileId } as const
    const now = new Date()
    const endsAt = trialEndsAt(now, 'creator_pro')
    await store.lockSubject(subject)
    await store.expireLapsedAccess(subject, now)
    const trial = await store.insertTrial({ subject, planCode: 'creator_pro', startedBy: profileId, startedAt: now.toISOString(), endsAt: endsAt.toISOString() })
    const access = await store.insertAccess({
      subject, planCode: 'creator_pro', status: 'trialing', billingProvider: TRIAL_BILLING_PROVIDER, providerSubscriptionId: trialProviderId(trial.id),
      periodStartedAt: now.toISOString(), periodEndsAt: endsAt.toISOString(), cancelAtPeriodEnd: false,
    })
    return { trial, access }
  })

  return {
    approve, charge, cancel, status, freeTrial,
    /** Approved and paid. */
    async pay(profileId: string, interval: BillingInterval, at?: Date) {
      const id = await approve({ kind: 'profile', profileId }, interval, { at })
      await charge(id, { at })
      return id
    },
  }
}
