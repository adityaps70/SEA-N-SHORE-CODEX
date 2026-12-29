'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requirePlatformAdministratorUser } from '@/features/admin/access'
import { PaymentsNotConfiguredError, RefundFailedError } from '@/features/payments/event-payment-service'
import { siteSettingsRepository, SiteSettingValidationError } from '@/features/site-settings/repository'
import { plainIssueMessage } from '@/lib/validation/plain-messages'
import { FOUNDING_MEMBER_PATHS } from './founding-member-service'
import { foundingCheckoutErrorMessage } from './founding-member-messages'
import { foundingMemberService } from './founding-member-runtime'

export type FoundingAdminResult = { ok: true; message: string } | { ok: false; error: string }

const ADMIN_ONLY = 'Only Sea N Shore administrators can do this.'

async function requireAdmin() {
  try {
    return await requirePlatformAdministratorUser()
  } catch {
    return null
  }
}

function refresh() {
  for (const path of FOUNDING_MEMBER_PATHS) revalidatePath(path)
}

const settingsInput = z.object({
  enabled: z.boolean(),
  seatLimit: z.number(),
  /** An ISO time with offset, or null for no end date. */
  endsAt: z.string().nullable(),
})

/**
 * Admin › Billing › Founding Members: the switch, the end date and the number of places. Saved in site settings with
 * the administrator and an audit entry. Switching on needs an end date (the schema refuses otherwise).
 */
export async function saveFoundingMemberSettingsAction(input: unknown): Promise<FoundingAdminResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: ADMIN_ONLY }
  const parsed = settingsInput.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'Check the fields, then try again.' }
  try {
    const saved = await siteSettingsRepository.set('founding_member_plan', parsed.data, admin.id)
    refresh()
    return { ok: true, message: saved.enabled ? 'Saved. The Founding Member plan is on sale.' : 'Saved. The Founding Member plan is off.' }
  } catch (error) {
    if (error instanceof SiteSettingValidationError) return { ok: false, error: error.issues[0] ?? 'Check the fields, then try again.' }
    console.error('founding_member_settings_save_failed', { name: error instanceof Error ? error.name : null })
    return { ok: false, error: 'We couldn’t save the settings just now. Nothing was changed. Please try again.' }
  }
}

const orderId = z.string().uuid()
const reasonInput = z.string().trim().min(3, { error: 'Write a short reason (at least 3 characters).' }).max(300, { error: 'Keep the reason under 300 characters.' })

/** An administrator refunds a kept order in full, at any time (no 7-day limit). Access ends once Cashfree confirms. */
export async function refundFoundingMemberOrderAction(input: { orderId: unknown; reason: unknown }): Promise<FoundingAdminResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: ADMIN_ONLY }
  const id = orderId.safeParse(input.orderId)
  if (!id.success) return { ok: false, error: 'That order could not be found.' }
  const reason = reasonInput.safeParse(input.reason)
  if (!reason.success) return { ok: false, error: reason.error.issues[0] ? plainIssueMessage(reason.error.issues[0], { reason: 'Reason' }) : 'Write a short reason.' }
  try {
    const outcome = await foundingMemberService.refund({ orderId: id.data, actor: { type: 'admin', profileId: admin.id }, reason: `admin: ${reason.data}` })
    refresh()
    return {
      ok: true,
      message: outcome.state === 'refunded'
        ? 'Refunded in full. The plan, the place and the badge have ended, and a credit note was issued.'
        : 'Refund started. The plan ends once Cashfree confirms it.',
    }
  } catch (error) {
    if (error instanceof RefundFailedError) return { ok: false, error: 'Cashfree could not start the refund. Nothing changed. Try again later.' }
    if (error instanceof PaymentsNotConfiguredError) return { ok: false, error: 'Payments are not set up on this server.' }
    const message = foundingCheckoutErrorMessage(error)
    if (message) return { ok: false, error: message }
    console.error('founding_member_admin_refund_failed', { name: error instanceof Error ? error.name : null })
    return { ok: false, error: 'The refund could not be started. Nothing changed. Please try again.' }
  }
}

/**
 * "Finish": for a paid order still waiting because the buyer's monthly or yearly auto-pay could not be stopped. Tries
 * the stop again, then starts the lifetime plan. Safe to press twice.
 */
export async function finishFoundingMemberOrderAction(input: { orderId: unknown }): Promise<FoundingAdminResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: ADMIN_ONLY }
  const id = orderId.safeParse(input.orderId)
  if (!id.success) return { ok: false, error: 'That order could not be found.' }
  const outcome = await foundingMemberService.finishAccess(id.data)
  refresh()
  return outcome === 'active'
    ? { ok: true, message: 'The lifetime plan has started.' }
    : { ok: false, error: 'The monthly or yearly auto-pay could not be stopped yet. The member keeps Creator Pro. Try again in a few minutes.' }
}
