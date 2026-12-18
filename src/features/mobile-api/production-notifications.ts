import { createNotificationQueries } from '@/features/notifications/queries'
import { createNotificationRepository, markAllNotificationsReadInAurora, markNotificationsReadInAurora } from '@/features/notifications/repository'
import { getAwsPublicProfilesByIds } from '@/features/profiles/aws-queries'
import { isRankingEnabled } from '@/features/ranking/switches'
import { siteOrigin } from '@/lib/site-url'
import { query } from '@/lib/db/client'
import { createMobileNotifications, MOBILE_NOTIFICATION_TYPES } from './notifications'

const websiteRepository = createNotificationRepository()

/** The app's unread count: the website's count, but only for the notifications the app shows. */
export const MOBILE_UNREAD_COUNT_SQL = `select count(*)::text as unread_count
         from public.notifications
         where recipient_id = $1
           and read_at is null
           and notification_type::text = any($2::text[])`

const repository: typeof websiteRepository = {
  ...websiteRepository,
  async countUnread(recipientId: string) {
    const rows = await query<{ unread_count: string }>(MOBILE_UNREAD_COUNT_SQL, [recipientId, [...MOBILE_NOTIFICATION_TYPES]])
    return Number(rows[0]?.unread_count ?? 0)
  },
}

export const mobileNotifications = createMobileNotifications({
  // The website's queries, for the member behind the bearer token (not the website's cookie session).
  queriesFor: (user) => createNotificationQueries({
    requireUser: async () => user,
    repository,
    getProfiles: getAwsPublicProfilesByIds,
    groupingEnabled: (profileId) => isRankingEnabled('notifications', profileId),
  }),
  markRead: markNotificationsReadInAurora,
  markAllRead: markAllNotificationsReadInAurora,
  siteOrigin,
})
