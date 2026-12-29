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
 * A free plan the Sea N Shore team gave (owner, 29 Dec 2026): what the admin is shown before replacing it with the
 * dated Organization Pro. `endsAt` is null when any part of it has no end date, otherwise the latest end.
 */
export type TeamGivenFreePlan = {
  /** A current Organization Pro plan row with no payment behind it (no provider, or 'manual'). */
  plan: boolean
  /** Live grants of Organization Pro abilities from the team (source admin, support or promotion). */
  grants: number
  endsAt: string | null
}

export type OrganizationProGrantOutcome =
  | { changed: false; reason: 'paid_plan' }
  | { changed: false; reason: 'confirm_replace'; freePlan: TeamGivenFreePlan }
  | { changed: true; until: string; expiresAt: string; granted: Capability[]; kept: Capability[]; replacedFreePlan: TeamGivenFreePlan | null }
