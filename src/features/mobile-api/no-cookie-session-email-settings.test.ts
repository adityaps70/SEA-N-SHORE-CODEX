import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 7 (email settings): the owner's 22 Dec rule for every app route. These files call the website's preference
 * stores with the bearer member's id; they never import requireAwsUser, the cookie session or a website server-action
 * ('use server') module (the four settings action files are).
 */
const FILES = [
  'src/features/mobile-api/email-settings.ts',
  'src/features/mobile-api/production-email-settings.ts',
  'src/app/api/mobile/v1/settings/notifications/route.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}
const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

describe('email settings never use the website cookie session', () => {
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
    for (const file of ['src/features/notification-emails/actions.ts', 'src/features/ranking/ranking-email-actions.ts', 'src/features/learning/learning-email-actions.ts', 'src/features/learning/sessions/time-zone-actions.ts']) {
      expect(isServerActionModule(file)).toBe(true)
    }
  })

  it('reads and writes only the member id the app route passes', () => {
    const factory = readFileSync('src/features/mobile-api/email-settings.ts', 'utf8')
    for (const call of ['read(user.id)', 'deps.setLearning(user.id, ', 'deps.setTopic(user.id, ', 'deps.setActivity(user.id, ', 'deps.saveTimeZone(user.id, ']) expect(factory).toContain(call)
  })
})
