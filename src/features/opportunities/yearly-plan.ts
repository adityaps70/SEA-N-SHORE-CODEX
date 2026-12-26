import { RENEWAL_GRACE_DAYS } from '@/features/billing/plans'
import { runtimeQuery, type Query } from './db'

/**
 * Whether the member's own Creator Pro plan is yearly and PAID now: a yearly payment was taken and the time it paid for
 * is not over. Read from the payments, because the plan itself does not say it: a free trial, a coupon's free time, a
 * plan given by the team, and a yearly auto-pay that is approved but not charged yet all show as an active plan too.
 *
 * - A member who paid for a year and turned auto-renew off keeps it until that year ends.
 * - On the renewal day the next payment can take a day or two to arrive, so a plan that renews keeps it for the same
 *   grace days as the plan itself, but not once that payment has failed (past_due).
 * - A plan that was stopped early does not count, whatever was paid for it.
 */
export async function hasPaidYearlyPlan(profileId: string, query: Query = runtimeQuery): Promise<boolean> {
  const rows = await query(
    `select 1
     from public.subscription_payments paid
     join public.subscription_checkouts mandate on mandate.id = paid.checkout_id
     join public.account_subscriptions plan on plan.profile_id = mandate.profile_id
     where mandate.profile_id = $1 and mandate.plan_code = 'creator_pro' and mandate.billing_interval = 'year'
       and paid.payment_type = 'CHARGE' and paid.status = 'success' and coalesce(paid.raw_status, '') <> 'DUPLICATE_CYCLE'
       and plan.plan_code = 'creator_pro' and plan.status in ('trialing', 'active', 'past_due')
       and (plan.current_period_ends_at is null or plan.current_period_ends_at > now())
       and (
         paid.period_end > now()
         or (paid.period_end + make_interval(days => $2::int) > now() and plan.status = 'active' and not plan.cancel_at_period_end
             and plan.billing_provider = 'cashfree' and plan.provider_subscription_id = mandate.provider_subscription_id)
       )
       and not exists (
         select 1 from public.account_subscriptions stopped
         where stopped.billing_provider = 'cashfree' and stopped.provider_subscription_id = mandate.provider_subscription_id
           and stopped.status in ('cancelled', 'expired')
       )
     limit 1`,
    [profileId, RENEWAL_GRACE_DAYS],
  )
  return rows.length > 0
}
