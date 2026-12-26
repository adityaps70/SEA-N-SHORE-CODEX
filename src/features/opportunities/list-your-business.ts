import type { AccessContext } from '@/features/access/policy'
import { canListOpportunities, managesOrganization } from './access'
import { runtimeQuery, type Query } from './db'
import { newListingHref, organizationOpportunitiesHref } from './paths'

export type ManagedOrganization = { id: string; name: string; canList: boolean; href: string }

/**
 * The open organizations this member owns or administers, and where "List your business" leads for each: its New
 * listing page, or, until it is verified, its Opportunities page, which explains the wait. Those pages check again.
 */
export async function managedOrganizations(access: AccessContext, query: Query = runtimeQuery): Promise<ManagedOrganization[]> {
  const ids = access.organizationMemberships.map((entry) => entry.companyId).filter((id) => managesOrganization(access, id))
  if (!ids.length) return []
  const rows = await query(`select id, slug, name from public.companies where id = any($1::uuid[]) order by name, id`, [ids])
  return rows.map((row) => {
    const canList = canListOpportunities(access, String(row.id))
    return { id: String(row.id), name: String(row.name), canList, href: (canList ? newListingHref : organizationOpportunitiesHref)(String(row.slug)) }
  })
}
