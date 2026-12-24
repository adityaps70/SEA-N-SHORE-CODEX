import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileOrganizationFollow } from '@/features/mobile-api/production-organization-follow'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ slug: string }> }

/** Mobile app (API v1): whether this member follows the organisation, and its follower count (organization-follow.ts). */
export const GET = withMobileAuth<Params>(verifyMobileRequest, async ({ user }, { params }) => (
  mobileOrganizationFollow.get(user, (await params).slug)
))

/** Mobile app (API v1): follow or unfollow the organisation, { following }. */
export const POST = withMobileAuth<Params>(verifyMobileRequest, async ({ user, request }, { params }) => (
  mobileOrganizationFollow.set(user, (await params).slug, request)
))
