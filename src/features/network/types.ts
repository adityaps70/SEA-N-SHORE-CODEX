import type { PublicProfile } from '@/features/profiles/types'

export const NETWORK_TABS = ['discover', 'connections', 'requests', 'following'] as const

export type NetworkTab = (typeof NETWORK_TABS)[number]

export const NETWORK_FOLLOW_VIEWS = ['following', 'followers'] as const
export type NetworkFollowView = (typeof NETWORK_FOLLOW_VIEWS)[number]

export type ConnectionRelationship =
  | { kind: 'none'; connectionId: null }
  | { kind: 'incoming_pending'; connectionId: string }
  | { kind: 'outgoing_pending'; connectionId: string }
  | { kind: 'connected'; connectionId: string }

export type RelationshipState = {
  following: boolean
  connection: ConnectionRelationship
}

export type NetworkProfile = PublicProfile & {
  relationship: RelationshipState
  relationshipSince?: string | null
  /** Round G: one plain line on a People you may know card ("12 mutual connections"). */
  suggestionReason?: string | null
  /** Round H (H7): set on the Following list; the server still decides when Message is pressed. */
  canMessage?: boolean
  /** Shows the "Founding Member" badge (owner, 28 Dec 2026): held and not hidden. */
  foundingMember?: boolean
}

export type NetworkConnectionRow = {
  id: string
  user_low_id: string
  user_high_id: string
  requested_by: string
  status: 'pending' | 'accepted'
  created_at: string
  updated_at: string
}

export type NetworkHubData = {
  tab: NetworkTab
  profiles: NetworkProfile[]
  receivedRequests: NetworkProfile[]
  sentRequests: NetworkProfile[]
  incomingRequestCount: number
  totalCount: number
  followView?: NetworkFollowView
}
