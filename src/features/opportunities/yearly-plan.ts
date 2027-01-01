import { RENEWAL_GRACE_DAYS } from '@/features/billing/plans'
import { runtimeQuery, type Query } from './db'

export type YearlyPlan = {
  /** A yearly payment was taken and the time it paid for is not over. */
  paid: boolean
  /** A member who was paying monthly has approved yearly auto-pay, and its first payment is not due yet. */
  approvedFromMonthly: boolean
}

const PAYMENT_TAKEN = `paid.payment_type = 'CHARGE' and paid.status = 'success' and coalesce(paid.raw_status, '') <> 'DUPLICATE_CYCLE' and paid.period_end is not null`

/**
 * The member's own yearly Creator Pro plan, read from the billing records (nothing is written). The plan row alone does
 * not say enough: a free trial, a coupon's free time, a plan given by the team, and a yearly auto-pay that is approved
 * but not charged yet all show as an active plan too.
 *
 * paid:
 * - A member who paid for a year and turned auto-renew off keeps it until that year ends.
 * - On the renewal day the next payment can take a day or two to arrive, so a plan that renews keeps it for the same
 *   grace days as the plan itself, but not once that payment has failed (past_due).
 * - A plan that was stopped early does not count, whatever was paid for it.
 *
 * approvedFromMonthly: the yearly plan of a monthly member is charged only when the paid month ends, so until then the
 * approval stands in for the payment.
 * - The monthly payment was really taken, and its month was still running (grace days included) at the approval.
 * - It ends when auto-pay is cancelled, paused or on hold, when the yearly payment fails, or when that payment is still
 *   missing the grace days after its due date.
 * - Not with a coupon's free time or a trial: the first yearly payment would be months away.
 */
export async function loadYearlyPlan(profileId: string, query: Query = runtimeQuery): Promise<YearlyPlan> {
  const [row] = await query(
    `with plan as (
       select * from public.account_subscriptions
       where profile_id = $1 and plan_code = 'creator_pro' and status in ('trialing', 'active', 'past_due')
         and (current_period_ends_at is null or current_period_ends_at > now())
     ), yearly as (
       select mandate.*,
              exists (
                select 1 from plan
                where plan.status = 'active' and not plan.cancel_at_period_end
                  and plan.billing_provider = 'cashfree' and plan.provider_subscription_id = mandate.provider_subscription_id
              ) as renews
       from public.subscription_checkouts mandate
       where mandate.profile_id = $1 and mandate.plan_code = 'creator_pro' and mandate.billing_interval = 'year'
     )
     select
       exists (
         select 1
         from yearly join public.subscription_payments paid on paid.checkout_id = yearly.id
         where ${PAYMENT_TAKEN} and exists (select 1 from plan)
           and (paid.period_end > now() or (yearly.renews and paid.period_end + make_interval(days => $2::int) > now()))
           and not exists (
             select 1 from public.account_subscriptions stopped
             where stopped.billing_provider = 'cashfree' and stopped.provider_subscription_id = yearly.provider_subscription_id
               and stopped.status in ('cancelled', 'expired')
           )
       ) as paid,
       exists (
         select 1
         from yearly
         where yearly.renews and yearly.status = 'active' and yearly.coupon_free_until is null and yearly.trial_until is null
           and coalesce(yearly.next_charge_at, yearly.starts_at, yearly.activated_at) + make_interval(days => $2::int) > now()
           and not exists (select 1 from public.subscription_payments own where own.checkout_id = yearly.id and own.payment_type = 'CHARGE' and own.status in ('success', 'failed'))
           and exists (
             select 1
             from public.subscription_checkouts monthly join public.subscription_payments paid on paid.checkout_id = monthly.id
             where monthly.profile_id = $1 and monthly.plan_code = 'creator_pro' and monthly.billing_interval = 'month'
               and ${PAYMENT_TAKEN} and paid.period_end + make_interval(days => $2::int) > yearly.activated_at
           )
       ) as approved_from_monthly`,
    [profileId, RENEWAL_GRACE_DAYS],
  )
  return { paid: row?.paid === true, approvedFromMonthly: row?.approved_from_monthly === true }
}
