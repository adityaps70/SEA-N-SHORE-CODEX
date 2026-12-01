import type { Metadata } from 'next'
import Link from '@/components/navigation/intent-link'
import { requireAdminAccess } from '@/features/admin/admin-access'
import { AdminChip, AdminEmptyState, AdminPageHeader, AdminPanel } from '@/features/admin/components/admin-ui'
import { loadSignupReview, SIGNUP_REVIEW_SCAN_LIMIT, type SignupReviewAccount } from '@/features/admin/signup-review'
import { siteSettingsRepository } from '@/features/site-settings/repository'
import { pluralize } from '@/lib/format'

export const metadata: Metadata = { title: 'Sign-up review · Admin' }
export const dynamic = 'force-dynamic'

/**
 * Sign-up protection, rule 8 (owner, 1 Dec): existing accounts that today's sign-up rules would refuse. A list to
 * look through by hand: nothing is blocked, suspended or changed. No email addresses are shown.
 */
function AccountList({ accounts, word }: { accounts: Array<SignupReviewAccount & { word?: string }>; word?: boolean }) {
  return (
    <ul className="divide-y divide-mist-100">
      {accounts.map((account) => (
        <li key={account.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
          <Link href={`/admin/users/${account.id}`} className="font-semibold text-navy-950 hover:text-ocean-700 hover:underline">
            {account.fullName || 'Unnamed account'}
          </Link>
          {account.slug ? <span className="text-muted">@{account.slug}</span> : null}
          {account.isAdministrator ? <AdminChip tone="info">Admin</AdminChip> : null}
          {word && account.word ? <AdminChip tone="warning">{account.word}</AdminChip> : null}
        </li>
      ))}
    </ul>
  )
}

export default async function AdminSignupReviewPage() {
  const admin = (await requireAdminAccess('platform')).user
  const settings = await siteSettingsRepository.get('signup_protection').catch(() => null)
  const review = settings
    ? await loadSignupReview(admin.id, settings).catch((error: unknown) => {
        console.error('[admin_signup_review_failed]', { name: error instanceof Error ? error.name.slice(0, 60) : 'unknown' })
        return null
      })
    : null

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="Sign-up review"
        meta={review ? `${pluralize(review.scanned, 'account')} checked` : undefined}
        description="Existing accounts that the current sign-up rules would refuse: an email address on the blocked domain list, or a reserved word in the name or username. Nothing is blocked or changed; open an account to decide."
        actions={(
          <>
            <Link href="/admin/users" className="text-sm font-semibold text-ocean-700 hover:underline">All users</Link>
            <Link href="/admin/settings" className="text-sm font-semibold text-ocean-700 hover:underline">Edit the rules</Link>
          </>
        )}
      />
      {!review ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          The review could not be loaded. Refresh the page in a minute.
        </p>
      ) : (
        <>
          {review.truncated ? (
            <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Only the newest {SIGNUP_REVIEW_SCAN_LIMIT.toLocaleString('en-IN')} accounts were checked; older accounts are not in these lists.
            </p>
          ) : null}
          <AdminPanel>
            <h3 className="border-b border-mist-100 bg-mist-50/70 px-4 py-2.5 text-sm font-semibold text-navy-950">
              Blocked email domain: {pluralize(review.blockedEmail.length, 'account')}
            </h3>
            {review.blockedEmail.length ? <AccountList accounts={review.blockedEmail} /> : <AdminEmptyState title="No accounts use a blocked email domain." />}
          </AdminPanel>
          <AdminPanel>
            <h3 className="border-b border-mist-100 bg-mist-50/70 px-4 py-2.5 text-sm font-semibold text-navy-950">
              Reserved word in the name or username: {pluralize(review.reservedName.length, 'account')}
            </h3>
            {review.reservedName.length ? <AccountList accounts={review.reservedName} word /> : <AdminEmptyState title="No names or usernames contain a reserved word." />}
          </AdminPanel>
        </>
      )}
    </div>
  )
}
