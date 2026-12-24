import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { ACCOUNT_EXPORT_FAILED, ACCOUNT_EXPORT_FORMAT_INVALID, accountExportFormat, type AccountExportFormat } from '@/features/account-export/download'
import { mobileError } from './http'

/**
 * Mobile app (API v1, batch 7): Settings › Account › Download my data, the same export the website gives.
 *
 * GET /account/export?format=json|zip   the download (attachment; private, no-store), JSON by default
 *
 * Behind the recent-sign-in check (the app asks for the password when the sign-in is older than 10 minutes): the
 * export holds the member's whole account, and an app token lives far longer than a website session.
 */
export type MobileDataExportDependencies = {
  download: (member: { profileId: string; email: string | null }, format: AccountExportFormat) => Promise<Response>
}

export function createMobileDataExport(deps: MobileDataExportDependencies) {
  return {
    async download(user: AwsVerifiedUser, request: Request) {
      const format = accountExportFormat(new URL(request.url).searchParams.get('format'))
      if (!format) return mobileError(400, 'invalid_request', ACCOUNT_EXPORT_FORMAT_INVALID)
      try {
        return await deps.download({ profileId: user.id, email: user.email }, format)
      } catch {
        return mobileError(500, 'server_error', ACCOUNT_EXPORT_FAILED)
      }
    },
  }
}
