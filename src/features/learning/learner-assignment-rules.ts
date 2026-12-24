import { z } from 'zod'
import { AssignmentAttachmentError } from './assignment-attachments'
import { ASSIGNMENT_ATTACHMENT_LIMITS } from './assignment-policy'

/**
 * A learner's assignment submission and the words shown when one is refused: shared by the website's assignment
 * actions and the app's assignment routes (features/mobile-api/learn-work.ts), so both check and answer the same way.
 */
const responseSchema = z.string().trim().max(50000)
export const assignmentFileSchema = z.object({
  name: z.string().min(1).max(255),
  mimeType: z.string().max(255),
  size: z.number().int().positive().max(ASSIGNMENT_ATTACHMENT_LIMITS.maxUploadBytes),
})
const attachmentSchema = assignmentFileSchema.extend({ storagePath: z.string().min(1).max(1024) })
export const assignmentSubmissionSchema = z.object({
  responseText: responseSchema,
  submissionId: z.string().uuid().nullable(),
  attachments: z.array(attachmentSchema).max(ASSIGNMENT_ATTACHMENT_LIMITS.maxFiles, `Attach at most ${ASSIGNMENT_ATTACHMENT_LIMITS.maxFiles} files.`),
})

export function assignmentErrorMessage(error: unknown) {
  if (error instanceof Error) {
    if (error.message === 'assignment_not_accessible') return 'This assignment is not available yet.'
    if (error.message === 'assignment_already_completed') return 'This assignment is already complete.'
    if (error.message === 'assignment_review_pending') return 'Your latest submission is awaiting mentor review.'
    if (error.message === 'learning_attempt_limit_reached') return 'You have used all attempts allowed for this assignment.'
    if (error.message === 'assignment_submission_empty') return 'Write a response or attach a file before submitting.'
    if (error.message === 'assignment_too_many_files') return 'This assignment accepts fewer files. Remove some and submit again.'
    if (error.message === 'assignment_attachment_invalid') return 'One of the files was not uploaded for this submission. Remove it and attach it again.'
  }
  if (error instanceof AssignmentAttachmentError) return error.learnerMessage
  return 'We could not submit this assignment. Please try again.'
}
