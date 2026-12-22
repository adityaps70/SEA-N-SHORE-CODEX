import {
  ACCOUNT_EXPORT_FAILED,
  ACCOUNT_EXPORT_FORMAT_INVALID,
  ACCOUNT_EXPORT_HEADERS,
  accountExportDownload,
  accountExportFormat,
} from '@/features/account-export/download'
import { AwsAuthenticationRequiredError, requireAwsUser } from '@/features/auth/aws-queries'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function errorResponse(error: string, status: number) {
  return Response.json({ ok: false, error }, {
    status,
    headers: ACCOUNT_EXPORT_HEADERS,
  })
}

export async function GET(request?: Request) {
  const format = accountExportFormat(request ? new URL(request.url).searchParams.get('format') : null)
  if (!format) {
    return errorResponse(ACCOUNT_EXPORT_FORMAT_INVALID, 400)
  }

  let user: Awaited<ReturnType<typeof requireAwsUser>>
  try {
    user = await requireAwsUser()
  } catch (error) {
    if (error instanceof AwsAuthenticationRequiredError) {
      return errorResponse('Your session has expired. Sign in again to download your data.', 401)
    }
    return errorResponse(ACCOUNT_EXPORT_FAILED, 500)
  }

  try {
    return await accountExportDownload({ profileId: user.id, email: user.email }, format)
  } catch {
    return errorResponse(ACCOUNT_EXPORT_FAILED, 500)
  }
}
