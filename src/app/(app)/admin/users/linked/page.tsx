import type { Metadata } from 'next'
import Link from '@/components/navigation/intent-link'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { AdminEmptyState, AdminPageHeader, AdminPanel } from '@/features/admin/components/admin-ui'
import { LinkedAccountsForm } from '@/features/admin/components/linked-accounts-form'
import { LINKED_ACCOUNTS_LOOKBACK_DAYS, LINKED_ACCOUNTS_MAX_GROUPS, linkedAccountsRepository } from '@/features/admin/linked-accounts'
import { siteSettingsRepository } from '@/features/site-settings/repository'
import { SITE_SETTING_DEFAULTS } from '@/features/site-settings/schemas'
import { pluralize } from '@/lib/format'

export const metadata: Metadata = { title: 'Possibly linked accounts · Admin' }
export const dynamic = 'force-dynamic'

/**
 * Sign-up protection, rules 6 and 7 (owner, 1 Dec): accounts whose first sign-in came from the same network within
 * a few hours of each other. A hint for a person to look at, never proof: families, offices and ships share networks.
 * No IP address or its hash is shown; each group has a short opaque label. Suspending is a choice made here, by hand.
 */
export default async function AdminLinkedAccountsPage() {
  const admin = (await requireAdminAccess('platform')).user
  const settings = await siteSettingsRepository.get('signup_protection').catch(() => SITE_SETTING_DEFAULTS.signup_protection)
  const windowHours = settings.linkedWindowHours
  const groups = await linkedAccountsRepository.listGroups(admin.id, { windowHours }).catch((error: unknown) => {
    console.error('[admin_linked_accounts_failed]', { name: error instanceof Error ? error.name.slice(0, 60) : 'unknown' })
    return null
  })

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="Possibly linked accounts"
        meta={groups ? pluralize(groups.length, 'group') : undefined}
        description={`Accounts created within ${pluralize(windowHours, 'hour')} of each other whose first sign-in came from the same network, from the last ${LINKED_ACCOUNTS_LOOKBACK_DAYS} days (newest first, at most ${LINKED_ACCOUNTS_MAX_GROUPS} groups). Families, offices and ships share networks too, so look before suspending. Nothing here happens automatically.`}
        actions={(
          <>
            <Link href="/admin/users" className="text-sm font-semibold text-ocean-700 hover:underline">All users</Link>
            <Link href="/admin/settings" className="text-sm font-semibold text-ocean-700 hover:underline">Change the window</Link>
          </>
        )}
      />
      {groups === null ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          The linked accounts could not be loaded. Refresh the page in a minute.
        </p>
      ) : groups.length === 0 ? (
        <AdminPanel>
          <AdminEmptyState title="No possibly linked accounts." description="No two recent accounts were first signed in from the same network within the window." />
        </AdminPanel>
      ) : (
        <LinkedAccountsForm groups={groups} />
      )}
    </div>
  )
}
