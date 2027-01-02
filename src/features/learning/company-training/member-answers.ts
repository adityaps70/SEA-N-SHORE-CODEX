import { BatchError } from '../batches/batch-repository'
import { batchRefusalMessage } from '../batches/batch-rules'
import { CrewError, crewRefusalMessage } from './crew-rules'
import { SeatError, seatRefusalMessage } from './seat-rules'

/**
 * D3: the words a member sees when they answer a company's crew training invitation or stop sharing, and the refusal
 * for any company training error. Shared by the website's crew actions and the app's routes (batch 8), so both answer
 * the same way. Errors never echo raw input.
 */
export function companyTrainingErrorMessage(error: unknown, fallback: string) {
  if (error instanceof CrewError) return crewRefusalMessage(error.code, error.limit)
  if (error instanceof SeatError) return seatRefusalMessage(error.code)
  if (error instanceof BatchError) return batchRefusalMessage(error.code) ?? fallback
  console.error('company_training_action_failed', { message: error instanceof Error ? error.message : null })
  return fallback
}

export const MEMBER_ANSWER_FAILED = {
  accept: 'We could not accept this invitation. Please try again.',
  decline: 'We could not decline this invitation. Please try again.',
  stopSharing: 'We could not change this just now. Please try again.',
} as const

export function invitationAcceptedMessage(companyName: string) {
  return `You joined ${companyName}'s crew training. Courses it assigns you appear in My Learning.`
}

export function invitationDeclinedMessage(companyName: string) {
  return `Declined. ${companyName} has not been given anything.`
}

export const STOPPED_SHARING_MESSAGE = 'You stopped sharing. The company now sees "Not sharing" instead of your progress. You can still open its courses unless it removes you from its staff list.'
