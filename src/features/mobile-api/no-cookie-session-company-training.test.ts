import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 8 (company crew training): the owner's 22 Dec rule for every app route. These files call the website's crew
 * repository with the bearer member's id; they never import requireAwsUser, the cookie session or a website
 * server-action ('use server') module (crew-actions.ts is one; its member wording moved to member-answers.ts).
 */
const FILES = [
  'src/features/mobile-api/company-training.ts',
  'src/features/mobile-api/production-company-training.ts',
  'src/features/learning/company-training/member-answers.ts',
  'src/app/api/mobile/v1/learn/company-training/route.ts',
  'src/app/api/mobile/v1/learn/company-training/[companyId]/stop-sharing/route.ts',
  'src/app/api/mobile/v1/learn/company-invitations/[id]/route.ts',
  'src/app/api/mobile/v1/learn/company-invitations/[id]/accept/route.ts',
  'src/app/api/mobile/v1/learn/company-invitations/[id]/decline/route.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}
const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

describe('company crew training never uses the website cookie session', () => {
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
    expect(isServerActionModule('src/features/learning/company-training/crew-actions.ts')).toBe(true)
  })

  it('wires every repository call to the member id the app route passes, and offers no company-side action', () => {
    const wiring = readFileSync('src/features/mobile-api/production-company-training.ts', 'utf8')
    for (const call of ['invitationsForMember(profileId)', 'sharingForMember(profileId)', 'invitationForMember(profileId, invitationId)', 'crewRepository.accept(profileId, invitationId, shownVersion)', 'crewRepository.decline(profileId, invitationId)', 'crewRepository.withdraw(profileId, companyId)']) {
      expect(wiring).toContain(call)
    }
    expect(wiring).not.toMatch(/\b(invite|assignSeats|buySeats|seatRepository)\b/)
  })
})
