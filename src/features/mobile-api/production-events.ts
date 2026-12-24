import { userCan } from '@/features/access/server'
import { calendarEventRepository } from '@/features/events/calendar-repository'
import { getEventsForYouFor } from '@/features/ranking/suggestions'
import { siteUrlFor } from '@/lib/site-url'
import { createMobileEvents } from './events'

export const mobileEvents = createMobileEvents({
  repository: calendarEventRepository,
  eventsForYouFor: (user) => getEventsForYouFor(user),
  canAttend: (profileId) => userCan(profileId, 'event.attend'),
  webUrl: (path) => siteUrlFor(path).toString(),
})
