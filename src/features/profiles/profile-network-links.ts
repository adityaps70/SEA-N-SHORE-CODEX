/** Client-safe network-count types, rules and links (no database imports). */

import { firstNameOf } from './display-name'
import { DEFAULT_CONNECTIONS_VISIBILITY, type ConnectionsVisibility } from './privacy-choices'

export const PROFILE_NETWORK_LISTS = ['connections', 'followers', 'following'] as const
export type ProfileNetworkList = (typeof PROFILE_NETWORK_LISTS)[number]

export type ProfileNetworkCounts = {
  connections: number
  followers: number
  following: number
}

/**
 * What a viewer may see about a member's network:
 * - counts: any signed-in member;
 * - the lists behind them: the member themself, and others as the member's "Who can see my connections" choice
 *   (Settings › Privacy) allows: everyone, their connections (the default) or only them.
 * Signed-out visitors see neither.
 */
export type ProfileNetworkSummary = {
  counts: ProfileNetworkCounts
  isOwner: boolean
  canViewLists: boolean
  /** The member's "Who can see my connections" choice; 'connections' (the default) when not given. */
  visibility?: ConnectionsVisibility
}

/** The line under the counts, as the member's choice actually is. */
export function profileNetworkPrivacyNote(summary: ProfileNetworkSummary, fullName: string) {
  const visibility = summary.visibility ?? DEFAULT_CONNECTIONS_VISIBILITY
  const name = firstNameOf(fullName, 'this member')
  if (summary.isOwner) {
    if (visibility === 'everyone') return 'All Sea N Shore members can see who is in these lists.'
    if (visibility === 'only_me') return 'Only you can see who is in these lists. Other members see only the numbers.'
    return 'Your connections can see who is in these lists. Other members see only the numbers.'
  }
  if (summary.canViewLists) {
    return visibility === 'everyone'
      ? `${name} lets all Sea N Shore members see who is in these lists.`
      : 'You can see these lists because you are connected.'
  }
  if (visibility === 'only_me') return `Only ${name} can see who is in these lists.`
  return `Only ${name}'s connections can see who is in these lists.`
}

/** A list the viewer may not open: what the website's list page says instead of the people. */
export function profileNetworkLockedCopy(visibility: ConnectionsVisibility | undefined, fullName: string) {
  const name = firstNameOf(fullName, 'this member')
  if (visibility === 'only_me') {
    return {
      title: `Only ${name} can see this list.`,
      detail: `Signed-in members can see how many connections and followers someone has. ${name} keeps who is in their network to themself.`,
    }
  }
  return {
    title: `Only ${name}'s connections can see this list.`,
    detail: `Signed-in members can see how many connections and followers someone has. Connect with ${name} to see who is in their network.`,
  }
}

export const PROFILE_NETWORK_LIST_LIMIT = 100

export function parseProfileNetworkList(value: unknown): ProfileNetworkList {
  return PROFILE_NETWORK_LISTS.find((entry) => entry === value) ?? 'connections'
}

/** Where each count links: the owner's own network hub, or the member's list page. */
export function profileNetworkListHref(list: ProfileNetworkList, target: { isOwner: boolean; slug: string }) {
  if (target.isOwner) {
    if (list === 'connections') return '/network?tab=connections'
    return `/network?tab=following&view=${list}`
  }
  return `/people/${encodeURIComponent(target.slug)}/network?view=${list}`
}
