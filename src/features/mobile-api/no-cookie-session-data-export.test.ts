import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 7 (Download my data): the owner's 22 Dec rule for every app route. The app builds the website's export for the
 * bearer member; it never imports requireAwsUser, the cookie session or a website server-action ('use server') module.
 */
const FILES = [
  'src/features/mobile-api/data-export.ts',
  'src/features/mobile-api/production-data-export.ts',
  'src/features/account-export/download.ts',
  'src/app/api/mobile/v1/account/export/route.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}
const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

describe('Download my data never uses the website cookie session', () => {
  it('imports no server action module and no cookie-session read', () => {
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

  it('exports only the member the app route passes, behind a recent sign-in', () => {
    expect(readFileSync('src/features/mobile-api/data-export.ts', 'utf8')).toContain('deps.download({ profileId: user.id, email: user.email }, format)')
    expect(readFileSync('src/app/api/mobile/v1/account/export/route.ts', 'utf8')).toMatch(/recentSignIn:\s*true/)
  })
})
