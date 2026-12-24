import type { CommunityGroup } from './types'

/**
 * The Communities page's "Suggested for you" when personalised suggestions are off (moved here unchanged from
 * app/(app)/community/page.tsx so the app's list follows the same rule): suggestions first (rank, vessel types,
 * persona), then the most active communities the member has not joined; communities already shown under "Popular
 * this week" only when fewer than three would be left.
 */
export function pickCommunitySuggestions(suggested: CommunityGroup[], popular: CommunityGroup[], popularShown: CommunityGroup[], limit: number) {
  const seen = new Set<string>()
  const result: CommunityGroup[] = []
  const shownIds = new Set(popularShown.map((group) => group.id))
  const add = (group: CommunityGroup) => {
    if (seen.has(group.id) || result.length >= limit) return
    const status = group.viewerMembership?.status
    if (status === 'active' || status === 'pending') return
    seen.add(group.id)
    result.push(group)
  }
  suggested.forEach(add)
  popular.filter((group) => !shownIds.has(group.id)).forEach(add)
  if (result.length < 3) popular.forEach(add)
  return result
}
