import { checkSessionForAccessToken } from '@/features/account-security/session-runtime'
import { mobilePushEnabled } from '@/features/mobile-push/expo-client'
import { createMobilePushRepository } from '@/features/mobile-push/repository'
import { createMobilePush } from './push'

const repository = createMobilePushRepository()

export const mobilePush = createMobilePush({
  enabled: () => mobilePushEnabled(),
  sessionIdFor: async (user, request) => {
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
    if (!token) return null
    const check = await checkSessionForAccessToken(token, user.id, request.headers).catch(() => null)
    return check && check.status === 'active' ? check.sessionId : null
  },
  registerDevice: (device) => repository.registerDevice(device),
  removeDevice: (profileId, token) => repository.removeDevice(profileId, token),
  getPreferences: (profileId) => repository.getPreferences(profileId),
  setPreference: (profileId, kind, enabled) => repository.setPreference(profileId, kind, enabled),
})
