// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { resolvePostSignInDestination } from '@/features/auth/post-sign-in'
import { createCognitoProxyHandler, rememberReturnPath } from './cognito-proxy'
import { arrivedAtReturnPath, authHrefWithReturn, RETURN_PATH_COOKIE } from './return-path'

/**
 * Incident Investigation, members only (owner, 26 Dec): a signed-out visitor who signs up or signs in from an incident's
 * "Sign up free to watch the full video" box comes back to the same incident, through the email check and onboarding
 * (round F's `next=` return path, kept by the proxy in a short-lived cookie). The Google half (callback, then
 * /auth/post-sign-in) is in src/app/auth/post-sign-in/page.test.ts; the end of onboarding in return-path-cookie.test.ts.
 */

const INCIDENT = '/learn/incidents/made-up-engine-room-fire'

function request(path: string, cookies: Record<string, string> = {}) {
  const value = new NextRequest(`https://seanshore.net${path}`)
  for (const [name, cookie] of Object.entries(cookies)) value.cookies.set(name, cookie)
  return value
}

describe('returning to an incident after sign up or sign in', () => {
  it('keeps the incident page itself public for a signed-out visitor (link previews and search)', async () => {
    const handler = createCognitoProxyHandler({ getVerifiedPrincipal: vi.fn(async () => null), refreshSession: vi.fn(async () => false) })
    const response = await handler(request(INCIDENT))
    expect(response.status).toBe(200)
    expect(response.headers.get('location')).toBeNull()
  })

  it('email sign up: sign-up (remembered) → email check → sign in → onboarding → back to the incident', () => {
    // The box's Sign up link.
    const signUpHref = authHrefWithReturn('/auth/sign-up', INCIDENT)
    expect(signUpHref).toBe('/auth/sign-up?next=%2Flearn%2Fincidents%2Fmade-up-engine-room-fire')
    const remembered = rememberReturnPath(request(signUpHref)).cookies.get(RETURN_PATH_COOKIE)
    expect(remembered?.value).toBe(INCIDENT)
    expect(remembered?.httpOnly).toBe(true)
    const cookies = { [RETURN_PATH_COOKIE]: remembered!.value }

    // The email check (/auth/sign-up?confirm=1) and the sign in after it carry no next=: the remembered incident stays.
    for (const step of ['/auth/sign-up?confirm=1&email=member%40example.com', '/auth/sign-in']) {
      const response = rememberReturnPath(request(step, cookies))
      expect(response.cookies.get(RETURN_PATH_COOKIE)).toBeUndefined()
      expect(response.headers.get('set-cookie') ?? '').not.toContain(RETURN_PATH_COOKIE)
    }

    // /auth/post-sign-in: a new member goes to onboarding first; onboarding's end sends them to the remembered page
    // (homeOrReturnPath, return-path-cookie.test.ts).
    expect(resolvePostSignInDestination({ onboardingCompletedAt: null }, cookies[RETURN_PATH_COOKIE])).toBe('/onboarding')
    expect(resolvePostSignInDestination({ onboardingCompletedAt: '2026-12-26T10:00:00.000Z' }, cookies[RETURN_PATH_COOKIE])).toBe(INCIDENT)

    // Arriving back at the incident forgets the remembered page.
    expect(arrivedAtReturnPath(request(INCIDENT, cookies))).toBe(true)
  })

  it('sign in: an existing member goes straight back to the incident', () => {
    const signInHref = authHrefWithReturn('/auth/sign-in', INCIDENT)
    expect(signInHref).toBe('/auth/sign-in?next=%2Flearn%2Fincidents%2Fmade-up-engine-room-fire')
    const remembered = rememberReturnPath(request(signInHref)).cookies.get(RETURN_PATH_COOKIE)?.value
    expect(resolvePostSignInDestination({ onboardingCompletedAt: '2026-01-01T00:00:00.000Z' }, remembered)).toBe(INCIDENT)
  })
})
