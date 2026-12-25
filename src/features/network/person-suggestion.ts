import type { NetworkProfile } from './types'

/**
 * Organisation pages never belong in People you may know, whatever the server returned. Shared by the website's
 * suggestion rows (components/suggestion-deck.tsx) and the app's Discover list (features/mobile-api/network.ts).
 */
export function isPersonSuggestion(profile: Pick<NetworkProfile, 'identityRoot' | 'profileType'>) {
  return profile.identityRoot !== 'organisation' && profile.profileType !== 'company'
}
