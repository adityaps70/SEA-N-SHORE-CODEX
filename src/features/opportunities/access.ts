import type { AccessContext } from '@/features/access/policy'

/**
 * Who may browse and open listings, ask about them and read their documents. THE one place for this rule: the owner
 * may change it. Today: an active member with the paid personal plan, or an approved member of an open organization
 * on Organization Pro. A free trial counts as its plan (getAccessContext already reports it that way).
 */
export function canBrowseOpportunities(access: Pick<AccessContext, 'accountActive' | 'personalPlan' | 'organizationMemberships'>): boolean {
  if (!access.accountActive) return false
  return access.personalPlan === 'creator_pro'
    || access.organizationMemberships.some((membership) => membership.plan === 'organization_pro')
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
