import type { LearnerQuizAttemptSummary } from './learner-quiz-repository'

export type IncidentQuizResult = { score: number; total: number; passed: boolean; awaitingGrading: boolean }

/**
 * Incidents (26 Dec): the member's quiz result from their existing attempts, as the incident page and the app show it
 * ("Your result: 4/5, passed"): the latest attempt, in marks when it has them. Null without an attempt. Read only.
 */
export function incidentQuizResult(history: readonly LearnerQuizAttemptSummary[] | null | undefined): IncidentQuizResult | null {
  if (!history?.length) return null
  const latest = [...history].sort((left, right) => right.attemptNumber - left.attemptNumber)[0]!
  const marks = latest.scorePoints !== undefined && latest.maxPoints !== undefined && latest.maxPoints > 0
  return {
    score: marks ? latest.scorePoints! : latest.score,
    total: marks ? latest.maxPoints! : latest.totalQuestions,
    passed: latest.awaitingGrading ? false : latest.passed,
    awaitingGrading: latest.awaitingGrading === true,
  }
}

/** "Your result: 4/5, passed" (or "not passed yet", or "waiting for grading"). */
export function incidentQuizResultLabel(result: IncidentQuizResult) {
  const outcome = result.awaitingGrading ? 'waiting for grading' : result.passed ? 'passed' : 'not passed yet'
  return `Your result: ${result.score}/${result.total}, ${outcome}`
}
