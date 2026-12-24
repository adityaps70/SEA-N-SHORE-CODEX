import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { PUSH_COPY, PUSH_KINDS, type PushKind } from '@/features/mobile-push/kinds'
import { isExpoPushToken } from '@/features/mobile-push/repository'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1): push notifications (migration 0124; owner, 17 Dec 2026).
 *
 * POST /push/devices         { token, platform, appVersion? }   this phone allowed notifications
 * POST /push/devices/remove  { token }                          signing out, or notifications turned off
 * GET  /push/preferences                                       { available, preferences: [{ kind, title, description, enabled }] }
 * POST /push/preferences     { kind, enabled }                  one switch
 *
 * Until pushes are switched on for the server (MOBILE_PUSH_ENABLED=1, after 0124 runs) every route answers 404
 * not_found, and the app keeps its push settings hidden and registers nothing.
 */
export type MobilePushDependencies = {
  enabled: () => boolean
  /** The sign-in this request comes from (pushes to the phone stop when it is signed out). */
  sessionIdFor: (user: AwsVerifiedUser, request: Request) => Promise<string | null>
  registerDevice: (device: { profileId: string; sessionId: string | null; token: string; platform: 'ios' | 'android'; appVersion: string | null }) => Promise<unknown>
  removeDevice: (profileId: string, token: string) => Promise<unknown>
  getPreferences: (profileId: string) => Promise<Record<PushKind, boolean>>
  setPreference: (profileId: string, kind: PushKind, enabled: boolean) => Promise<boolean>
}

const NOT_AVAILABLE = 'Push notifications aren’t available yet.'
const tokenSchema = z.string().refine(isExpoPushToken)
const registerBody = z.object({
  token: tokenSchema,
  platform: z.enum(['ios', 'android']),
  appVersion: z.string().trim().min(1).max(40).regex(/^[0-9A-Za-z.+-]+$/).nullable().optional(),
}).strict()
const removeBody = z.object({ token: tokenSchema }).strict()
const preferenceBody = z.object({ kind: z.enum(PUSH_KINDS), enabled: z.boolean() }).strict()

export function createMobilePush(deps: MobilePushDependencies) {
  async function body(request: Request) {
    const read = await readMobileJsonBody(request)
    return read
  }

  async function preferencesResponse(profileId: string) {
    const values = await deps.getPreferences(profileId)
    return mobileJson({
      available: true,
      preferences: PUSH_KINDS.map((kind) => ({ kind, ...PUSH_COPY[kind], enabled: values[kind] })),
    })
  }

  return {
    async register(user: AwsVerifiedUser, request: Request) {
      if (!deps.enabled()) return mobileError(404, 'not_found', NOT_AVAILABLE)
      const read = await body(request)
      if (!read.ok) return read.response
      const parsed = registerBody.safeParse(read.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'This phone can’t receive notifications.')
      await deps.registerDevice({
        profileId: user.id,
        sessionId: await deps.sessionIdFor(user, request),
        token: parsed.data.token,
        platform: parsed.data.platform,
        appVersion: parsed.data.appVersion ?? null,
      })
      return mobileJson({ registered: true })
    },

    async remove(user: AwsVerifiedUser, request: Request) {
      if (!deps.enabled()) return mobileError(404, 'not_found', NOT_AVAILABLE)
      const read = await body(request)
      if (!read.ok) return read.response
      const parsed = removeBody.safeParse(read.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Invalid device.')
      await deps.removeDevice(user.id, parsed.data.token)
      return mobileJson({ removed: true })
    },

    async preferences(user: AwsVerifiedUser) {
      if (!deps.enabled()) return mobileError(404, 'not_found', NOT_AVAILABLE)
      return preferencesResponse(user.id)
    },

    async setPreference(user: AwsVerifiedUser, request: Request) {
      if (!deps.enabled()) return mobileError(404, 'not_found', NOT_AVAILABLE)
      const read = await body(request)
      if (!read.ok) return read.response
      const parsed = preferenceBody.safeParse(read.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Choose a notification type.')
      if (!await deps.setPreference(user.id, parsed.data.kind, parsed.data.enabled)) return mobileError(404, 'not_found', 'Your account was not found.')
      return preferencesResponse(user.id)
    },
  }
}
