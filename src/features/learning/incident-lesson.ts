import type { IncidentLesson } from './incident-repository'
import type { LearnerLesson } from './learner-course-repository'

/** An incident's open material as the player's read model, with nothing recorded and nothing locked. */
export function incidentAsLesson(lesson: IncidentLesson): LearnerLesson {
  return {
    ...lesson,
    position: 0,
    isPreview: true,
    isPublished: true,
    releaseMode: 'immediate',
    releaseAt: null,
    dripDelayDays: null,
    prerequisiteLessonId: null,
    completionRule: 'view',
    completionThreshold: null,
    maxAttempts: null,
    isAvailable: true,
    lockReason: null,
    completed: false,
    completedAt: null,
    lastPositionSeconds: 0,
    viewedAt: null,
    mediaPercent: 0,
    attemptsUsed: 0,
    assignment: null,
    scorm: null,
    hasCaptions: lesson.lessonType === 'video' && Boolean(lesson.captionPath),
  }
}
