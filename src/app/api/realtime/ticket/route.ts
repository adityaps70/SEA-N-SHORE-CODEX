import {
  AwsAuthenticationRequiredError,
  requireAwsUser,
} from '@/features/auth/aws-queries'
import { issueRealtimeTicket } from '@/features/realtime/issue-ticket'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST() {
  try {
    const user = await requireAwsUser()

    return Response.json(issueRealtimeTicket(user.id), {
      status: 200,
      headers: {
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    if (error instanceof AwsAuthenticationRequiredError) {
      return Response.json(
        { error: error.message },
        {
          status: 401,
          headers: {
            'Cache-Control': 'private, no-store',
          },
        },
      )
    }

    throw error
  }
}
