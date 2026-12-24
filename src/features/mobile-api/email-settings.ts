import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { NOTIFICATION_EMAIL_DEFAULTS, NOTIFICATION_EMAIL_KINDS, type NotificationEmailKind } from '@/features/notification-emails/kinds'
import type { RankingEmailTopic } from '@/features/ranking/ranking-email'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1, batch 7): Settings › Email notifications, as the website's page shows and saves it. Everything
 * still appears in Notifications in the app; these switches only choose what also comes by email. The path mirrors the
 * website's page (/settings/notifications); it is not an email-address change, so it needs no recent sign-in.
 *
 * GET  /settings/notifications   { activity: { messages, connection_requests, comments, mentions }, jobAlerts, weeklyDigest,
 *                          learning, timeZone: { source: 'auto' | 'manual', timeZone: string | null } }
 * POST /settings/notifications   { setting: activity kind | 'job_alerts' | 'weekly_digest' | 'learning', enabled: boolean }
 *                        | { setting: 'time_zone', source: 'auto' | 'manual', timeZone: string | null }
 *                        → the same shape as GET, after the change
 */

type TimeZoneChoice = { source: 'auto' | 'manual'; timeZone: string | null }

export type MobileEmailSettingsDependencies = {
  activity: (profileId: string) => Promise<Record<NotificationEmailKind, boolean>>
  setActivity: (profileId: string, kind: NotificationEmailKind, enabled: boolean) => Promise<boolean>
  topics: (profileId: string) => Promise<Record<RankingEmailTopic, boolean>>
  setTopic: (profileId: string, topic: RankingEmailTopic, enabled: boolean) => Promise<unknown>
  learning: (profileId: string) => Promise<boolean>
  setLearning: (profileId: string, enabled: boolean) => Promise<unknown>
  timeZone: (profileId: string) => Promise<TimeZoneChoice>
  saveTimeZone: (profileId: string, choice: TimeZoneChoice) => Promise<unknown>
  isValidTimeZone: (value: unknown) => value is string
}

const switchBody = z.object({
  setting: z.enum([...NOTIFICATION_EMAIL_KINDS, 'job_alerts', 'weekly_digest', 'learning']),
  enabled: z.boolean(),
}).strict()
const timeZoneBody = z.object({
  setting: z.literal('time_zone'),
  source: z.enum(['auto', 'manual']),
  timeZone: z.string().max(64).nullable(),
}).strict()

const NOT_SAVED = 'Your email setting could not be saved. Please try again.'

export function createMobileEmailSettings(deps: MobileEmailSettingsDependencies) {
  async function read(profileId: string) {
    const [activity, topics, learning, timeZone] = await Promise.all([
      // As the website: before the switch columns or topic table exist, show the defaults (on).
      deps.activity(profileId).catch(() => ({ ...NOTIFICATION_EMAIL_DEFAULTS })),
      deps.topics(profileId).catch(() => ({ job_alerts: true, weekly_digest: true })),
      deps.learning(profileId),
      deps.timeZone(profileId).catch((): TimeZoneChoice => ({ timeZone: null, source: 'auto' })),
    ])
    return { activity, jobAlerts: topics.job_alerts, weeklyDigest: topics.weekly_digest, learning, timeZone }
  }

  return {
    async get(user: AwsVerifiedUser) {
      return mobileJson(await read(user.id))
    },

    async update(user: AwsVerifiedUser, request: Request) {
      const body = await readMobileJsonBody(request)
      if (!body.ok) return body.response
      const zone = timeZoneBody.safeParse(body.body)
      if (zone.success) {
        const { source, timeZone } = zone.data
        if (source === 'manual' && !deps.isValidTimeZone(timeZone)) return mobileError(400, 'invalid_request', 'Choose a time zone from the list.')
        try {
          await deps.saveTimeZone(user.id, { source, timeZone: timeZone && deps.isValidTimeZone(timeZone) ? timeZone : null })
        } catch {
          return mobileError(500, 'server_error', 'We could not save your time zone. Please try again.')
        }
        return mobileJson(await read(user.id))
      }
      const parsed = switchBody.safeParse(body.body)
      if (!parsed.success) return mobileError(400, 'invalid_request', 'Choose on or off.')
      const { setting, enabled } = parsed.data
      try {
        if (setting === 'learning') await deps.setLearning(user.id, enabled)
        else if (setting === 'job_alerts' || setting === 'weekly_digest') await deps.setTopic(user.id, setting, enabled)
        else if (!(await deps.setActivity(user.id, setting, enabled))) return mobileError(500, 'server_error', NOT_SAVED)
      } catch {
        return mobileError(500, 'server_error', NOT_SAVED)
      }
      return mobileJson(await read(user.id))
    },
  }
}
