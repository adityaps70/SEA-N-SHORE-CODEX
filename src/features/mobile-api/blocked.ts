import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { BlockedMember } from '@/features/network/blocked-members-repository'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1): Settings → Blocked & muted, read and changed with the website's own code (the
 * /settings/blocked page: features/network/blocked-members-repository.ts and features/signals/repository.ts).
 *
 * GET    /network/blocked        → { blocked: MobileBlockedMember[], muted: MobileMutedEntry[] }   newest first
 * DELETE /network/muted/:muteId  → { muteId, unmuted: true }
 *
 * Unblocking is POST /network/actions { action: 'unblock', targetId } (features/mobile-api/network.ts), as before.
 *
 * Only the blocks and mutes the member made are listed (never who blocked them). A deleted or suspended account keeps
 * its row so the block can still be lifted, with no profile details (slug, headline and photo are null), as on the
 * website.
 */
export type MobileBlockedMember = {
  id: string
  slug: string | null
  fullName: string
  headline: string | null
  avatarUrl: string | null
  blockedAt: string
}

export type MobileMutedEntry = {
  id: string
  kind: 'person' | 'org'
  name: string
  slug: string | null
  subtitle: string | null
  mutedAt: string
}

type SignAvatars = <T extends { avatarPath?: string | null }>(rows: readonly T[]) => Promise<Array<T & { avatarUrl: string | null }>>

const uuid = z.string().uuid()
const MUTE_UNAVAILABLE = 'This entry isn’t available.'

export function createMobileBlocked(deps: {
  /** blockedMembersRepository.listBlockedByViewer: the website's list (200 newest). */
  listBlocked: (viewerId: string) => Promise<BlockedMember[]>
  /** signalsRepository.listMutes */
  listMutes: (viewerId: string) => Promise<MobileMutedEntry[]>
  /** The website's photo signing for this list (withAdminAvatarUrls). */
  signAvatars: SignAvatars
  /** signalsRepository.unmute: only the member's own mute row (false when it isn't theirs or is gone). */
  unmute: (viewerId: string, muteId: string) => Promise<boolean>
}) {
  return {
    /** GET /api/mobile/v1/network/blocked */
    async list(user: AwsVerifiedUser) {
      const [blockedRows, muted] = await Promise.all([
        deps.listBlocked(user.id),
        // As on the website: before migration 0083 the mutes table does not exist, and the section is then empty.
        deps.listMutes(user.id).catch(() => []),
      ])
      const blocked = await deps.signAvatars(blockedRows)
      return mobileJson({
        blocked: blocked.map((member): MobileBlockedMember => ({
          id: member.id,
          slug: member.slug,
          fullName: member.fullName,
          headline: member.headline,
          avatarUrl: member.avatarUrl,
          blockedAt: member.blockedAt,
        })),
        muted: muted.map((item): MobileMutedEntry => ({
          id: item.id, kind: item.kind, name: item.name, slug: item.slug, subtitle: item.subtitle, mutedAt: item.mutedAt,
        })),
      })
    },

    /** DELETE /api/mobile/v1/network/muted/:muteId */
    async unmute(user: AwsVerifiedUser, muteId: string) {
      if (!uuid.safeParse(muteId).success) return mobileError(404, 'not_found', MUTE_UNAVAILABLE)
      if (!await deps.unmute(user.id, muteId)) return mobileError(404, 'not_found', MUTE_UNAVAILABLE)
      return mobileJson({ muteId, unmuted: true })
    },
  }
}
