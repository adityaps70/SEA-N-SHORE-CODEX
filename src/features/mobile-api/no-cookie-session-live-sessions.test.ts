import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 8 (live sessions): the owner's 22 Dec rule for every app route. These files call the website's session
 * repository with the bearer member's id; they never import requireAwsUser, the website's session viewer (which reads
 * the cookie session) or a website server-action ('use server') module.
 */
const FILES = [
  'src/features/mobile-api/live-sessions.ts',
  'src/features/mobile-api/production-live-sessions.ts',
  'src/app/api/mobile/v1/learn/sessions/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/sessions/route.ts',
  'src/app/api/mobile/v1/learn/sessions/[id]/join/route.ts',
  'src/app/api/mobile/v1/learn/sessions/[id]/recording/route.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}
const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

describe('live sessions never use the website cookie session', () => {
  it('import no server action module, no session viewer and no cookie-session read', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const actions = [...source.matchAll(/from\s+'([^']+)'/g)].flatMap(([, specifier]) => {
        const path = modulePath(specifier!, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      })
      const cookie = /\b(requireAwsUser|getAwsVerifiedUser|requireUser|getVerifiedUser|sessionViewer)\b/.test(source.replace(/import type[^\n]*\n/g, '')) ? [`${file}: cookie session`] : []
      return [...actions, ...cookie]
    })
    expect(offending).toEqual([])
    expect(isServerActionModule('src/features/learning/sessions/session-actions.ts')).toBe(true)
  })

  it('wires every repository call to the member id the app route passes, never staff powers', () => {
    const wiring = readFileSync('src/features/mobile-api/production-live-sessions.ts', 'utf8')
    for (const call of ['upcomingForLearner(learnerId, 20)', 'getLearnerCourse(learnerId, slug)', 'listForLearner(learnerId, courseId)', 'getForViewer(viewer, sessionId)', 'recordJoin(learnerId, enrollmentId, sessionId)']) {
      expect(wiring).toContain(call)
    }
    const factory = readFileSync('src/features/mobile-api/live-sessions.ts', 'utf8')
    expect(factory).toContain('({ actorId: user.id, allCourses: false })')
  })
})
