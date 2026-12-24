import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { OrganizationWorkspace } from '@/features/organizations/workspace-repository'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1, batch 5): following an organisation's page, with the website's own rules
 * (features/organizations/follow-actions.ts): only an active account can follow or unfollow, a closed organisation is
 * not found and cannot be followed (unfollowing it still works), and the change is the website's repository call
 * (features/organizations/workspace-repository.ts) with the bearer member's id. The website's action finds the member
 * from the cookie session; this never does.
 *
 * GET  /organizations/:slug/follow                         { following, followers }
 * POST /organizations/:slug/follow { following: boolean }  { following, followers }
 */
export type MobileOrganizationFollow = { following: boolean; followers: number }

const UNAVAILABLE = 'This organisation isn’t available.'
const followBody = z.object({ following: z.boolean() }).strict()

export function createMobileOrganizationFollow(deps: {
  getBySlug: (slug: string) => Promise<OrganizationWorkspace | null>
  /** The website's access rule: account_status is 'active' (features/access/repository.ts accountActive). */
  accountActive: (profileId: string) => Promise<boolean>
  getFollowState: (companyId: string, viewerId: string) => Promise<{ followerCount: number; following: boolean }>
  follow: (followerId: string, companyId: string) => Promise<void>
  unfollow: (followerId: string, companyId: string) => Promise<void>
}) {
  async function state(user: AwsVerifiedUser, companyId: string) {
    const { following, followerCount } = await deps.getFollowState(companyId, user.id)
    return mobileJson({ following, followers: followerCount } satisfies MobileOrganizationFollow)
  }

  function workspaceFor(slug: string) {
    return !slug || slug.length > 200 ? Promise.resolve(null) : deps.getBySlug(slug)
  }

  return {
    /** GET /api/mobile/v1/organizations/:slug/follow */
    async get(user: AwsVerifiedUser, slug: string) {
      const workspace = await workspaceFor(slug)
      if (!workspace || workspace.closure) return mobileError(404, 'not_found', UNAVAILABLE)
      return state(user, workspace.id)
    },

    /** POST /api/mobile/v1/organizations/:slug/follow { following } */
    async set(user: AwsVerifiedUser, slug: string, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = followBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Send { following: true } or { following: false }.')
      const workspace = await workspaceFor(slug)
      if (!workspace) return mobileError(404, 'not_found', UNAVAILABLE)
      // Organization closure (0116): a closed organisation cannot be followed, but unfollowing it still works.
      if (parsed.data.following && workspace.closure) return mobileError(404, 'not_found', UNAVAILABLE)
      if (!await deps.accountActive(user.id)) {
        return mobileError(403, 'not_permitted', 'Your account cannot update organization follows right now.')
      }
      if (parsed.data.following) await deps.follow(user.id, workspace.id)
      else await deps.unfollow(user.id, workspace.id)
      return state(user, workspace.id)
    },
  }
}
