import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Batch 8 (quizzes and assignments): the owner's 22 Dec rule for every app route. These files call the website's
 * learner repositories with the id of the member behind the bearer token; they never import requireAwsUser, the
 * cookie session or a website server-action ('use server') module.
 */
const FILES = [
  'src/features/mobile-api/learn-work.ts',
  'src/features/mobile-api/production-learn-work.ts',
  'src/features/learning/learner-quiz-rules.ts',
  'src/features/learning/learner-assignment-rules.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/lessons/[lessonId]/quiz/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/lessons/[lessonId]/assignment/route.ts',
  'src/app/api/mobile/v1/learn/courses/[slug]/lessons/[lessonId]/assignment/uploads/route.ts',
  'src/app/api/mobile/v1/learn/assignment-attachments/[id]/route.ts',
  'src/app/api/mobile/v1/learn/answers/route.ts',
]

function modulePath(specifier: string, from: string) {
  const base = specifier.startsWith('@/') ? join('src', specifier.slice(2)) : specifier.startsWith('.') ? join(from, '..', specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((path) => existsSync(path)) ?? null
}

const isServerActionModule = (path: string) => /^\s*(['"])use server\1/.test(readFileSync(path, 'utf8'))

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return routeFiles(path)
    return name === 'route.ts' ? [path] : []
  })
}

describe('quizzes and assignments never use the website cookie session', () => {
  it('import no server action module, requireAwsUser or getAwsVerifiedUser', () => {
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
    // The check would catch the website's own quiz and assignment actions.
    expect(isServerActionModule('src/features/learning/learner-quiz-actions.ts')).toBe(true)
    expect(isServerActionModule('src/features/learning/learner-assignment-actions.ts')).toBe(true)
  })

  it('wires every repository call to the member id the app route passes', () => {
    const wiring = readFileSync('src/features/mobile-api/production-learn-work.ts', 'utf8')
    for (const call of ['saveReview(learnerId,', 'getQuizForLearner(learnerId,', 'startQuizAttempt(learnerId,', 'saveQuizAnswers(learnerId,', 'submitQuizAttempt(learnerId,', 'getState(learnerId,', 'getSubmissionTarget(learnerId,', 'submit(learnerId,', 'getAttachmentForViewer(viewerId,']) {
      expect(wiring).toContain(call)
    }
    const work = readFileSync('src/features/mobile-api/learn-work.ts', 'utf8')
    expect(work).not.toMatch(/deps\.\w+\((?!user\.id|slug|input|target|found|\{)/)
  })

  it('takes written answers only at POST /api/mobile/v1/learn/answers (one exact path for the edge firewall)', () => {
    const root = join(process.cwd(), 'src/app/api/mobile/v1')
    const writers = routeFiles(root).filter((file) => readFileSync(file, 'utf8').includes('mobileLearnWork.answers('))
    expect(writers.map((file) => relative(root, file))).toEqual(['learn/answers/route.ts'])
    expect(readFileSync(join(root, 'learn/answers/route.ts'), 'utf8')).toMatch(
      /export const POST = withMobileAuth\(verifyMobileRequest, async \(\{ user, request \}\) => mobileLearnWork\.answers\(user, request\)\)/,
    )
  })
})
