import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 7 (verifications): the owner's 22 Dec rule for every app route. The app reads the website's verification
 * state for the bearer member; it never imports requireAwsUser, the cookie session or a website server-action
 * ('use server') module, and it applies for nothing (applying stays on the website).
 */
const FILES = [
  'src/features/mobile-api/verifications.ts',
  'src/features/mobile-api/production-verifications.ts',
  'src/features/verifications/status.ts',
  'src/app/api/mobile/v1/settings/verifications/route.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}
const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

function routeFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return routeFiles(path)
    return name === 'route.ts' ? [path] : []
  })
}

describe('verifications never use the website cookie session', () => {
  it('import no server action module and no cookie-session read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const actions = [...source.matchAll(/from\s+'([^']+)'/g)].flatMap(([, specifier]) => {
        const path = modulePath(specifier!, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      })
      const cookie = /\b(requireAwsUser|getAwsVerifiedUser|requireUser|getVerifiedUser)\b/.test(source.replace(/import type[^\n]*\n/g, '')) ? [`${file}: cookie session`] : []
      return [...actions, ...cookie]
    })
    expect(offending).toEqual([])
  })

  it('reads only the member id the app route passes, and writes nothing', () => {
    const wiring = readFileSync('src/features/mobile-api/production-verifications.ts', 'utf8')
    expect(wiring).toContain('creatorVerificationRepository.getState(profileId, type)')
    expect(wiring).toContain('learningRepository.getMentorApplicationState(profileId)')
    expect(wiring).not.toMatch(/Repository\.(?!getState\b|getMentorApplicationState\b)\w+\(/)
    for (const file of routeFiles('src/app/api/mobile/v1/settings/verifications')) expect(readFileSync(file, 'utf8')).not.toMatch(/export const (POST|PUT|PATCH|DELETE)\b/)
  })
})
