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
  /** A running free trial with no payment details: when it ends. Null when there is none. */
  trialEndsAt: string | null
  /** The latest end of everything above; null when something has no end date. */
  currentEndsAt: string | null
}

export type OrganizationProGrantOutcome =
  | { changed: false; reason: 'paid_plan' }
  | { changed: false; reason: 'trial_auto_pay' }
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
