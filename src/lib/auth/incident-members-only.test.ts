import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createCognitoProxyHandler, isPublicLearnRoute, rememberReturnPath } from './cognito-proxy'
import { RETURN_PATH_COOKIE } from './return-path'
import { resolvePostSignInDestination } from '@/features/auth/post-sign-in'

const cookieValue = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => name === 'sns_return_to' && cookieValue.value ? { value: cookieValue.value } : undefined }),
}))
const { homeOrReturnPath } = await import('@/features/auth/return-path-cookie')

const ORIGIN = 'https://staging.seaandshore.in'
const INCIDENT = '/learn/incidents/yangze-7-miss-peggy-collision'

/**
 * Owner, 26 Dec evening: each incident's page is members only. Signed out, it goes to sign-in, and after signing in or
 * signing up (email with its code, or Google), and onboarding for a new member, the person comes back to the same
 * incident. The Incident Investigation list stays public.
 */
describe('incident pages are members only and bring the visitor back', () => {
  beforeEach(() => { cookieValue.value = undefined })

  it('keeps the list public and every incident page signed-in only', () => {
    expect(isPublicLearnRoute('/learn/incidents')).toBe(true)
    expect(isPublicLearnRoute(INCIDENT)).toBe(false)
    expect(isPublicLearnRoute('/learn/incidents/lem-verbena-engine-room-fire')).toBe(false)
  })

  it('sends a signed-out visitor to sign-in with the incident as the page to come back to', async () => {
    const handler = createCognitoProxyHandler({ getVerifiedPrincipal: vi.fn(async () => null), refreshSession: vi.fn(async () => false) })
    const response = await handler(new NextRequest(`${ORIGIN}${INCIDENT}`))
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe(`${ORIGIN}/auth/sign-in?next=${encodeURIComponent(INCIDENT)}`)
  })

  it('lets a signed-in member straight in', async () => {
    const handler = createCognitoProxyHandler({ getVerifiedPrincipal: vi.fn(async () => ({ sub: 'member' })), refreshSession: vi.fn(async () => false) })
    const response = await handler(new NextRequest(`${ORIGIN}${INCIDENT}`))
    expect(response.headers.get('location')).toBeNull()
  })

  it('remembers the incident on the sign-in page and on the sign-up page', () => {
    for (const page of ['/auth/sign-in', '/auth/sign-up']) {
      const response = rememberReturnPath(new NextRequest(`${ORIGIN}${page}?next=${encodeURIComponent(INCIDENT)}`))
      expect(response.cookies.get(RETURN_PATH_COOKIE)?.value).toBe(INCIDENT)
    }
  })

  it('email sign-up and Google: a new member goes through onboarding, then back to the incident', async () => {
    // Both email (after the code) and Google (its callback) land on /auth/post-sign-in, which reads the cookie.
    expect(resolvePostSignInDestination({ onboardingCompletedAt: null }, INCIDENT)).toBe('/onboarding')
    cookieValue.value = INCIDENT
    await expect(homeOrReturnPath()).resolves.toBe(INCIDENT)
  })

  it('email sign-in and Google: an existing member goes straight back to the incident', () => {
    expect(resolvePostSignInDestination({ onboardingCompletedAt: '2026-09-05T00:00:00.000Z' }, INCIDENT)).toBe(INCIDENT)
  })
})
