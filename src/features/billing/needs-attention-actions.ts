'use server'

import { revalidatePath } from 'next/cache'
import { withTransaction } from '@/lib/db/client'
import { requirePlatformAdministratorUser } from '@/features/admin/access'
import { isNeedsAttentionKey } from './needs-attention'
import { recordNeedsAttentionChecked } from './needs-attention-repository'

export type NeedsAttentionActionResult = { ok: true; message: string } | { ok: false; error: string }

async function requireAdmin() {
  try {
    // A platform administrator whose session answered the authenticator app (or made the admin step-up).
    return await requirePlatformAdministratorUser()
  } catch {
    return null
  }
}

/**
 * Admin › Billing › "Needs attention" › "Mark as checked" (owner, 31 Dec). Records who checked the item and when (one
 * payment_audit_events row); the item then leaves the open list and the Billing menu count. It never charges,
 * refunds, cancels or changes anything else.
 */
export async function markNeedsAttentionCheckedAction(input: { key: string }): Promise<NeedsAttentionActionResult> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, error: 'Only Sea N Shore administrators can mark billing items as checked.' }
  const key = input?.key
  if (!isNeedsAttentionKey(key)) return { ok: false, error: 'We couldn’t find this item. Refresh the page and try again.' }
  try {
    const outcome = await withTransaction((tx) => recordNeedsAttentionChecked(tx, { key, adminId: admin.id, now: new Date() }))
    // The list and the count on the Billing menu entry (admin layout).
    revalidatePath('/admin', 'layout')
    if (outcome.status === 'already_checked') return { ok: true, message: 'This item was already marked as checked.' }
    if (outcome.status === 'not_found') return { ok: false, error: 'This item no longer needs attention. Refresh the page to see the current list.' }
    return { ok: true, message: `Marked as checked: ${outcome.item.subjectName}.` }
  } catch (error) {
    console.error('billing_needs_attention_check_failed', { message: error instanceof Error ? error.message : null })
    return { ok: false, error: 'It could not be marked as checked just now. Nothing was changed. Please try again.' }
  }
}
