import type { PlanBillingView } from './billing-view'
import { INTERVAL_LABELS } from './plans'

/**
 * The Creator Pro plan a member has now, for the note above the Founding Member Pay button (owner, 29 Dec 2026): its
 * name and the date it would otherwise end. Null for a member with no plan (they see no note).
 */
export type FoundingCurrentPlan = { name: string; endsOn: string | null }

export function foundingCurrentPlan(view: PlanBillingView): FoundingCurrentPlan | null {
  if (view.autoPayTrial) return { name: 'Creator Pro free trial', endsOn: view.autoPayTrial.trialEndsOn }
  switch (view.state) {
    case 'free':
      return null
    case 'trialing':
      return { name: 'Creator Pro free trial', endsOn: view.trial.endsOn ?? view.current?.accessUntil ?? null }
    case 'manual':
      return { name: 'Creator Pro (given by the Sea N Shore team)', endsOn: view.current?.accessUntil ?? null }
    default: {
      const interval = view.current?.interval
      const name = interval ? `Creator Pro ${INTERVAL_LABELS[interval].adjective.toLowerCase()}` : 'Creator Pro'
      return { name, endsOn: view.current?.accessUntil ?? view.current?.paidThrough ?? view.current?.renewsOn ?? null }
    }
  }
}

export const FOUNDING_CURRENT_PLAN_NOTE =
  'Your current Creator Pro plan ends when Founding Member starts. Unused time is not refunded. If you later take the 7-day refund, your old plan does not come back.'

export function foundingCurrentPlanLine(plan: FoundingCurrentPlan) {
  return plan.endsOn ? `Your plan now: ${plan.name}, until ${plan.endsOn}.` : `Your plan now: ${plan.name}, with no end date.`
}
