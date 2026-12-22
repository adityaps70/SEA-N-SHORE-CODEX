import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { OwnProfile } from '@/features/profiles/types'

/**
 * Mobile app (API v1): GET /api/mobile/v1/me. Who is signed in, and the profile basics the app's header and start-up
 * screen need. A member who has not finished onboarding has no profile yet (`onboardingRequired: true`), exactly as
 * on the web, where such a member is sent to /onboarding.
 *
 * Only the fields listed here leave the server: the app gets a stable, small shape, not the web's whole profile row.
 */
export type MobileMe = {
  user: { id: string; email: string | null }
  onboardingRequired: boolean
  profile: {
    id: string
    slug: string
    fullName: string
    headline: string | null
    persona: string | null
    rank: string | null
    location: string | null
    avatarUrl: string | null
    coverUrl: string | null
    /** The current organisation from the profile (as typed), or null. */
    currentOrganization: string | null
  } | null
}

export function toMobileMe(user: AwsVerifiedUser, profile: OwnProfile | null): MobileMe {
  return {
    user: { id: user.id, email: user.email },
    onboardingRequired: !profile,
    profile: profile ? {
      id: profile.id,
      slug: profile.slug,
      fullName: profile.fullName,
      headline: profile.headline,
      persona: profile.persona ?? null,
      rank: profile.rank,
      location: profile.location,
      avatarUrl: profile.avatarUrl ?? null,
      coverUrl: profile.coverUrl ?? null,
      currentOrganization: profile.currentCompany ?? null,
    } : null,
  }
}
