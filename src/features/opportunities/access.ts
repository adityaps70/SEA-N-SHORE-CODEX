import type { AccessContext } from '@/features/access/policy'
import type { YearlyPlan } from './yearly-plan'

/**
 * Who may see the list, open listings and report them: every signed-in member with an active account, on any plan.
 */
export function canBrowseOpportunities(access: Pick<AccessContext, 'accountActive'>): boolean {
  return access.accountActive
}

/**
 * Who may apply ("I'm interested") and open a listing's documents. THE one place for this rule: the owner may change it.
 * Today: only a member whose own Creator Pro plan is yearly and paid, or a paying monthly member whose yearly auto-pay
 * is approved and not charged yet (yearly-plan.ts says exactly what counts).
 * Organization Pro never counts, monthly or yearly, for owners, administrators or members.
 */
export function canApplyToOpportunities(access: Pick<AccessContext, 'accountActive'>, yearly: YearlyPlan): boolean {
  return access.accountActive && (yearly.paid || yearly.approvedFromMonthly)
}

/** Owners and administrators of a verified organization list its opportunities. Its plan is not checked. */
export const LISTING_MANAGER_ROLES = ['owner', 'administrator'] as const

export function canListOpportunities(access: Pick<AccessContext, 'accountActive' | 'organizationMemberships'>, companyId: string): boolean {
  if (!access.accountActive) return false
  return managesOrganization(access, companyId) && access.organizationMemberships.some((entry) => entry.companyId === companyId && entry.verified && !entry.unclaimed)
}

/** Owner or administrator, verified or not: sees the section in the manage area (with why it is not open yet). */
export function managesOrganization(access: Pick<AccessContext, 'organizationMemberships'>, companyId: string): boolean {
  return access.organizationMemberships.some((entry) => entry.companyId === companyId && (LISTING_MANAGER_ROLES as readonly string[]).includes(entry.role))
}
