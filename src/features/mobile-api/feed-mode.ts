import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { FeedMode } from '@/features/feed/types'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): the website's "Top for you · Recent" switch.
 *
 * POST /api/mobile/v1/feed/mode { mode: 'top' | 'recent' }
 *      → 200 { mode }   saved the way the website's switch saves it (features/feed/actions.ts setFeedMode:
 *        member_preferences.feed_mode, through features/feed/preferences.ts), so the choice follows the member to
 *        the website and every device. The next GET /feed (without `next`) opens in that mode.
 *      → 400 invalid_request for any other body; 500 if it could not be saved (the website's "We could not change
 *        the feed"). Never 401 for these: the app signs out on 401.
 *
 * Like the website's action it saves the choice whether or not the ranked feed is on for the member; while it is off,
 * GET /feed reports `modeSwitch: false` and the app shows no switch, as the website does.
 */
export type MobileFeedModeDependencies = {
  /** The website's store for the choice: features/feed/preferences.ts setMode(profileId, mode). */
  saveMode: (profileId: string, mode: FeedMode) => Promise<void>
}

const modeBody = z.object({ mode: z.enum(['top', 'recent']) }).strict()

export function createMobileFeedMode(deps: MobileFeedModeDependencies) {
  return {
    /** POST /api/mobile/v1/feed/mode */
    async setMode(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const parsed = modeBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Unknown feed mode.')
      await deps.saveMode(user.id, parsed.data.mode)
      return mobileJson({ mode: parsed.data.mode })
    },
  }
}
