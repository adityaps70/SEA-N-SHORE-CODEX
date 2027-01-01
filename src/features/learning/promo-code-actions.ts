'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { plainFieldErrors, type PlainFieldErrors } from '@/lib/validation/plain-messages'
import { promoCodeRepository, PromoLimitsError } from './promo-code-repository'
import {
  PROMO_CODE_FIELD_LABELS,
  PROMO_CODE_LIMITS_FIELD_LABELS,
  promoCodeInputSchema,
  promoCodeLimitsInputSchema,
  type PromoCodeInput,
  type PromoCodeLimitsInput,
} from './promo-codes'

type Result = { ok: true } | { ok: false; error: string; fieldErrors?: PlainFieldErrors }

function refresh() {
  revalidatePath('/learn/studio/promo-codes')
}

function mutationError(error: unknown) {
  if (error instanceof PromoLimitsError) {
    if (error.code === 'promo_limit_below_used') return `This code has already been used ${error.used} ${error.used === 1 ? 'time' : 'times'}. Set the total uses to at least ${error.used}, or leave it empty for no limit.`
    return 'The end date must be after the start date. To stop a code that has not started yet, turn it off.'
  }
  if (error instanceof Error) {
    if (error.message === 'promo_course_forbidden') return 'You can make codes for courses you manage, or for all of your own courses once you are an approved trainer.'
    if (error.message === 'promo_code_taken') return 'You already have a code with this name. Choose another.'
    if (error.message === 'promo_code_not_found') return 'We could not find this code. Reload the page and try again.'
  }
  return 'We could not save the code. Please try again.'
}

/** Creates a promo code for one course the actor manages, or for all of their own courses (round C, C2). */
export async function createPromoCode(input: PromoCodeInput): Promise<Result> {
  const parsed = promoCodeInputSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: 'Please correct the highlighted fields.', fieldErrors: plainFieldErrors(parsed.error, PROMO_CODE_FIELD_LABELS) }
  }
  try {
    const user = await requireAwsUser()
    await promoCodeRepository.create(user.id, parsed.data)
    refresh()
    return { ok: true }
  } catch (error) {
    return { ok: false, error: mutationError(error) }
  }
}

/** Stops (or restarts) a code. Uses already redeemed are kept. */
export async function setPromoCodeDisabled(codeId: string, disabled: boolean): Promise<Result> {
  const parsed = z.string().uuid().safeParse(codeId)
  if (!parsed.success) return { ok: false, error: 'We could not find this code. Reload the page and try again.' }
  try {
    const user = await requireAwsUser()
    await promoCodeRepository.setDisabled(user.id, parsed.data, disabled === true)
    refresh()
    return { ok: true }
  } catch (error) {
    return { ok: false, error: mutationError(error) }
  }
}

/**
 * Changes a code's total uses and end date after it was made (owner, 28 Dec). Only the code's owner (the trainer, or
 * the organisation's owners, administrators and LMS managers) can. Total uses cannot go below the uses already taken;
 * an empty value means no limit or no end; "End now" ends the code at once. Applies to checkouts from now on.
 */
export async function updatePromoCodeLimits(input: PromoCodeLimitsInput): Promise<Result> {
  const parsed = promoCodeLimitsInputSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: 'Please correct the highlighted fields.', fieldErrors: plainFieldErrors(parsed.error, PROMO_CODE_LIMITS_FIELD_LABELS) }
  }
  try {
    const user = await requireAwsUser()
    await promoCodeRepository.updateLimits(user.id, parsed.data)
    refresh()
    return { ok: true }
  } catch (error) {
    return { ok: false, error: mutationError(error) }
  }
}
