import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 8 (certificates): the owner's 22 Dec rule for every app route. These files call the website's certificate
 * repository and PDF builder with the bearer member's id; they never import requireAwsUser, the cookie session or a
 * website server-action ('use server') module.
 */
const FILES = [
  'src/features/mobile-api/certificates.ts',
  'src/features/mobile-api/production-certificates.ts',
  'src/features/learning/certificate-download.ts',
  'src/app/api/mobile/v1/learn/certificates/route.ts',
  'src/app/api/mobile/v1/learn/certificates/[id]/pdf/route.ts',
  'src/app/api/mobile/v1/learn/certificates/[id]/visibility/route.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}
const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

describe('certificates never use the website cookie session', () => {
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
    expect(isServerActionModule('src/features/learning/certificate-profile-actions.ts')).toBe(true)
  })

  it('wires every repository call to the member id the app route passes', () => {
    const wiring = readFileSync('src/features/mobile-api/production-certificates.ts', 'utf8')
    expect(wiring).toContain('certificateRepository.listForLearner(learnerId)')
    expect(wiring).toContain('certificateRepository.listForProfile(profileId, { includeHidden: true })')
    expect(wiring).toContain('learnerCertificatePdf(learnerId, enrollmentId)')
    expect(wiring).toContain('certificateRepository.setHiddenFromProfile(learnerId, certificateId, hidden)')
    const factory = readFileSync('src/features/mobile-api/certificates.ts', 'utf8')
    for (const call of ['deps.listForLearner(user.id)', 'deps.listForProfile(user.id)', 'deps.pdf(user.id, ', 'deps.setHidden(user.id, ']) expect(factory).toContain(call)
  })
})
