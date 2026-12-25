import { PERSONA_LABELS } from './persona'
import type { PublicProfile } from './types'

const PROFILE_TYPE_LABELS: Record<PublicProfile['profileType'], string> = {
  seafarer: 'Seafarer',
  maritime_professional: 'Maritime Professional',
  company: 'Company',
  trainer: 'Trainer',
  mentor: 'Mentor',
  recruiter: 'Recruiter',
  service_provider: 'Maritime Service Provider',
}

/**
 * The label under the profile photo (the profile header's identity badge): the profile type, else an older
 * profile's primary identity, else its profile type's label. The website's header (components/profile-header.tsx)
 * and the mobile app (GET /api/mobile/v1/profiles/:slug, memberType) both show this.
 */
export function profileIdentityLabel(profile: Pick<PublicProfile, 'persona' | 'primaryIdentity' | 'profileType'>): string {
  return profile.persona ? PERSONA_LABELS[profile.persona] : profile.primaryIdentity ?? PROFILE_TYPE_LABELS[profile.profileType]
}
