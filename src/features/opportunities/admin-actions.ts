'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { ADMIN_MFA_REQUIRED_MESSAGE, adminActionMfaMissing } from '@/features/admin/mfa-gate'
import { failureFrom, refuse } from './errors'
import { LISTING_TERMS, REVIEW_CHECKS, type ListingTerm } from './options'
import { ADMIN_OPPORTUNITIES_PATH } from './paths'
import { reviewRepository, type ReviewedVersion } from './review-repository'
import { reasonSchema } from './schemas'
import { requireOpportunitiesAction } from './server'

/**
 * Admin › Opportunities: Sea N Shore's decisions about listings. A platform administrator with a fresh admin sign-in
 * only; the role is checked again, and the decision audited, in the repository's transaction.
 */
export type ReviewActionState = { status: 'idle' | 'success' | 'error'; message?: string }

const done = (message: string): ReviewActionState => ({ status: 'success', message })

function failed(error: unknown, action: string): ReviewActionState {
  return { status: 'error', message: failureFrom(error, action).error }
}

function readReason(value: unknown): string {
  const reason = reasonSchema.safeParse(value)
  if (!reason.success) refuse('reason_needed')
  return reason.data
}

function readId(value: unknown): string {
  const id = z.uuid().safeParse(value)
  if (!id.success) refuse('not_found')
  return id.data
}

const versionSchema = z.object({ versionId: z.uuid(), submittedAt: z.iso.datetime() })

/** Approve, ask for changes or reject the version the reviewer had open. */
export async function decideListingAction(opportunityId: string, _previous: ReviewActionState, formData: FormData): Promise<ReviewActionState> {
  try {
    const user = await requireOpportunitiesAction()
    if (await adminActionMfaMissing(user.id)) return { status: 'error', message: ADMIN_MFA_REQUIRED_MESSAGE }
    const id = readId(opportunityId)
    const version = versionSchema.safeParse({ versionId: formData.get('versionId'), submittedAt: formData.get('submittedAt') })
    if (!version.success) refuse('review_changed')
    const reviewed: ReviewedVersion = version.data
    const decision = formData.get('decision')
    let message: string
    if (decision === 'approve') {
      // Not on the form while the listing is still running: an edit keeps its end date.
      const chosen = formData.get('termMonths')
      const termMonths = chosen === null ? null : Number(chosen)
      if (termMonths !== null && !LISTING_TERMS.includes(termMonths as ListingTerm)) return { status: 'error', message: 'Choose how long the listing runs.' }
      await reviewRepository.approve(user.id, id, reviewed, {
        termMonths: termMonths as ListingTerm | null,
        featured: formData.get('featured') === 'on',
        checks: REVIEW_CHECKS.filter((check) => formData.get(`check_${check}`) === 'on'),
      })
      message = 'Approved. Members can see this listing now.'
    } else if (decision === 'changes') {
      await reviewRepository.requestChanges(user.id, id, reviewed, readReason(formData.get('reason')))
      message = 'Sent back to the business with your reason.'
    } else if (decision === 'reject') {
      await reviewRepository.reject(user.id, id, reviewed, readReason(formData.get('reason')))
      message = 'Rejected. The business can read your reason.'
    } else {
      return { status: 'error', message: 'Choose a decision.' }
    }
    revalidatePath(ADMIN_OPPORTUNITIES_PATH, 'layout')
    return done(message)
  } catch (error) {
    return failed(error, 'decide_listing')
  }
}

export async function takeDownListingAction(opportunityId: string, _previous: ReviewActionState, formData: FormData): Promise<ReviewActionState> {
  try {
    const user = await requireOpportunitiesAction()
    if (await adminActionMfaMissing(user.id)) return { status: 'error', message: ADMIN_MFA_REQUIRED_MESSAGE }
    await reviewRepository.takeDown(user.id, readId(opportunityId), readReason(formData.get('reason')))
    revalidatePath(ADMIN_OPPORTUNITIES_PATH, 'layout')
    return done('Taken down. Members can’t see it any more, and the business can read your reason.')
  } catch (error) {
    return failed(error, 'take_down_listing')
  }
}

export async function setListingFeaturedAction(opportunityId: string, featured: boolean): Promise<ReviewActionState> {
  try {
    const user = await requireOpportunitiesAction()
    if (await adminActionMfaMissing(user.id)) return { status: 'error', message: ADMIN_MFA_REQUIRED_MESSAGE }
    await reviewRepository.setFeatured(user.id, readId(opportunityId), featured === true)
    revalidatePath(ADMIN_OPPORTUNITIES_PATH, 'layout')
    return done(featured === true ? 'This listing is now featured.' : 'This listing is no longer featured.')
  } catch (error) {
    return failed(error, 'feature_listing')
  }
}

export async function resolveListingReportsAction(opportunityId: string): Promise<ReviewActionState> {
  try {
    const user = await requireOpportunitiesAction()
    if (await adminActionMfaMissing(user.id)) return { status: 'error', message: ADMIN_MFA_REQUIRED_MESSAGE }
    await reviewRepository.resolveReports(user.id, readId(opportunityId))
    revalidatePath(ADMIN_OPPORTUNITIES_PATH, 'layout')
    return done('Reports marked as handled.')
  } catch (error) {
    return failed(error, 'resolve_listing_reports')
  }
}
