import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { getAccessContext } from '@/features/access/server'
import { OrganizationManageShell } from '@/features/organizations/components/organization-manage-shell'
import { loadManageShellContext } from '@/features/organizations/manage-context'
import { organizationWorkspaceRepository } from '@/features/organizations/workspace-repository'
import { managesOrganization } from './access'
import { listingRepository } from './listing-repository'
import { requireOpportunitiesPage } from './server'

/**
 * The organization's opportunity pages share this: the section is open for the member, the organization is open, and
 * what the member may do there. `manager`: its owner or an administrator. `ready`: listings can be written (verified).
 * Anyone else gets a chance as the contact person of one listing (the page checks that), or not found.
 */
export async function loadOrganizationOpportunities(slug: string) {
  const user = await requireOpportunitiesPage()
  const workspace = await organizationWorkspaceRepository.getBySlug(slug)
  if (!workspace || workspace.closure) notFound()
  const access = await getAccessContext(user.id)
  if (!access.accountActive) notFound()
  const manager = managesOrganization(access, workspace.id)
  return { user, workspace, access, manager, ready: manager && await listingRepository.canManage(user.id, workspace.id) }
}
type Loaded = Awaited<ReturnType<typeof loadOrganizationOpportunities>>

export async function OrganizationOpportunitiesFrame({ loaded, children }: { loaded: Loaded; children: ReactNode }) {
  const shell = await loadManageShellContext(loaded.user.id, loaded.workspace.id, loaded.access)
  return <OrganizationManageShell workspace={loaded.workspace} active="opportunities" {...shell}>{children}</OrganizationManageShell>
}
