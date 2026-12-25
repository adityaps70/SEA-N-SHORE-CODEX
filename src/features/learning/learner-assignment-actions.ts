'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { learnerAssignmentRepository, type LearnerAssignmentState, type VerifiedAssignmentAttachment } from './learner-assignment-repository'
import { createPendingAssignmentUpload, verifyAssignmentUpload } from './assignment-attachments'
import { assignmentErrorMessage as message, assignmentFileSchema as fileSchema, assignmentSubmissionSchema as submissionSchema } from './learner-assignment-rules'
import { firstPlainIssue } from '@/lib/validation/plain-messages'

const slugSchema = z.string().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const uuidSchema = z.string().uuid()

export type AssignmentSubmissionInput = z.input<typeof submissionSchema>

type UploadResult =
  | { ok: true; upload: { storagePath: string; uploadUrl: string; mimeType: string; name: string } }
  | { ok: false; error: string }

type SubmitResult =
  | { ok: true; attemptId: string; attemptNumber: number; status: 'submitted'; submittedAt: string; completed: false }
  | { ok: false; error: string }

type StateResult =
  | { ok: true; state: LearnerAssignmentState }
  | { ok: false; error: string }

export async function getLearningAssignmentState(slug: string, lessonId: string): Promise<StateResult> {
  const parsedSlug = slugSchema.safeParse(slug)
  const parsedLesson = uuidSchema.safeParse(lessonId)
  if (!parsedSlug.success || !parsedLesson.success) return { ok: false, error: 'Invalid assignment.' }

  try {
    const user = await requireAwsUser()
    const state = await learnerAssignmentRepository.getState(user.id, parsedSlug.data, parsedLesson.data)
    if (!state) return { ok: false, error: 'This assignment is not available.' }
    return { ok: true, state }
  } catch {
    return { ok: false, error: 'We could not load this assignment result.' }
  }
}

/**
 * A presigned upload for one file of a submission the learner can make now. `submissionId` is the
 * id the learner's browser chose for this submission; every file of it shares that prefix.
 */
export async function createAssignmentAttachmentUpload(
  slug: string,
  lessonId: string,
  submissionId: string,
  file: { name: string; mimeType: string; size: number },
): Promise<UploadResult> {
  const parsedSlug = slugSchema.safeParse(slug)
  const parsedLesson = uuidSchema.safeParse(lessonId)
  const parsedSubmission = uuidSchema.safeParse(submissionId)
  const parsedFile = fileSchema.safeParse(file)
  if (!parsedSlug.success || !parsedLesson.success || !parsedSubmission.success) return { ok: false, error: 'Invalid assignment.' }
  if (!parsedFile.success) return { ok: false, error: 'This file is empty or larger than 100 MB.' }

  try {
    const user = await requireAwsUser()
    const target = await learnerAssignmentRepository.getSubmissionTarget(user.id, parsedSlug.data, parsedLesson.data)
    const upload = await createPendingAssignmentUpload({
      enrollmentId: target.enrollmentId,
      lessonId: target.lessonId,
      submissionId: parsedSubmission.data,
      rules: target.rules,
      ...parsedFile.data,
    })
    return { ok: true, upload }
  } catch (error) {
    return { ok: false, error: message(error) }
  }
}

export async function submitLearningAssignment(
  slug: string,
  lessonId: string,
  input: AssignmentSubmissionInput,
): Promise<SubmitResult> {
  const parsedSlug = slugSchema.safeParse(slug)
  const parsedLesson = uuidSchema.safeParse(lessonId)
  const parsed = submissionSchema.safeParse(input)
  if (!parsedSlug.success || !parsedLesson.success) return { ok: false, error: 'Invalid assignment.' }
  if (!parsed.success) return { ok: false, error: firstPlainIssue(parsed.error, 'Invalid assignment submission.') }
  if (!parsed.data.responseText && parsed.data.attachments.length === 0) {
    return { ok: false, error: 'Write a response or attach a file before submitting.' }
  }
  if (parsed.data.attachments.length > 0 && !parsed.data.submissionId) return { ok: false, error: 'Invalid assignment submission.' }

  try {
    const user = await requireAwsUser()
    const target = await learnerAssignmentRepository.getSubmissionTarget(user.id, parsedSlug.data, parsedLesson.data)
    if (parsed.data.attachments.length > target.rules.maxFiles) {
      return { ok: false, error: `This assignment accepts up to ${target.rules.maxFiles} file${target.rules.maxFiles === 1 ? '' : 's'}. Remove some and submit again.` }
    }
    const verified: VerifiedAssignmentAttachment[] = []
    for (const attachment of parsed.data.attachments) {
      verified.push(await verifyAssignmentUpload({
        enrollmentId: target.enrollmentId,
        lessonId: target.lessonId,
        submissionId: parsed.data.submissionId!,
        rules: target.rules,
        ...attachment,
      }))
    }
    const result = await learnerAssignmentRepository.submit(user.id, parsedSlug.data, parsedLesson.data, {
      responseText: parsed.data.responseText || null,
      submissionId: parsed.data.submissionId,
      attachments: verified,
    })
    revalidatePath('/learn/my-learning')
    revalidatePath(`/learn/courses/${parsedSlug.data}/learn`)
    return { ok: true, ...result }
  } catch (error) {
    return { ok: false, error: message(error) }
  }
}
