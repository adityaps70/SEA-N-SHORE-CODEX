'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requirePlatformAdministratorUser } from '@/features/admin/access'
import { googleOAuthConfig, revokeRefreshToken, unsealRefreshToken } from './google-connection'
import { seoDashboardRepository } from './repository'

/**
 * SEO round 1 (10, fallback): Admin › SEO › "Disconnect" (Connect is the admin-only route
 * /api/admin/seo/google/start). Platform administrators only (role and authenticator app, as for every admin action).
 */
/** Forgets the connected account: Google revokes the token (best effort) and the sealed copy is deleted. */
export async function disconnectGoogleAccountAction(): Promise<void> {
  const admin = await requirePlatformAdministratorUser()
  const connection = await seoDashboardRepository.googleConnection().catch(() => null)
  const config = googleOAuthConfig()
  if (connection && config) {
    const refreshToken = unsealRefreshToken(config.tokenKey, connection.sealedRefreshToken)
    if (refreshToken) await revokeRefreshToken({ refreshToken })
  }
  const removed = await seoDashboardRepository.deleteGoogleConnection().catch(() => false)
  if (removed) await seoDashboardRepository.audit(admin.id, 'seo.google_disconnected', {}).catch(() => undefined)
  revalidatePath('/admin/seo')
  redirect('/admin/seo?google=disconnected')
}

/**
 * "Refresh now": asks the worker to run every Google refresh that last ran over an hour ago at its next check (it
 * checks every 10 minutes). Refreshes from the last hour are kept, so Google's daily limits are not used up.
 */
export async function refreshGoogleDataNowAction(): Promise<void> {
  await requirePlatformAdministratorUser()
  const requested = await seoDashboardRepository.requestRefresh().catch(() => null)
  revalidatePath('/admin/seo')
  redirect(`/admin/seo?google=${requested === null ? 'refresh_failed' : 'refresh_requested'}`)
}
