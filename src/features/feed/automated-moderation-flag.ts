import { automatedModerationDetails, type AutomatedModerationAssessment } from '@/features/moderation/automated'
import { moderationRepository } from '@/features/moderation/repository'

function safeErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  return /^[a-z][a-z0-9_]{0,79}$/.test(message) ? message : 'unknown_error'
}

/**
 * After a post or comment is saved: text the safety filter let through but wants a person to look at goes to the
 * moderation queue. Never fails the save. Shared by the website's feed actions and the mobile API.
 */
export async function flagAutomatedModeration(
  targetType: 'post' | 'comment',
  targetId: string,
  assessment: AutomatedModerationAssessment,
) {
  if (assessment.decision !== 'review' || !assessment.reason) return
  const details = automatedModerationDetails(assessment)
  if (!details) return
  try {
    await moderationRepository.flagContentAutomatically({
      targetType,
      targetId,
      reason: assessment.reason,
      details,
    })
  } catch (error) {
    console.error('[automated_moderation_flag_failed]', {
      targetType,
      targetId,
      errorCode: safeErrorCode(error),
    })
  }
}
