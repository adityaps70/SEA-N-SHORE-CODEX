import { notFound } from 'next/navigation'
import type { AccessContext } from '@/features/access/policy'
import { getAccessContext } from '@/features/access/server'
import { requireAwsUser, type AwsVerifiedUser } from '@/features/auth/aws-queries'
import { canBrowseOpportunities, managesOrganization } from './access'
import { refuse } from './errors'
import { opportunitiesOpenFor, opportunitiesOpenNow } from './switch'

/** Pages: the signed-in member, or not found while the section is off for them. */
export async function requireOpportunitiesPage(): Promise<AwsVerifiedUser> {
  const user = await requireAwsUser()
  if (!await opportunitiesOpenFor(user.id)) notFound()
  return user
}

/** Actions: the signed-in member, or a plain refusal while the section is off for them (read fresh). */
export async function requireOpportunitiesAction(): Promise<AwsVerifiedUser> {
  const user = await requireAwsUser()
  if (!await opportunitiesOpenNow(user.id)) refuse('unavailable')
  return user
}

/** The access rule for one member, read fresh. An account that is not active may do nothing here. */
export async function memberCanBrowse(profileId: string): Promise<boolean> {
  return canBrowseOpportunities(await getAccessContext(profileId))
}

/** Actions on a listing as a reader: section open, and allowed to browse. */
export async function requireBrowsingMember(): Promise<AwsVerifiedUser> {
  const user = await requireOpportunitiesAction()
  if (!await memberCanBrowse(user.id)) refuse('plan_needed')
  return user
}

/** "Opportunities" in an organization's manage area: its owner and administrators, while the section is open for them. */
export async function showsOrganizationOpportunities(access: AccessContext, profileId: string, companyId: string): Promise<boolean> {
  return managesOrganization(access, companyId) && await opportunitiesOpenFor(profileId)
}

export { opportunitiesOpenFor, opportunitiesOpenNow }
