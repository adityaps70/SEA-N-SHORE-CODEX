import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 2 contract: Settings › Privacy in the app runs inside withMobileAuth for the member behind the bearer token
 * and never touches the website cookie session. The website's saves (features/profiles/privacy-actions.ts) read that
 * session, so the app uses the shared saves in features/profiles/privacy-settings.ts.
 */
const ADAPTER = 'src/features/mobile-api/production-privacy.ts'
const FACTORY = 'src/features/mobile-api/privacy.ts'
const SHARED = 'src/features/profiles/privacy-settings.ts'
const ROUTE = 'src/app/api/mobile/v1/settings/privacy/route.ts'

function valueImports(source: string) {
  return [...source.matchAll(/import\s+(?!type\s)[^'"]*?from\s+'([^']+)'/g)].map((match) => match[1]!)
}

function resolveImport(specifier: string, fromFile: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

function isServerActionModule(path: string) {
  return /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))
}

describe('privacy settings: no website cookie session', () => {
  it('the route is behind withMobileAuth and calls the factory with the bearer member', () => {
    const source = readFileSync(ROUTE, 'utf8')
    expect(source).toContain('export const GET = withMobileAuth(verifyMobileRequest, async ({ user }) => mobilePrivacy.get(user))')
    expect(source).toContain('export const POST = withMobileAuth(verifyMobileRequest, async ({ user, request }) => mobilePrivacy.change(user, request))')
  })

  it('imports no server-action module from the factory, the adapter, the shared saves or the route', () => {
    const offending = [FACTORY, ADAPTER, SHARED, ROUTE].flatMap((file) => valueImports(readFileSync(file, 'utf8'))
      .flatMap((specifier) => {
        const path = resolveImport(specifier, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }))
    expect(offending).toEqual([])
    expect(isServerActionModule(resolveImport('@/features/profiles/privacy-actions', ADAPTER)!)).toBe(true)
  })

  it('wires the bearer-bound profile read and the shared saves that take the member id', () => {
    const wiring = readFileSync(ADAPTER, 'utf8')
    expect(wiring).toContain('persona: async (user) => (await getAwsOwnProfileFor(user))?.persona ?? null')
    expect(wiring).toContain('savePreference: (profileId, key, value) => savePrivacyPreferenceFor(profileId, key, value)')
    expect(wiring).toContain('saveChoice: (profileId, key, value) => savePrivacyChoiceFor(profileId, key, value)')
    expect(wiring).not.toMatch(/requireAwsUser|getAwsVerifiedUser|getAwsOwnProfile\b|getOwnProfile\b/)
    // The shared saves read no session; the website's actions read it, then run the same saves.
    expect(readFileSync(SHARED, 'utf8')).not.toMatch(/requireAwsUser|getAwsVerifiedUser|next\/headers|next\/cache/)
    const website = readFileSync('src/features/profiles/privacy-actions.ts', 'utf8')
    expect(website).toContain('savePrivacyPreferenceFor(user.id, key, value)')
    expect(website).toContain('savePrivacyChoiceFor(user.id, key, value)')
  })
})
