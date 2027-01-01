import { canUseCapability, type AccessContext } from '@/features/access/policy'
import { isOrganizationBillingContact } from '@/features/billing/billing-access'
import { COMPANY_TRAINING_ROLES } from '@/features/learning/company-training/company-access'
import { showsOrganizationOpportunities } from '@/features/opportunities/server'
import { accessRoleLabel } from './access-request-labels'
import { organizationAccessRequestRepository } from './access-request-repository'

/** Navigation state for the Manage page frame on the Team, Branding and Analytics screens. */
export async function loadManageShellContext(userId: string, companyId: string, access: AccessContext) {
  const membership = access.organizationMemberships.find((entry) => entry.companyId === companyId)
  const [viewer, pendingCounts, showOpportunities] = await Promise.all([
    organizationAccessRequestRepository.getViewer(userId, companyId).catch(() => null),
    organizationAccessRequestRepository.countPendingForManager(userId).catch(() => ({} as Record<string, number>)),
    showsOrganizationOpportunities(access, userId, companyId),
  ])
  return {
    showRequests: Boolean(viewer),
    pendingRequests: pendingCounts[companyId] ?? 0,
    summary: membership
      ? `${accessRoleLabel(membership.role)} · ${membership.plan === 'organization_pro' ? 'Organization Pro' : 'Free plan'}`
      : null,
    showBilling: isOrganizationBillingContact(access, companyId),
    showTraining: canRunCompanyTraining(access, companyId),
    showOpportunities,
    locked: {
      team: !canUseCapability(access, 'organization.team', { companyId }),
      branding: !canUseCapability(access, 'organization.branding', { companyId }),
      analytics: !canUseCapability(access, 'analytics.view', { companyId }),
    },
  }
}

/** D3: the owner, administrators and learning managers of a claimed organization run its crew training. */
export function canRunCompanyTraining(access: AccessContext, companyId: string) {
  const membership = access.organizationMemberships.find((entry) => entry.companyId === companyId)
  return Boolean(membership && !membership.unclaimed && (COMPANY_TRAINING_ROLES as readonly string[]).includes(membership.role))
}
