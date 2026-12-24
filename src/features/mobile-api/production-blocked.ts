import { withAdminAvatarUrls } from '@/features/admin/avatars'
import { blockedMembersRepository } from '@/features/network/blocked-members-repository'
import { signalsRepository } from '@/features/signals/repository'
import { createMobileBlocked } from './blocked'

/** Production wiring for Blocked & muted in the app: the website's repositories, always with the bearer member's id. */
export const mobileBlocked = createMobileBlocked({
  listBlocked: (viewerId) => blockedMembersRepository.listBlockedByViewer(viewerId),
  listMutes: (viewerId) => signalsRepository.listMutes(viewerId),
  signAvatars: (rows) => withAdminAvatarUrls(rows),
  unmute: (viewerId, muteId) => signalsRepository.unmute(viewerId, muteId),
})
