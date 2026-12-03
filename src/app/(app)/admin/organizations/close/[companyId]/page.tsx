import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ChevronLeft } from 'lucide-react'
import { AdminChip, AdminPageHeader, AdminPanel } from '@/features/admin/components/admin-ui'
import { AdminOrganizationClosureForm } from '@/features/admin/components/admin-organization-closure-form'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { adminRepository } from '@/features/admin/repository'
import { formatClosedDate } from '@/features/organizations/components/organization-closed-state'
import { ORGANIZATION_LIVE_SUBSCRIPTION_MESSAGE } from '@/features/organizations/organization-closure'

export const metadata: Metadata = { title: 'Close organization · Admin' }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * Organization closure (owner, 3 Dec; migration 0116): a platform administrator closes an organization (hides its
 * page and everything published as it, closes its workspace, keeps every record), or reopens a closed one.
 */
export default async function AdminOrganizationClosurePage({ params }: { params: Promise<{ companyId: string }> }) {
  const { companyId } = await params
  if (!UUID.test(companyId)) notFound()
  const admin = (await requireAdminAccess('platform')).user
  const organization = await adminRepository.getOrganizationClosureTarget(admin.id, companyId)
  if (!organization) notFound()
  const closure = organization.closure

  return (
    <div className="space-y-4">
      <Link href="/admin/organizations" className="inline-flex items-center gap-1 text-sm font-semibold text-ocean-700 hover:underline">
        <ChevronLeft aria-hidden="true" className="size-4" /> Organizations
      </Link>
      <AdminPageHeader
        title={organization.name}
        meta={closure ? <AdminChip tone="danger">Closed</AdminChip> : <AdminChip tone="success">Open</AdminChip>}
        description="Closing hides the organization’s page, jobs, courses, events and posts from everyone, and closes its workspace for its members. Nothing is deleted: billing, payments, tax and audit records stay. Every close and reopen is written to the audit log."
      />
      {closure ? (
        <AdminPanel className="space-y-4 p-4">
          <div className="text-sm text-navy-900">
            <p className="font-semibold">Closed on {formatClosedDate(closure.closedAt)}</p>
            <p className="mt-1 whitespace-pre-line break-words text-muted">{closure.reason ?? 'No reason recorded.'}</p>
          </div>
          <div className="border-t border-mist-100 pt-4">
            <h2 className="mb-2 text-sm font-semibold text-navy-950">Reopen organization</h2>
            <AdminOrganizationClosureForm companyId={organization.id} organizationName={organization.name} mode="reopen" />
          </div>
        </AdminPanel>
      ) : (
        <AdminPanel className="space-y-3 p-4">
          {organization.hasLiveSubscription ? (
            <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {ORGANIZATION_LIVE_SUBSCRIPTION_MESSAGE}
            </p>
          ) : null}
          <AdminOrganizationClosureForm companyId={organization.id} organizationName={organization.name} mode="close" />
        </AdminPanel>
      )}
    </div>
  )
}
