import type { PlanBillingView } from '@/features/billing/billing-view'
import { loadPlanBillingView } from '@/features/billing/page-data'
import { APPLY_COPY } from './wording'

/** What a member who cannot apply yet reads after "I'm interested", and the button to the existing billing page. */
export type ApplyStep = { text: string; link: string }

/** Where a member buys Creator Pro or switches it to yearly. The page and its checkout belong to billing. */
export const YEARLY_PLAN_HREF = '/settings/billing?plan=creator_pro#creator-pro'

/** The step that fits the plan the member has now. It offers only what their billing page offers too. */
export function applyStepFor(view: Pick<PlanBillingView, 'state' | 'current' | 'actions' | 'autoPayTrial' | 'trial'>): ApplyStep {
  const { steps } = APPLY_COPY
  // Yearly auto-pay is approved and its first payment has not been taken: a paid year never gets here.
  if (view.state === 'active' && view.current?.interval === 'year' && view.current.autoRenew) return { ...steps.yearlyApproved, text: steps.yearlyApproved.text(view.current.renewsOn) }
  if (view.actions.switchToYearly) return steps.monthly
  if (view.autoPayTrial?.autoRenew) return { ...steps.trialRunning, text: steps.trialRunning.text(view.autoPayTrial.firstChargeOn) }
  if (view.state === 'free' && view.trial.offer.kind === 'mandate') return steps.trialFirst
  if (view.actions.choosePlan || view.actions.resumeAutoRenew) return steps.choose
  return steps.other
}

/** Reads the member's billing state, and changes nothing. If it cannot be read, the step names the rule and the page. */
export async function loadApplyStep(profileId: string): Promise<ApplyStep> {
  try {
    return applyStepFor(await loadPlanBillingView({ kind: 'profile', profileId }))
  } catch (error) {
    console.error('[opportunity_apply_step_failed]', { code: (error as { code?: string } | null)?.code ?? null })
    return APPLY_COPY.steps.other
  }
}
