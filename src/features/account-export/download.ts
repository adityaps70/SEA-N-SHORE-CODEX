import { accountExportRepository } from './repository'
import { createAccountExportZip, type AccountExportPayload } from './zip'

/**
 * Settings › Account › Download my data: the member's export as a JSON or ZIP download. Shared by the website's
 * /api/account/export (cookie sign-in) and the app's /api/mobile/v1/account/export (bearer sign-in, batch 7); each
 * route checks who is signed in and passes that member alone.
 */
export type AccountExportFormat = 'json' | 'zip'

export const ACCOUNT_EXPORT_HEADERS = {
  'Cache-Control': 'private, no-store',
  'Pragma': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
}

export const ACCOUNT_EXPORT_FAILED = 'We could not prepare your data export right now. Please try again.'
export const ACCOUNT_EXPORT_FORMAT_INVALID = 'Choose either ZIP or JSON for your data export.'

export function accountExportFormat(value: string | null): AccountExportFormat | null {
  const format = value ?? 'json'
  return format === 'json' || format === 'zip' ? format : null
}

/** Builds the download for one member. Throws when the export cannot be read; the route answers with its own error shape. */
export async function accountExportDownload(
  member: { profileId: string; email: string | null },
  format: AccountExportFormat,
  exportAccountData: (profileId: string) => Promise<AccountExportPayload['data']> = (profileId) => accountExportRepository.exportAccountData(profileId),
) {
  const data = await exportAccountData(member.profileId)
  const generatedAt = new Date().toISOString()
  const date = generatedAt.slice(0, 10)
  const payload: AccountExportPayload = {
    schemaVersion: 1,
    generatedAt,
    account: { profileId: member.profileId, email: member.email },
    data,
  }

  if (format === 'zip') {
    return new Response(createAccountExportZip(payload), {
      status: 200,
      headers: {
        ...ACCOUNT_EXPORT_HEADERS,
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="sea-n-shore-data-export-' + date + '.zip"',
      },
    })
  }

  return new Response(JSON.stringify(payload, null, 2) + '\n', {
    status: 200,
    headers: {
      ...ACCOUNT_EXPORT_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="sea-n-shore-data-export-' + date + '.json"',
    },
  })
}
