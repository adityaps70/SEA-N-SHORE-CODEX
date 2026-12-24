import { requireAwsUser } from '@/features/auth/aws-queries'
import { learnerCertificatePdf } from '@/features/learning/certificate-download'
import { backgroundFetchRefused, isBackgroundFetch } from '@/lib/http/background-fetch'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ enrollmentId: string }> },
) {
  // Owner (21 Nov): a prefetch never issues a certificate or builds a PDF; only a person's own download does.
  if (isBackgroundFetch(request.headers)) return backgroundFetchRefused()
  const user = await requireAwsUser()
  const { enrollmentId } = await params

  try {
    const pdf = await learnerCertificatePdf(user.id, enrollmentId)
    if (!pdf) return new Response('Certificate not available', { status: 404 })

    return new Response(Buffer.from(pdf.bytes), {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${pdf.fileName}"`,
        'cache-control': 'private, no-store',
      },
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'certificate_enrollment_not_accessible') {
      return new Response('Not found', { status: 404 })
    }
    throw error
  }
}
