import type { Capability } from '@/features/access/policy'

export const ADMIN_PERSONAL_GRANTABLE_CAPABILITIES = [
  'job.publish',
  'event.publish',
  'course.publish',
] as const satisfies readonly Capability[]

export const ADMIN_ORGANIZATION_GRANTABLE_CAPABILITIES = [
  'job.publish',
  'event.publish',
  'course.publish',
  'job.manage_applicants',
  'event.manage_attendees',
  'course.manage_students',
  'analytics.view',
] as const satisfies readonly Capability[]

export type AdminEntitlementSubjectType = 'profile' | 'company'

export type AdminEntitlementGrantInput = {
  subjectType: AdminEntitlementSubjectType
  subjectId: string
  capability: Capability
  reason: string
}

/** "Give Organization Pro until <date>" (owner, 29 Dec 2026): the warning when the organization already has a plan. */
export const ALREADY_PAYS_MESSAGE = 'This organization already pays for a plan. Nothing was changed.'

/**
 * Owner, 29 Dec 2026: a running free trial that has auto-pay (a mandate in any state that can still charge, including
 * one waiting for bank approval). Nothing is changed.
 */
export const TRIAL_AUTO_PAY_MESSAGE = 'This organization has a trial with auto-pay. They must turn off auto-pay first, or they will be charged.'

/**
 * What "Give Organization Pro until <date>" may replace after the confirm step (owner, 29 Dec 2026): a free plan the
 * Sea N Shore team gave, and/or a running free trial with no auto-pay.
 */
export type TeamGivenFreePlan = {
  /** A current Organization Pro plan row with no payment behind it (no provider, or 'manual'). */
  plan: boolean
  /** Live grants of Organization Pro abilities from the team (source admin, support or promotion). */
  grants: number
  /** The latest end of that plan row and those grants; null when one has no end date (or there are none). */
  endsAt: string | null
  /** A running free trial with no payment details, or whose auto-pay was cancelled: when it ends. Null when none. */
  trialEndsAt: string | null
  /** That trial's auto-pay was cancelled, and Cashfree showed no payment waiting on it (owner, 30 Dec). */
  trialAutoPayCancelled: boolean
  /** An auto-pay setup started during that trial was never finished, and Cashfree showed it ended (owner, 30 Dec). */
  trialSetupEnded: boolean
  /** The latest end of everything above; null when something has no end date. */
  currentEndsAt: string | null
}

/** Owner, 30 Dec 2026: an auto-pay setup that was cancelled or ended, or one that was started and never finished. */
export type AutoPaySetupKind = 'cancelled' | 'unfinished'

/** Owner, 30 Dec 2026: a payment still waiting at the payment provider on such a setup. Nothing is changed. */
export const AUTO_PAY_PAYMENT_WAITING_MESSAGES: Record<AutoPaySetupKind, string> = {
  cancelled: 'Cashfree shows a payment still waiting on this cancelled auto-pay. Wait until it clears, then try again.',
  unfinished: 'Cashfree shows a payment still waiting on this unfinished auto-pay setup. Wait until it clears, then try again.',
}

/** Owner, 30 Dec 2026: the payment provider could not be asked, or did not answer clearly. Nothing is changed. */
export const AUTO_PAY_UNCHECKED_MESSAGES: Record<AutoPaySetupKind, string> = {
  cancelled: 'We couldn’t check with Cashfree that no payment is waiting on this cancelled auto-pay, so nothing was changed. Try again in a few minutes.',
  unfinished: 'We couldn’t check with Cashfree whether the unfinished auto-pay setup has ended, so nothing was changed. Try again in a few minutes.',
}

/** Owner, 30 Dec 2026: an unfinished auto-pay setup older than 7 days that the payment provider still shows waiting. */
export const AUTO_PAY_SETUP_PENDING_MESSAGE = 'An auto-pay setup was started and not finished. It is still waiting at Cashfree. Try again after it expires.'

/** Owner, 30 Dec 2026: the confirm step for a trial whose cancelled auto-pay was checked. */
export const CANCELLED_AUTO_PAY_CLEAR_LINE = 'Its auto-pay was cancelled and Cashfree shows no payment waiting.'

/** Owner, 30 Dec 2026: the confirm step for a trial whose unfinished auto-pay setup was checked. */
export const UNFINISHED_SETUP_ENDED_LINE = 'An auto-pay setup was started and not finished; Cashfree shows it has ended with no payment waiting.'

/**
 * What the payment provider says about auto-pay setups (read only): 'clear' when each one is in a final state with no
 * payment waiting and none taken; 'waiting' when a payment is still waiting; 'paid' when a charge went through;
 * 'pending_setup' when an unfinished setup is still waiting there (with its expiry, when known); 'unknown' when it could
 * not be asked or did not answer clearly. `kind` is the kind of setup the answer is about.
 */
export type AutoPayStatus = 'clear' | 'waiting' | 'paid' | 'pending_setup' | 'unknown'
export type AutoPayCheckResult = { status: AutoPayStatus; kind: AutoPaySetupKind; expiresAt: string | null }
export type AutoPayStatusCheck = (setups: Array<{ providerSubscriptionId: string; environment: string; kind: AutoPaySetupKind }>) => Promise<AutoPayCheckResult>

export type OrganizationProGrantOutcome =
  | { changed: false; reason: 'paid_plan' }
  | { changed: false; reason: 'trial_auto_pay' }
  | { changed: false; reason: 'auto_pay_payment_waiting'; setup: AutoPaySetupKind }
  | { changed: false; reason: 'auto_pay_unchecked'; setup: AutoPaySetupKind }
  | { changed: false; reason: 'auto_pay_setup_pending'; expiresAt: string | null }
  | {
      changed: false
      reason: 'confirm_replace'
      freePlan: TeamGivenFreePlan
      /** When the dated plan would end. */
      newEndsAt: string
      /** The new end is earlier than the current end of what it replaces (never when that has no end). */
      endsSooner: boolean
    }
  | { changed: true; until: string; expiresAt: string; granted: Capability[]; kept: Capability[]; replacedFreePlan: TeamGivenFreePlan | null }
