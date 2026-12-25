import { verifyMobileRequest } from '@/features/mobile-api/production-auth'
import { mobileHashtagFollow } from '@/features/mobile-api/production-hashtag-follow'
import { withMobileAuth } from '@/features/mobile-api/route-handler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ tag: string }> }

/** Mobile app (API v1): whether this member follows the hashtag, with its followers and posts (hashtag-follow.ts). */
export const GET = withMobileAuth<Params>(verifyMobileRequest, async ({ user }, { params }) => (
  mobileHashtagFollow.get(user, (await params).tag)
))

/** Mobile app (API v1): follow or unfollow the hashtag, { following }. */
export const POST = withMobileAuth<Params>(verifyMobileRequest, async ({ user, request }, { params }) => (
  mobileHashtagFollow.set(user, (await params).tag, request)
))
