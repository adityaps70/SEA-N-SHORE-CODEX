import { createNotificationQueries } from '@/features/notifications/queries'
import { createNotificationRepository, markAllNotificationsReadInAurora, markNotificationsReadInAurora } from '@/features/notifications/repository'
import { getAwsPublicProfilesByIds } from '@/features/profiles/aws-queries'
import { isRankingEnabled } from '@/features/ranking/switches'
import { siteOrigin } from '@/lib/site-url'
import { createMobileNotifications } from './notifications'

const repository = createNotificationRepository()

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
