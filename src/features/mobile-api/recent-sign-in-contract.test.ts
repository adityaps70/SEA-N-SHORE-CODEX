import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Architecture's condition for the 180-day app sign-in (13 Dec): billing, two-step (MFA) and email changes need a
 * fresh sign-in. Any app route for them must pass `{ recentSignIn: true }` to withMobileAuth. The sign-in flows under
 * auth/ (the MFA code at sign-in, confirming the email at sign-up) are how a member signs in, so they are exempt.
 */
const ROOT = join(process.cwd(), 'src/app/api/mobile/v1')
const SENSITIVE = /(^|\/)[^/]*(billing|subscription|checkout|payment|mfa|two-step|totp|authenticator|email)[^/]*(\/|$)/i

function routeFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return routeFiles(path)
    return name === 'route.ts' ? [path] : []
  })
}

describe('mobile API: sensitive routes ask for a recent sign-in', () => {
  it('every billing, two-step and email-change route passes recentSignIn', () => {
    const sensitive = routeFiles(ROOT)
      .map((path) => ({ path, route: relative(ROOT, path) }))
      .filter(({ route }) => !route.startsWith('auth/') && SENSITIVE.test(route))
    for (const { path, route } of sensitive) {
      expect(readFileSync(path, 'utf8'), route).toMatch(/recentSignIn:\s*true/)
    }
  })

  it('recognises the routes it guards', () => {
    for (const route of ['me/email/route.ts', 'me/mfa/route.ts', 'billing/route.ts', 'me/two-step/disable/route.ts']) {
      expect(SENSITIVE.test(route), route).toBe(true)
    }
    for (const route of ['me/route.ts', 'feed/route.ts', 'profiles/[slug]/route.ts']) {
      expect(SENSITIVE.test(route), route).toBe(false)
    }
  })
})
