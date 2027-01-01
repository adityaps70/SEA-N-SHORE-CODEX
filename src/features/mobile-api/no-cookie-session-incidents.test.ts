import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Incidents (owner, 26 Dec) in the app: the owner's 22 Dec rule for every app route. These files read incidents with
 * the website's own repositories and the member's quiz with the id of the member behind the bearer token; they never
 * import requireAwsUser, the cookie session or a website server-action ('use server') module (incident-actions.ts is
 * the website's, not the app's).
 */
const FILES = [
  'src/features/mobile-api/incidents.ts',
  'src/features/mobile-api/production-incidents.ts',
  'src/features/learning/incident-repository.ts',
  'src/features/learning/incident-sql.ts',
  'src/features/learning/incident-facts.ts',
  'src/features/learning/incident-quiz-result.ts',
  'src/app/api/mobile/v1/learn/incidents/route.ts',
  'src/app/api/mobile/v1/learn/incidents/[slug]/route.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

describe('Incident app routes never use the website cookie session', () => {
  it('import no server action module, requireAwsUser, getAwsVerifiedUser or cookies()', () => {
    const offending = FILES.flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      const actions = [...source.matchAll(/from\s+'([^']+)'/g)].flatMap(([, specifier]) => {
        const path = modulePath(specifier!, file)
        return path && isServerActionModule(path) ? [`${file}: ${specifier}`] : []
      })
      const code = source.replace(/import type[^\n]*\n/g, '')
      const cookie = /\b(requireAwsUser|getAwsVerifiedUser|requireUser|getVerifiedUser)\b|next\/headers|cookies\(\)/.test(code) ? [`${file}: cookie session`] : []
      return [...actions, ...cookie]
    })
    expect(offending).toEqual([])
    // The check would catch the website's own quiz start.
    expect(isServerActionModule('src/features/learning/incident-actions.ts')).toBe(true)
  })

  it('reads the quiz with the member id the app route passes, behind Bearer auth', () => {
    expect(readFileSync('src/features/mobile-api/production-incidents.ts', 'utf8')).toContain('getQuizForLearner(learnerId, slug, lessonId)')
    expect(readFileSync('src/features/mobile-api/incidents.ts', 'utf8')).toContain('deps.getQuiz(user.id, course.slug, incident.quiz.lessonId)')
    for (const route of FILES.filter((file) => file.startsWith('src/app/'))) {
      expect(readFileSync(route, 'utf8')).toMatch(/withMobileAuth(<[^\n]*>)?\(verifyMobileRequest/)
    }
  })
})
