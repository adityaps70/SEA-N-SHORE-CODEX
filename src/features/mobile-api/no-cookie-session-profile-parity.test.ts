import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * No-cookie-session contract (owner, 22 Dec) for part B of the parity plan (edit the whole profile): the cover, the
 * header, About with skills, Maritime experience, goals, the organization search, the suggestion lists, the CV,
 * profile completion on /me and the fuller public profile. These files, and the website rules they call
 * (profiles/profile-section-updates.ts), never import a server-action ('use server') module and never name the
 * cookie-bound reads; the website's own actions call the same member-taking functions.
 */
const FILES = [
  'src/features/mobile-api/profile-edit.ts',
  'src/features/mobile-api/production-profile-edit.ts',
  'src/features/mobile-api/me.ts',
  'src/features/mobile-api/production-me.ts',
  'src/features/mobile-api/profiles.ts',
  'src/features/mobile-api/production-profiles.ts',
  'src/features/profiles/profile-section-updates.ts',
  'src/app/api/mobile/v1/profile/route.ts',
  'src/app/api/mobile/v1/profile/photo-upload/route.ts',
  'src/app/api/mobile/v1/profile/organization-search/route.ts',
  'src/app/api/mobile/v1/profile/cv/route.ts',
  'src/app/api/mobile/v1/taxonomy/route.ts',
  'src/app/api/mobile/v1/me/route.ts',
  'src/app/api/mobile/v1/profiles/[slug]/route.ts',
]

function valueImports(source: string) {
  return [...source.matchAll(/^import\s+(?!type\s)[\s\S]*?from\s+'([^']+)'/gm)].map((match) => match[1]!)
}

function resolve(fromFile: string, specifier: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(fromFile, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*['"]use server['"]/.test(readFileSync(path, 'utf8'))
const code = (source: string) => source.replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, '')
const COOKIE_BOUND = /\b(requireAwsUser|getAwsVerifiedUser|getVerifiedUser|getAwsOwnProfile|getOwnProfile|getOwnProfilePortfolio|getProfileOrganizations|getPeopleSimilarTo|cookies)\b/

describe('part B (edit the whole profile) never uses the website cookie session', () => {
  it('imports no server-action module and names no cookie-bound read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return [
        ...valueImports(source).flatMap((specifier) => {
          const target = resolve(file, specifier)
          return target && isServerActionModule(target) ? [`${file}: ${specifier} is a server-action module`] : []
        }),
        ...(COOKIE_BOUND.test(code(source)) ? [`${file}: names a cookie-bound function`] : []),
        ...(isServerActionModule(file) ? [`${file}: is a server-action module`] : []),
      ]
    })
    expect(offending).toEqual([])
    // The check would catch the website's own actions module.
    expect(isServerActionModule('src/features/profiles/profile-inline-actions.ts')).toBe(true)
  })

  it('the website’s section actions call the same member-taking rules the app uses', () => {
    const actions = readFileSync('src/features/profiles/profile-inline-actions.ts', 'utf8')
    for (const name of ['Identity', 'Goals', 'About', 'Professional']) {
      expect(actions).toMatch(new RegExp(`await updateProfile${name}SectionFor\\(user, profile, (submittedForm|formData)\\)`))
    }
  })

  it('wires every new read and write with the bearer member or their id', () => {
    const wiring = readFileSync('src/features/mobile-api/production-profile-edit.ts', 'utf8')
    expect(wiring).toMatch(/identity: \(user, profile, form\) => updateProfileIdentitySectionFor\(user, profile, form\),/)
    expect(wiring).toMatch(/about: \(user, profile, form\) => updateProfileAboutSectionFor\(user, profile, form\),/)
    expect(wiring).toMatch(/professional: \(user, profile, form\) => updateProfileProfessionalSectionFor\(user, profile, form\),/)
    expect(wiring).toMatch(/goals: \(user, profile, form\) => updateProfileGoalsSectionFor\(user, profile, form\),/)
    expect(wiring).toMatch(/newKey: \(profileId, contentType\) => buildProfileMediaKey\(profileId, 'cover', contentType\),/)
    expect(wiring).toMatch(/replace: \(profileId, key\) => profileMediaRepository\.replaceMediaPath\(profileId, 'cover', key\),/)
    expect(wiring).toMatch(/organizationSearch: \(profileId, query\) => organizationSearch\.search\(profileId, query\),/)
    expect(wiring).toMatch(/createOrganizationSearchService\(\{ repository: organizationLinkRepository \}\)/)
    expect(wiring).toMatch(/ownProfile: getAwsOwnProfileFor,/)
    expect(wiring).toMatch(/portfolio: getProfilePortfolio,/)
    expect(wiring).toMatch(/cvPdf: \(input\) => buildProfileCvPdf\(input\),/)
    const edit = readFileSync('src/features/mobile-api/profile-edit.ts', 'utf8')
    expect(edit).toMatch(/deps\.sections\.identity\(user, profile, form\)/)
    expect(edit).toMatch(/deps\.organizationSearch\(user\.id, query\)/)
    expect(edit).toMatch(/const profile = await deps\.ownProfile\(user\)/)

    const profiles = readFileSync('src/features/mobile-api/production-profiles.ts', 'utf8')
    expect(profiles).toMatch(/organizationsFor: \(profileId\) => organizationLinkRepository\.listProfileOrganizations\(profileId\),/)
    expect(profiles).toMatch(/similarPeopleFor: \(user, profileId\) => getPeopleSimilarToFor\(user, profileId, 5\),/)
    const network = readFileSync('src/features/network/queries.ts', 'utf8')
    expect(network).toMatch(/export async function getPeopleSimilarToFor\(user: AwsVerifiedUser, profileId: string, limit = 5\)[^{]*\{\s*if \(!await isRankingEnabled\('people', user\.id\)\) return \[\]/)
    expect(network).toMatch(/await profileQueriesFor\(user\)\.getAwsProfileCards\(ids\)/)

    expect(readFileSync('src/features/mobile-api/production-me.ts', 'utf8')).toMatch(/createMobileMe\(\{ portfolio: getProfilePortfolio \}\)/)
    expect(readFileSync('src/app/api/mobile/v1/me/route.ts', 'utf8')).toMatch(/await getAwsOwnProfileFor\(user\)/)
  })
})
