// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  returnPath: undefined as string | undefined,
  requireAwsUser: vi.fn(),
  getOnboardingProfileFromAurora: vi.fn(),
  redirect: vi.fn((destination: string) => { throw new Error(`NEXT_REDIRECT ${destination}`) }),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'sns_return_to' && mocks.returnPath ? { value: mocks.returnPath } : undefined) }),
}))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/profiles/onboarding-repository', () => ({ getOnboardingProfileFromAurora: mocks.getOnboardingProfileFromAurora }))

import PostSignInPage from './page'

const INCIDENT = '/learn/incidents/made-up-engine-room-fire'

/**
 * Incident Investigation, members only (owner, 26 Dec): /auth/post-sign-in is where every sign in lands, the Google
 * callback included (src/app/auth/google/callback/route.test.ts). With an incident remembered from the sign-up box, a
 * new member goes to onboarding first (whose end returns them, return-path-cookie.test.ts) and an existing member goes
 * straight back to the incident.
 */
describe('/auth/post-sign-in with a remembered incident', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.returnPath = INCIDENT
    mocks.requireAwsUser.mockResolvedValue({ id: 'profile-1' })
  })

  it('sends a new member (a first Google sign in too) to onboarding first', async () => {
    mocks.getOnboardingProfileFromAurora.mockResolvedValue({ onboardingCompletedAt: null })
    await expect(PostSignInPage()).rejects.toThrow('NEXT_REDIRECT /onboarding')
  })

  it('sends an existing member straight back to the incident', async () => {
    mocks.getOnboardingProfileFromAurora.mockResolvedValue({ onboardingCompletedAt: '2026-01-01T00:00:00.000Z' })
    await expect(PostSignInPage()).rejects.toThrow(`NEXT_REDIRECT ${INCIDENT}`)
  })

  it('goes Home without a remembered page', async () => {
    mocks.returnPath = undefined
    mocks.getOnboardingProfileFromAurora.mockResolvedValue({ onboardingCompletedAt: '2026-01-01T00:00:00.000Z' })
    await expect(PostSignInPage()).rejects.toThrow('NEXT_REDIRECT /home')
  })
})
