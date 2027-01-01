'use server'

import { revalidatePath } from 'next/cache'
import { plainFieldErrors } from '@/lib/validation/plain-messages'
import { z } from 'zod'
import { browseRepository } from './browse-repository'
import { failureFrom, refuse, type OpportunityFailure } from './errors'
import { interestRepository } from './interest-repository'
import { OPPORTUNITIES_PATH } from './paths'
import { interestSchema, reportSchema } from './schemas'
import { requireApplyingMember, requireBrowsingMember, requireOpportunitiesAction } from './server'

/** A member's own actions: ask about a listing, withdraw a request, report a listing. */
export type MemberActionResult = { ok: true } | OpportunityFailure

export async function sendInterestAction(input: unknown): Promise<MemberActionResult> {
  try {
    const user = await requireApplyingMember()
    const request = interestSchema.safeParse(input)
    if (!request.success) {
      const fields = plainFieldErrors(request.error)
      if (fields.opportunityId) refuse('not_found')
      if (fields.noticeAccepted || fields.noticeVersion) refuse('notice_needed')
      refuse('incomplete', { note: fields.note ?? [] })
    }
    await interestRepository.send(user.id, { opportunityId: request.data.opportunityId, note: request.data.note })
    revalidatePath(OPPORTUNITIES_PATH, 'layout')
    return { ok: true }
  } catch (error) {
    return failureFrom(error, 'send_interest')
  }
}

/** Needs no plan: a member whose plan ended may still take their own request back. */
export async function withdrawInterestAction(interestId: string): Promise<MemberActionResult> {
  try {
    const user = await requireOpportunitiesAction()
    if (!z.uuid().safeParse(interestId).success) refuse('not_found')
    await interestRepository.withdraw(user.id, interestId)
    revalidatePath(OPPORTUNITIES_PATH, 'layout')
    return { ok: true }
  } catch (error) {
    return failureFrom(error, 'withdraw_interest')
  }
}

export async function reportOpportunityAction(input: unknown): Promise<MemberActionResult> {
  try {
    const user = await requireBrowsingMember()
    const report = reportSchema.safeParse(input)
    if (!report.success) refuse('not_found')
    await browseRepository.report(user.id, report.data)
    revalidatePath(OPPORTUNITIES_PATH, 'layout')
    return { ok: true }
  } catch (error) {
    return failureFrom(error, 'report_opportunity')
  }
}
