import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 2 contract: the onboarding and username routes run inside withMobileAuth for the member behind the bearer
 * token and never touch the website cookie session. The website's onboarding action (features/profiles/actions.ts
 * completeActivation) and username check (features/profiles/username-actions.ts) read that session, so the app runs
 * the shared steps in features/profiles/onboarding-activation.ts and the bearer-bound setup read instead.
 */
const ADAPTER = 'src/features/mobile-api/production-onboarding.ts'
const FACTORY = 'src/features/mobile-api/onboarding.ts'
const OPTIONS = 'src/features/mobile-api/onboarding-options.ts'
const CORE = 'src/features/profiles/onboarding-activation.ts'
/** Changing the username after onboarding (owner, 22 Dec): the website's rules, for the member it is given. */
const USERNAME_CHANGE = 'src/features/profiles/username-change.ts'
const EDIT_SERVICE = 'src/features/profiles/profile-inline-edit-service.ts'
const ROUTES: Record<string, string> = {
  'src/app/api/mobile/v1/onboarding/route.ts': 'mobileOnboarding.setup(user)',
  'src/app/api/mobile/v1/profile/route.ts': 'mobileOnboarding.complete(user, request)',
  'src/app/api/mobile/v1/profile/username/route.ts': 'mobileOnboarding.username(user, request)',
}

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

describe('onboarding: no website cookie session', () => {
  it('every route is behind withMobileAuth and calls the onboarding factory with the bearer member', () => {
    for (const [file, call] of Object.entries(ROUTES)) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).toMatch(/withMobileAuth(<.+?>)?\(verifyMobileRequest, async \(\{ user/)
      expect(source, file).toContain(call)
    }
    // The username change (owner, 22 Dec) shares the profile route, with the same bearer member.
    expect(readFileSync('src/app/api/mobile/v1/profile/route.ts', 'utf8')).toContain('mobileOnboarding.changeUsername(user, request)')
  })

  it('imports no server-action module from the factory, the adapter, the shared steps or the routes', () => {
    const files = [FACTORY, ADAPTER, OPTIONS, CORE, USERNAME_CHANGE, EDIT_SERVICE, ...Object.keys(ROUTES)]
    const offending = files.flatMap((file) => valueImports(readFileSync(file, 'utf8'))
      .flatMap((specifier) => {
        const path = resolveImport(specifier, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      }))
    expect(offending).toEqual([])
    for (const specifier of ['@/features/profiles/actions', '@/features/profiles/username-actions']) {
      expect(isServerActionModule(resolveImport(specifier, ADAPTER)!), specifier).toBe(true)
    }
  })

  it('wires the bearer-bound setup read and the shared steps with the member, recording Terms as from the app', () => {
    const wiring = readFileSync(ADAPTER, 'utf8')
    expect(wiring).toContain("setupFor: (user) => getOnboardingSetupFor(user)")
    expect(wiring).toContain("activate: (user, formData) => activateProfileFor(user, formData, 'app')")
    expect(wiring).toContain('checkUsername: (profileId, username) => checkUsernameAvailabilityFromAurora(profileId, username)')
    expect(wiring).toContain('changeUsername: (user, username) => changeUsernameFor(user, username)')
    expect(wiring).not.toMatch(/requireAwsUser|getAwsVerifiedUser|getOwnOnboardingSetup/)
  })

  it('keeps the shared steps free of the cookie session and of redirects', () => {
    const core = readFileSync(CORE, 'utf8')
    expect(core).not.toMatch(/requireAwsUser|getAwsVerifiedUser|next\/navigation|return-path-cookie|next\/headers/)
    for (const file of [USERNAME_CHANGE, EDIT_SERVICE]) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/requireAwsUser|getAwsVerifiedUser|getAwsOwnProfile|next\/navigation|next\/headers|revalidatePath/)
    }
    // The username change saves for the member it is given, with the header form's counting rules.
    expect(readFileSync(USERNAME_CHANGE, 'utf8')).toMatch(/deps\.save\(user\.id, username\)/)
    expect(core).toMatch(/termsAcceptanceRepository\.record\(user\.id, source\)/)
    // The website keeps its own session read, then runs the same steps.
    const website = readFileSync('src/features/profiles/actions.ts', 'utf8')
    expect(website).toMatch(/activateProfileFor\(user, formData, 'web_onboarding'\)/)
    // The setup read for a known member, which the website's own read now calls.
    const queries = readFileSync('src/features/profiles/queries.ts', 'utf8')
    expect(queries).toMatch(/return getOnboardingSetupFor\(await requireAwsUser\(\)\)/)
  })
})
