import { getVerifiedUser } from '@/features/auth/queries'
import { reportFiltersFrom } from '@/features/learning/company-training/report-rules'
import { trainingReportRepository } from '@/features/learning/company-training/report-repository'
import { SeatError } from '@/features/learning/company-training/seat-rules'
import { backgroundFetchRefused, isBackgroundFetch } from '@/lib/http/background-fetch'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function textError(message: string, status: number) {
  return new Response(message, { status, headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'text/plain; charset=utf-8' } })
}

/**
 * Company private training: the training report as CSV (staff, rank, vessel, course, due date, status, progress, best
 * quiz score, completion date, certificate number and expiry), with the filters of the report page. For the
 * organization's training managers only. Every export is audited with its row count.
 */
export async function GET(request: Request, { params }: { params: Promise<{ companyId: string }> }) {
  // A prefetch never builds or audits an export; only a person's own download does.
  if (isBackgroundFetch(request.headers)) return backgroundFetchRefused()
  const user = await getVerifiedUser()
  if (!user) return textError('Sign in to download the training report.', 401)
  const { companyId } = await params
  if (!UUID.test(companyId)) return textError('Not found', 404)
  const search = new URL(request.url).searchParams
  const filters = reportFiltersFrom({
    course: search.get('course'),
    status: search.get('status'),
    vessel: search.get('vessel'),
    rank: search.get('rank'),
  })
  try {
    const csv = await trainingReportRepository.exportCsv({ actorId: user.id }, companyId, filters)
    const date = new Date().toISOString().slice(0, 10)
    return new Response(csv, {
      status: 200,
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="sea-n-shore-training-report-${date}.csv"`,
      },
    })
  } catch (error) {
    if (error instanceof SeatError) return textError('Not found', 404)
    console.error('[company_training_report_export_failed]', { error: error instanceof Error ? error.name : 'unknown' })
    return textError('The report could not be created. Please try again.', 500)
  }
}
