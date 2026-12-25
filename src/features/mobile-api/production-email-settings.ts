import { createLearningEmailPreferences } from '@/features/learning/learning-email-sending'
import { memberTimeZoneRepository } from '@/features/learning/sessions/member-time-zone'
import { isValidTimeZone } from '@/features/learning/sessions/session-time'
import { createNotificationEmailPreferences } from '@/features/notification-emails/preferences'
import { createRankingEmailPreferences } from '@/features/ranking/ranking-email-sending'
import { revalidatePath } from 'next/cache'
import { createMobileEmailSettings } from './email-settings'

const activity = createNotificationEmailPreferences()
const topics = createRankingEmailPreferences()
const learning = createLearningEmailPreferences()

/** As the website's actions: Settings › Email notifications shows the change at once. */
function refresh() {
  try {
    revalidatePath('/settings/notifications')
  } catch {
    // Best effort.
  }
}

/** Bearer-bound: every preference call takes the id of the member behind the app's token (never the cookie session). */
export const mobileEmailSettings = createMobileEmailSettings({
  activity: (profileId) => activity.get(profileId),
  setActivity: async (profileId, kind, enabled) => {
    const saved = await activity.set(profileId, kind, enabled)
    if (saved) refresh()
    return saved
  },
  topics: (profileId) => topics.topics(profileId),
  setTopic: async (profileId, topic, enabled) => {
    await topics.set(profileId, topic, enabled)
    refresh()
  },
  learning: (profileId) => learning.learningEmailsEnabled(profileId),
  setLearning: async (profileId, enabled) => {
    await learning.setLearningEmails(profileId, enabled)
    refresh()
  },
  timeZone: (profileId) => memberTimeZoneRepository.get(profileId),
  saveTimeZone: async (profileId, choice) => {
    await memberTimeZoneRepository.save(profileId, choice)
    refresh()
  },
  isValidTimeZone,
})
