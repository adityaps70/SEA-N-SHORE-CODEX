import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { calculateProfileCompletion, nextProfileCompletionHint } from '@/features/feed/profile-completion'
import type { ProfilePortfolio } from '@/features/profiles/profile-portfolio-types'
import type { OwnProfile } from '@/features/profiles/types'
import { mobileJson } from './http'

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
  /**
   * Part B5: the website's "Complete your profile · {percent}%" with its next hint (features/feed/profile-completion);
   * null until onboarding is done, or when the experience and certificates it counts could not be read.
   */
  completion?: MobileProfileCompletion | null
}

export type MobileProfileCompletion = { percent: number; hint: string | null }

/** As the website's header (components/navigation/app-chrome-data.ts): only seafarer completion counts the portfolio. */
function completionNeedsPortfolio(profile: OwnProfile) {
  if (profile.persona) return profile.persona === 'seafarer'
  return profile.profileType === 'seafarer' || profile.profileType === 'maritime_professional'
}

export function toMobileProfileCompletion(profile: OwnProfile | null, portfolio: ProfilePortfolio | null): MobileProfileCompletion | null {
  if (!profile || (!portfolio && completionNeedsPortfolio(profile))) return null
  const counts = { experienceCount: portfolio?.experiences.length ?? 0, credentialCount: portfolio?.credentials.length ?? 0 }
  return { percent: calculateProfileCompletion(profile, counts), hint: nextProfileCompletionHint(profile, counts) }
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

/**
 * GET /me for the member behind the bearer token and their own profile (the route reads it with getAwsOwnProfileFor);
 * the portfolio is read only for a profile (it feeds `completion`).
 */
export function createMobileMe(deps: { portfolio: (profileId: string) => Promise<ProfilePortfolio> }) {
  return {
    async answer(user: AwsVerifiedUser, profile: OwnProfile | null) {
      const portfolio = profile ? await deps.portfolio(user.id).catch(() => null) : null
      let completion: MobileProfileCompletion | null = null
      try {
        completion = toMobileProfileCompletion(profile, portfolio)
      } catch {
        // The header and start-up screen never fail for the reminder; the website's drawer also leaves it out.
      }
      return mobileJson({ ...toMobileMe(user, profile), completion })
    },
  }
}
