import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { MentionCandidate } from '@/features/feed/mention-candidates'
import { mobileJson } from './http'

/**
 * Mobile app (API v1), batch 6: "@" while writing a post, repost or comment, with the website's own mention search
 * (features/feed/mention-candidates.ts, behind the website's composer): members from the website's people search for
 * this member (blocks and privacy applied), at most 8, then verified or claimed organization pages whose name matches,
 * at most 5 (none for an empty search). The app inserts "@<fullName>" or "@<name>" into the text and sends the ids
 * with the post or comment (`mentionProfileIds`, `organizationMentionIds`: mention-ids.ts).
 *
 * GET /mentions?q=<text>   up to 80 characters are searched (the website's limit)
 *     → 200 { members: [{ id, slug, fullName, avatarUrl, headline, rank, currentOrganization }],
 *             organizations: [{ id, slug, name, logoUrl, subtitle }] }
 *
 * `currentOrganization` is the organisation the member typed on their profile (the website's currentCompany), as on
 * post authors. A list the website could not load comes back empty, as on the website.
 */
export type MobileMentionsDependencies = {
  searchFor: (user: AwsVerifiedUser) => (query: string) => Promise<MentionCandidate[]>
}

export type MobileMemberMention = {
  id: string
  slug: string
  fullName: string
  avatarUrl: string | null
  headline: string | null
  rank: string | null
  currentOrganization: string | null
}
export type MobileOrganizationMentionCandidate = { id: string; slug: string; name: string; logoUrl: string | null; subtitle: string | null }

export function createMobileMentions(deps: MobileMentionsDependencies) {
  return {
    /** GET /api/mobile/v1/mentions */
    async search(user: AwsVerifiedUser, request: Request) {
      const query = new URL(request.url).searchParams.get('q') ?? ''
      const candidates = await deps.searchFor(user)(query.slice(0, 200))
      const members: MobileMemberMention[] = []
      const organizations: MobileOrganizationMentionCandidate[] = []
      for (const candidate of candidates) {
        if (candidate.kind === 'member') {
          members.push({
            id: candidate.id,
            slug: candidate.slug,
            fullName: candidate.fullName,
            avatarUrl: candidate.avatarUrl,
            headline: candidate.headline,
            rank: candidate.rank,
            currentOrganization: candidate.currentCompany,
          })
        } else {
          organizations.push({ id: candidate.id, slug: candidate.slug, name: candidate.name, logoUrl: candidate.logoUrl, subtitle: candidate.subtitle })
        }
      }
      return mobileJson({ members, organizations })
    },
  }
}
