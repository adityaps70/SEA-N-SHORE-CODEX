import { AdminChip } from '@/features/admin/components/admin-ui'
import { buttonClass } from '@/components/ui/interactive-styles'
import type { GoogleConnectionStatus } from '../dashboard'
import { disconnectGoogleAccountAction } from '../google-actions'

const WHEN = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

const PERMISSION_LABELS: Record<string, string> = {
  siteOwner: 'Owner',
  siteFullUser: 'Full user',
  siteRestrictedUser: 'Restricted user (index checks need Owner or Full)',
}

/** What happened after Connect or Disconnect (the `?google=` the callback route and actions send back). */
export const GOOGLE_OUTCOME_MESSAGES: Record<string, { tone: 'success' | 'warning'; text: string }> = {
  connected: { tone: 'success', text: 'Google account connected. The worker reads Google with it within about 10 minutes (when the service account is refused).' },
  refresh_requested: { tone: 'success', text: 'Refresh requested. The worker reads Google within about 10 minutes; refreshes that ran in the last hour are kept.' },
  refresh_failed: { tone: 'warning', text: 'The refresh could not be requested. Try again in a few minutes.' },
  disconnected: { tone: 'success', text: 'Google account disconnected. Its sign-in was removed at Google too.' },
  denied: { tone: 'warning', text: 'Google sign-in was cancelled, so nothing changed.' },
  state_mismatch: { tone: 'warning', text: 'That sign-in link had expired or came from another browser. Click Connect Google account again.' },
  not_configured: { tone: 'warning', text: 'The Google sign-in client is not set up on the server yet (the Architecture session adds it).' },
  no_refresh_token: { tone: 'warning', text: 'Google did not give long-term access. Click Connect again and allow access on Google’s screen.' },
  scope_missing: { tone: 'warning', text: 'Search Console access was not allowed on Google’s screen. Click Connect again and tick it.' },
  no_access: { tone: 'warning', text: 'That Google account cannot see the Search Console property. Sign in with an account that owns it (or is a Full user).' },
  table_missing: { tone: 'warning', text: 'The database update for the Google connection (migration 0122) is not applied yet. Nothing was saved.' },
  forbidden: { tone: 'warning', text: 'Only platform administrators can connect Google.' },
  failed: { tone: 'warning', text: 'Connecting Google failed. Nothing was saved. Try again in a few minutes.' },
}

/**
 * SEO round 1 (10, fallback): the Google connection behind the Search Console numbers. The service account is used
 * when Search Console accepts it; otherwise a platform administrator connects a Search Console owner's Google account
 * here (read-only access). The token itself is never shown.
 */
export function GoogleConnectionPanel({ status, outcome }: { status: GoogleConnectionStatus; outcome?: string }) {
  const message = outcome ? GOOGLE_OUTCOME_MESSAGES[outcome] : undefined
  const { connection } = status
  return (
    <section aria-labelledby="seo-google-heading" className="space-y-3 rounded-xl border border-mist-100 bg-white p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="seo-google-heading" className="text-lg font-bold text-navy-950">Google connection</h3>
        {connection ? <AdminChip tone="success">Google account connected</AdminChip> : <AdminChip tone="neutral">Service account only</AdminChip>}
      </div>
      <p className="max-w-3xl text-sm text-muted">
        Search numbers and index checks come from Google Search Console. The service account is used when Search Console accepts it.
        If it does not, connect the Google account of a Search Console owner once. Access is read-only, and you can disconnect it at any time.
      </p>
      {message ? (
        <p role="status" className={message.tone === 'success'
          ? 'rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900'
          : 'rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900'}>{message.text}</p>
      ) : null}

      {connection ? (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="text-muted">Property</dt><dd className="font-semibold text-navy-950">{connection.property}</dd></div>
          <div><dt className="text-muted">Permission</dt><dd className="font-semibold text-navy-950">{connection.permissionLevel ? PERMISSION_LABELS[connection.permissionLevel] ?? connection.permissionLevel : '–'}</dd></div>
          <div><dt className="text-muted">Connected</dt><dd className="text-navy-950">{WHEN.format(new Date(connection.connectedAt))}{connection.connectedByName ? ` by ${connection.connectedByName}` : ''}</dd></div>
          <div><dt className="text-muted">Last used</dt><dd className="text-navy-950">{connection.lastUsedAt ? WHEN.format(new Date(connection.lastUsedAt)) : 'Not yet'}{connection.lastError ? ` (failed: ${connection.lastError})` : ''}</dd></div>
        </dl>
      ) : null}

      {!status.tableReady ? (
        <p className="text-sm text-amber-900">The database update for this (migration 0122) is not applied yet, so an account cannot be connected.</p>
      ) : !status.configured ? (
        <p className="text-sm text-amber-900">The Google sign-in client is not set up on the server yet, so an account cannot be connected.</p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {status.tableReady && status.configured ? (
          // A plain link, not a form: the page's form-action policy would stop a form from continuing to Google.
          // eslint-disable-next-line @next/next/no-html-link-for-pages -- an API route that redirects to Google, never prefetched
          <a href="/api/admin/seo/google/start" className={buttonClass({ variant: connection ? 'secondary' : 'primary', size: 'sm' })}>
            {connection ? 'Connect a different Google account' : 'Connect Google account'}
          </a>
        ) : (
          <button type="button" disabled className={buttonClass({ variant: 'primary', size: 'sm' })}>Connect Google account</button>
        )}
        {connection ? (
          <form action={disconnectGoogleAccountAction}>
            <button type="submit" className={buttonClass({ variant: 'secondary', size: 'sm' })}>Disconnect</button>
          </form>
        ) : null}
      </div>
    </section>
  )
}
